"""my AI 봇: Claude 연동(가짜 클라이언트), 사용자별 하루 입력·출력 토큰 한도 → 일반 챗봇 전환, 제안 검증, 요청 형식."""
import dataclasses
import json

import httpx
import pytest

from app.agent import fallback, guard
from app.agent.client import ALLOWED_MODEL, AIError, ClaudeClient


class FakeAI:
    """complete()/stream() 를 흉내 낸다. route_general=True 면 1단계에서 일반 질문으로 넘기고 2단계(범용 도우미 프롬프트)에서 웹 검색 이벤트를 낸다."""

    def __init__(self, text="안녕하세요", tool=None, err=None):
        self.text, self.tool, self.err, self.calls = text, tool, err, []
        self.route_general = False         # True 면 분류 호출이 GENERAL 을 돌려준다
        self.route_other = False           # True 면 OTHER(기타)
        self.route_calls = []
        self.general_events = None
        self.web_error_status = 0          # 0 이 아니면 웹 검색 도구가 있는 2단계 호출을 이 상태로 실패시킨다
        self.general_fail_after = None     # 문자열이면 그 텍스트를 낸 뒤 AIError

    def complete(self, system, messages, tools, max_tokens=500):
        if "질문 분류기" in system:         # 1단계 판단 호출(본 호출 기록 self.calls 와 분리)
            self.route_calls.append({"messages": messages, "max_tokens": max_tokens})
            if self.err:
                raise AIError("boom", 500)
            return {"text": "GENERAL" if self.route_general else "OTHER" if self.route_other else "SYSTEM", "tool": None, "usage": {"input_tokens": 30, "output_tokens": 1}}
        self.calls.append({"system": system, "messages": messages, "tools": tools})
        if self.err:
            raise AIError("boom", 500)
        return {"text": self.text, "tool": self.tool, "usage": {}}

    def stream(self, system, messages, tools=None, max_tokens=600, tool_choice=None):
        general = "범용 도우미" in system
        if "기타 도우미" in system:
            self.calls.append({"system": system, "messages": messages, "tools": tools, "kind": "other", "max_tokens": max_tokens, "tool_choice": tool_choice})
            yield {"type": "text", "text": "반갑습니다. 무엇을 도와드릴까요?"}
            yield {"type": "usage", "in": 50, "out": 9}
            return
        self.calls.append({"system": system, "messages": messages, "tools": tools, "kind": "general" if general else "system", "max_tokens": max_tokens, "tool_choice": tool_choice})
        if general:
            if self.web_error_status and tools:
                raise AIError("web_search not enabled", self.web_error_status)
            if self.general_fail_after is not None:
                yield {"type": "text", "text": self.general_fail_after}
                raise AIError("cut", 500)
            yield from self.general_events or [
                {"type": "search", "query": "nginx connect() failed (111: Connection refused)"},
                {"type": "sources", "items": [{"title": "t", "url": "https://example.com/a"}]},
                {"type": "text", "text": "답1"}, {"type": "text", "text": "답2"}, {"type": "stop", "reason": "end_turn"}, {"type": "usage", "in": 300, "out": 80}]
            return
        if self.err:
            raise AIError("boom", 500)
        if self.text:
            half = len(self.text) // 2
            yield {"type": "text", "text": self.text[:half]}
            yield {"type": "text", "text": self.text[half:]}
        if self.tool:
            yield {"type": "tool", "name": self.tool["name"], "input": self.tool["input"]}
        yield {"type": "usage", "in": 200, "out": 40}


def tool(cmd="/연차", args="2026-12-01", summary="12월 1일 연차 신청", name="propose_command"):
    return {"name": name, "input": {"command": cmd, "args": args, "summary": summary}}


def say(client, h, text, history=None):
    r = client.post("/bot/message", json={"text": text, "history": history or []}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


@pytest.fixture
def ai(ctx):
    ctx.ai = FakeAI()
    return ctx.ai


# ---------- 기본 흐름 ----------
def test_without_key_uses_basic_chatbot_and_does_not_count(client, auth, ctx):
    assert ctx.ai is None
    j = say(client, auth("u_me"), "12월 1일 연차 쓸게")
    assert j["mode"] == "fallback" and j["reason"] == "disabled"
    assert j["proposal"]["command"] == "/연차" and j["proposal"]["args"] == "2026-12-01"
    assert j["usage"]["used"] == 0
    assert client.get("/bot/usage", headers=auth("u_me")).json()["enabled"] is False


def test_claude_answer_and_counting(client, auth, ai):
    h = auth("u_me")
    ai.text = "연차를 제안드릴게요."
    ai.tool = tool()
    j = say(client, h, "12월 1일 연차")
    assert j["mode"] == "claude" and j["reply"] == "연차를 제안드릴게요."
    assert j["proposal"] == {"command": "/연차", "args": "2026-12-01", "summary": "12월 1일 연차 신청"}
    assert j["usage"] == {"day": "2026-11-27", "used": 1, "in_tokens": 230, "out_tokens": 41,     # 분류 30/1 + 본 호출 200/40 (v4.61: 분류는 항상 LLM)
                          "in_limit": 2_000_000, "out_limit": 1_000_000, "in_pct": 100, "out_pct": 100, "limited": False}
    u = client.get("/bot/usage", headers=h).json()
    assert u["used"] == 1 and u["enabled"] is True and u["model"] == "claude-haiku-5-5"
    say(client, h, "또 질문")
    assert client.get("/bot/usage", headers=h).json()["used"] == 2 and len(ai.calls) == 2


def test_tool_without_text_gets_default_reply(client, auth, ai):
    ai.text, ai.tool = "", tool()
    j = say(client, auth("u_me"), "연차")
    assert "[실행]" in j["reply"] and j["proposal"]["command"] == "/연차"


# ---------- 한도: 입력 200만 · 출력 100만. 테스트는 토큰을 낮춰 자른다 ----------
def test_default_daily_token_limits(ctx):
    assert ctx.settings.ai_daily_in_tokens == 2_000_000 and ctx.settings.ai_daily_out_tokens == 1_000_000


def test_remaining_percent_is_what_is_left():
    from app.agent.usage import remaining_pct
    assert remaining_pct(0, 2_000_000) == 100
    assert remaining_pct(600_000, 2_000_000) == 70          # 30% 사용 → 잔여 70%
    assert remaining_pct(700_000, 1_000_000) == 30
    assert remaining_pct(2_000_000, 2_000_000) == 0
    assert remaining_pct(1, 0) == 0


def test_over_limit_switches_that_user_to_basic_chatbot(client, auth, ctx, ai):
    ctx.settings = dataclasses.replace(ctx.settings, ai_daily_in_tokens=690)   # 질문 1건 = 분류 30 + 본문 200
    h = auth("u_me")
    for i in range(3):
        assert say(client, h, f"질문 {i}")["mode"] == "claude"
    assert len(ai.calls) == 3
    j = say(client, h, "12월 1일 연차 쓸게")                      # 입력이 이미 690. 호출 없이 일반 챗봇
    assert j["mode"] == "fallback" and j["reason"] == "limit" and "입력 토큰" in j["notice"] and "회" not in j["notice"]
    assert j["proposal"]["command"] == "/연차" and j["usage"]["limited"] is True and j["usage"]["used"] == 3 and j["usage"]["in_pct"] == 0
    j = say(client, h, "도움말")                               # 이후에는 안내 문구 없이 계속 일반 챗봇
    assert j["mode"] == "fallback" and j["notice"] is None
    assert len(ai.calls) == 3                                  # 한도 이후 Claude 는 한 번도 더 호출되지 않음
    assert client.get("/bot/usage", headers=h).json()["limited"] is True


def test_output_budget_cuts_the_next_call(client, auth, ctx, ai):
    ctx.settings = dataclasses.replace(ctx.settings, ai_daily_out_tokens=41)   # 질문 1건 출력 1+40. 그 호출은 끝나고 다음부터
    h = auth("u_me")
    j = say(client, h, "질문")
    assert j["mode"] == "claude" and j["usage"]["out_tokens"] == 41 and j["usage"]["limited"] is True and j["usage"]["out_pct"] == 0
    assert j["usage"]["in_pct"] == 100                          # 입력은 그대로 100% 근처(230/200만 → 100)
    j = say(client, h, "내일 연차 쓸게")
    assert j["mode"] == "fallback" and j["reason"] == "limit" and "출력 토큰" in j["notice"]
    assert len(ai.calls) == 1


def test_limit_is_per_user_and_resets_next_day(client, auth, ctx, ai):
    ctx.settings = dataclasses.replace(ctx.settings, ai_daily_in_tokens=460)   # 질문 2건이면 입력 한도
    me, jh = auth("u_me"), auth("u_jh")
    say(client, me, "a"); say(client, me, "b")
    assert say(client, me, "c")["mode"] == "fallback"
    assert say(client, jh, "d")["mode"] == "claude"            # 다른 직원은 영향 없음
    assert client.get("/bot/usage", headers=jh).json()["used"] == 1
    ctx.clock.set("2026-11-28T00:05:00+09:00")                 # 자정(KST) 지나면 초기화
    j = say(client, me, "e")
    assert j["mode"] == "claude" and j["usage"]["used"] == 1 and j["usage"]["day"] == "2026-11-28"
    assert ctx.repo.get("ai_usage", "u_me_2026-11-27")["count"] == 2     # 전날 기록은 남음


def test_api_failure_falls_back_but_still_counts(client, auth, ctx, ai):
    ai.err = True
    j = say(client, auth("u_me"), "12월 1일 오후반차")
    assert j["mode"] == "fallback" and j["reason"] == "unavailable" and j["proposal"]["command"] == "/오후반차"
    assert j["usage"]["used"] == 1
    errs = ctx.repo.find("error_log", {"code": "ai_unavailable"})                   # v4.65: 실패 원인을 오류 기록에 남김
    assert errs and all("오후반차" not in e["message"] for e in errs)                # 사용자가 쓴 문장은 남기지 않음
    assert {e["message"].split(" · ")[0] for e in errs} >= {"답변"}


# ---------- 안전: 제안 검증·입력 제한·개인정보 ----------
@pytest.mark.parametrize("t", [
    tool(cmd="/삭제"), tool(cmd="/연차", args="2026-12-01; rm -rf"), tool(cmd="/연차", args="가" * 31),
    tool(name="delete_everything"), {"name": "propose_command", "input": {"command": ["/연차"]}}, None,
])
def test_invalid_proposals_are_dropped(client, auth, ai, t):
    ai.tool = t
    assert say(client, auth("u_me"), "x")["proposal"] is None


def test_args_cleared_for_commands_without_args(client, auth, ai):
    ai.tool = tool(cmd="/출근", args="09:00에 기록", summary="출근")
    assert say(client, auth("u_me"), "출근")["proposal"]["args"] == ""


def test_long_input_is_truncated_and_history_trimmed(client, auth, ctx, ai):
    cap = ctx.settings.ai_paste_chars
    hist = [{"role": "user" if i % 2 == 0 else "assistant", "text": f"m{i}"} for i in range(30)]
    j = say(client, auth("u_me"), "가" * (cap + 1000), hist)
    assert j["truncated"] is True
    msgs = ai.calls[0]["messages"]
    assert len(msgs[-1]["content"]) <= cap + 400              # 이번 메시지는 붙여넣기 한도로 잘림
    assert sum(len(m["content"]) for m in msgs) < cap + 400
    assert msgs[0]["role"] == "user" and all(msgs[i]["role"] != msgs[i + 1]["role"] for i in range(len(msgs) - 1))


def test_system_prompt_has_context_but_no_personal_identifiers(client, auth, ai):
    say(client, auth("u_me"), "오늘 출근 기록 알려줘")
    system = ai.calls[0]["system"]
    assert "2026-11-27(금)" in system and "시차 근무(10:00~19:00)" in system and "연차 잔여 16일" in system and "보상휴가 잔여 10시간" in system
    for secret in ("김서연", "seoyeon", "E-0021", "u_me"):
        assert secret not in system
    assert ai.calls[0]["tools"][0]["name"] == "propose_command"
    names = [t["name"] for t in ai.calls[0]["tools"]]
    assert names == ["propose_command", "lookup_my_info", "propose_entry", "lookup_stock", "lookup_pjt", "lookup_pjt_thread", "make_dashboard", "propose_action"]     # v5.7b 스레드 조회(읽기) · v5.3 확인 카드(처리는 사용자가 [실행] 뒤) · v5.0 재고·PJT 읽기, 본인 대시보드 · v4.76 제안 + 읽기 전용 조회, v4.96 일정·투두 양식 제안(저장 안 함). 쓰기 도구는 노출하지 않음


def test_bot_requires_active_user_and_text(client, auth):
    assert client.post("/bot/message", json={"text": "hi"}).status_code == 401
    assert client.post("/bot/message", json={"text": "hi"}, headers=auth("u_new1")).status_code == 403
    assert client.post("/bot/message", json={"text": "  "}, headers=auth("u_me")).status_code == 400
    assert client.get("/bot/usage").status_code == 401


# ---------- 단위: guard / fallback / client ----------
def test_leave_date_followup_skips_classifier_and_shows_calendar(client, auth, ai, ctx):
    ctx.clock.set("2026-12-16T09:00:00+09:00")
    ai.text = ("어느 날의 금요일인지 알려 주세요. 오늘(12/16) 이후 금요일은 12/18, 1/1(공휴일), 1/8, 1/15, 1/22입니다. "
               "반차인지 종일 연차인지도 함께 알려 주세요.")
    asked = say(client, auth("u_me"), "/연차 금요일")
    assert asked["date_pick"]["month"] == 12 and "2026-12-18" in asked["date_pick"]["marks"] and asked["proposal"] is None
    hist = [{"role": "user", "text": "/연차 금요일"}, {"role": "assistant", "text": ai.text, "route": "system"}]
    j = say(client, auth("u_me"), "12월 18일", hist)
    assert j["proposal"]["command"] == "/연차" and j["proposal"]["args"] == "2026-12-18" and "무엇을" not in j["reply"]
    assert ai.route_calls == [] and [c["kind"] for c in ai.calls] == ["system"]


def test_schedule_chat_registers_and_looks_up_without_classifier(client, auth, ai):
    """내일 일정 등록·타인 일정 조회는 분류기(웹 검색)로 빠지지 않고, 거절 문장 없이 도구를 탄다."""
    from app.services.bot_service import _rule_route
    for t in ("내일 일정 등록", "내일 일정 등록하자", "타인 일정 조회", "김서연 내일 일정", "다른 사람 내일 일정 보여줘", "내 일정"):
        assert _rule_route(t) == "system", t
    for t in ("퇴근할게요", "오늘 날씨 어때?", "안녕"):
        assert _rule_route(t) != "system", t

    ai.tool = {"name": "propose_entry", "input": {"type": "schedule", "date": "내일"}}
    ai.text = "제목과 시간을 알려 주세요."
    j = say(client, auth("u_me"), "내일 일정 등록")
    assert j["route"] == "system" and ai.route_calls == []
    pr = j["proposal"]                                   # v5.5 빠진 항목이 있으면 받은 값을 채운 빈칸 양식(저장 아님)
    assert pr["form"] is True and pr["entry"]["start"] == "2026-11-28" and not pr["entry"]["title"] and pr["missing"] == ["제목", "시간"]
    assert ai.calls and all(c["kind"] == "system" for c in ai.calls)
    system = ai.calls[0]["system"]
    assert "person=" in system and "lookup_my_info" in system
    assert "다른 직원·팀의 기록과 일정은 이 대화에서 볼 수 없습니다" not in system
    assert "다른 직원의 정보는 모른다고" not in system
    sent = ai.calls[-1]["messages"][-1]["content"]
    assert any(isinstance(b, dict) and b.get("type") == "tool_result" and "missing" in b.get("content", "") for b in sent)

    ai.calls.clear()
    ai.tool = {"name": "lookup_my_info", "input": {"topic": "schedule", "person": "박지훈", "from": "내일", "to": "내일"}}
    ai.text = "조회했습니다."
    j = say(client, auth("u_me"), "박지훈 내일 일정")
    assert j["route"] == "system" and ai.route_calls == [] and ai.calls[0]["kind"] == "system"
    sent = ai.calls[-1]["messages"][-1]["content"]
    blob = " ".join(b.get("content", "") for b in sent if isinstance(b, dict))
    assert any(isinstance(b, dict) and b.get("type") == "tool_result" for b in sent)
    assert "error" in blob or "items" in blob


def test_todo_chat_registers_assigns_and_looks_up(client, auth, ai, ctx):
    """투두 등록·타인 지시·타인 조회는 시스템으로 가고, 저장은 [입력] 전이다."""
    from app.services import my_items
    from app.services.bot_service import _rule_route
    for t in ("투두 등록", "내 투두 뭐 남았어", "김서연에게 투두 시켜 줘", "박지훈 투두", "내가 지시한 투두", "할 일 목록"):
        assert _rule_route(t) == "system", t
    assert _rule_route("오늘 날씨 어때?") is None

    ai.tool = {"name": "propose_entry", "input": {"type": "todo"}}
    ai.text = "무엇을 남길까요?"
    j = say(client, auth("u_me"), "투두 등록")
    assert j["route"] == "system" and ai.route_calls == []
    assert j["proposal"]["form"] is True and j["proposal"]["entry"]["type"] == "todo" and j["proposal"]["missing"] == ["제목"]   # v5.5 빈칸 양식
    assert "topic=todo" in ai.calls[0]["system"] and "assignee" in ai.calls[0]["system"]
    sent = ai.calls[-1]["messages"][-1]["content"]
    assert any(isinstance(b, dict) and b.get("type") == "tool_result" and "제목" in b.get("content", "") for b in sent)

    ai.calls.clear()
    ai.tool = {"name": "propose_entry", "input": {"type": "todo", "title": "견적 비교", "assignee": "박지훈", "wbs_hours": 2}}
    ai.text = "아래 양식을 확인하고 [입력]을 눌러 주세요."
    j = say(client, auth("u_me"), "박지훈에게 견적 비교 투두 시켜 줘")
    assert j["proposal"]["entry"]["title"] == "견적 비교" and j["proposal"]["entry"]["toName"].startswith("박지훈")
    assert all(t["title"] != "견적 비교" for t in client.get("/todos", headers=auth("u_me")).json())

    ctx.repo.update("users", "u_me", {"ai_share": "2026-11-27T09:00:00+09:00"})
    ctx.repo.update("users", "u_jh", {"ai_share": "2026-11-27T09:00:00+09:00"})
    jh = {**ctx.repo.get("users", "u_jh"), "id": "u_jh"}
    my_items.add_todo(ctx, jh, {"title": "샘플 점검"})
    ai.calls.clear()
    ai.tool = {"name": "lookup_my_info", "input": {"topic": "todo", "person": "박지훈"}}
    ai.text = "조회했습니다."
    j = say(client, auth("u_me"), "박지훈 투두")
    assert j["route"] == "system" and ai.route_calls == []
    sent = ai.calls[-1]["messages"][-1]["content"]
    blob = " ".join(b.get("content", "") for b in sent if isinstance(b, dict))
    assert "샘플 점검" in blob


def test_build_messages_merges_roles_and_starts_with_user():
    h = [{"role": "assistant", "text": "인사"}, {"role": "user", "text": "a"}, {"role": "user", "text": "b"}, {"role": "assistant", "text": "c"}]
    m = guard.build_messages(h, "d", 10, 1000)
    assert m == [{"role": "user", "content": "a\nb"}, {"role": "assistant", "content": "c"}, {"role": "user", "content": "d"}]
    assert guard.build_messages(None, "hi", 10, 1000) == [{"role": "user", "content": "hi"}]
    kept = guard.build_messages([{"role": "assistant", "text": "어느 날의 금요일인지 알려 주세요."}], "12월 18일", 10, 1000)
    assert kept == [{"role": "user", "content": "[직전 답변]\n어느 날의 금요일인지 알려 주세요.\n12월 18일"}]


@pytest.mark.parametrize("text,cmd,args", [
    ("내일 연차 쓸게요", "/연차", "2026-11-28"), ("모레 오전 반차", "/오전반차", "2026-11-29"), ("12/28 오후반차 보상", "/오후반차", "2026-12-28 보상"), ("12/24 연차 보상으로", "/연차", "2026-12-24 보상"),
    ("2027-01-05 휴가", "/연차", "2027-01-05"), ("3/1 연차", "/연차", "2027-03-01"),
    ("연장근무 2시간 할게", "/연장", "2"), ("출근할게", "/출근", ""), ("퇴근", "/퇴근", ""), ("외근 나갑니다", "/외근", ""), ("직출근 기록", "/직출근", ""),
])
def test_fallback_proposals(text, cmd, args):
    p = fallback.reply(text, "2026-11-27")["proposal"]
    assert p and p["command"] == cmd and p["args"] == args


def test_fallback_no_proposal_cases():
    t = "2026-11-27"
    assert fallback.reply("연차 쓸래", t)["proposal"] is None and "날짜" in fallback.reply("연차 쓸래", t)["reply"]
    assert fallback.reply("경비 처리해줘", t)["proposal"] is None and "[확정]" in fallback.reply("경비 처리해줘", t)["reply"]
    assert "/출근" in fallback.reply("도움말", t)["reply"]
    assert "이해하지 못" in fallback.reply("오늘 점심 뭐 먹지", t)["reply"]
    assert "my AI" in fallback.reply("안녕", t)["reply"]


def test_client_request_format_and_parsing():
    seen = {}

    def handler(req: httpx.Request):
        seen["body"] = json.loads(req.content)
        seen["key"] = req.headers.get("x-api-key")
        seen["ver"] = req.headers.get("anthropic-version")
        return httpx.Response(200, json={"content": [{"type": "text", "text": "네"}, {"type": "tool_use", "name": "propose_command", "input": {"command": "/출근", "summary": "출근"}}],
                                         "usage": {"input_tokens": 5, "output_tokens": 3}})
    c = ClaudeClient("test-key", transport=httpx.MockTransport(handler))
    r = c.complete("시스템", [{"role": "user", "content": "안녕"}], [{"name": "propose_command"}])
    assert seen["body"]["model"] == ALLOWED_MODEL == "claude-haiku-5-5" and seen["body"]["system"] == "시스템"
    assert seen["key"] == "test-key" and seen["ver"] == "2023-06-01" and seen["body"]["tools"][0]["name"] == "propose_command"
    assert seen["body"]["thinking"] == {"type": "disabled"}          # 생각이 토큰을 다 쓰는 문제 방지
    assert r["text"] == "네" and r["tool"]["name"] == "propose_command"


def test_client_errors_and_model_required():
    def bad(req):
        return httpx.Response(401, json={"error": {"message": "invalid x-api-key"}})
    with pytest.raises(AIError) as e:
        ClaudeClient("k", transport=httpx.MockTransport(bad)).complete("s", [{"role": "user", "content": "a"}])
    assert e.value.status == 401 and "k" not in str(e.value).replace("invalid x-api-key", "").replace("Claude 호출 실패(401)", "")

    def boom(req):
        raise httpx.ConnectError("net")
    with pytest.raises(AIError):
        ClaudeClient("k", transport=httpx.MockTransport(boom)).complete("s", [])
    assert ClaudeClient("k", model="claude-opus-5-5").model == "claude-opus-5-5"   # 모델은 소유자가 AI 연결에서 고른다
    with pytest.raises(ValueError):
        ClaudeClient("k", model=" ")


def test_slash_free_text_only_counts_once_per_message(client, auth, ai):
    say(client, auth("u_me"), "안녕")
    assert client.get("/bot/usage", headers=auth("u_me")).json()["used"] == 1


# ===================== 일반 질문(시스템 밖): 판단 → 웹 검색 → 분석·대응 방안 =====================
def sse(client, h, text, history=None):
    import json as _j
    with client.stream("POST", "/bot/stream", json={"text": text, "history": history or []}, headers=h) as r:
        assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
        return [_j.loads(line[6:]) for line in r.iter_lines() if line.startswith("data: ")]


def test_system_question_uses_single_call_and_stays_system(client, auth, ai):
    j = say(client, auth("u_me"), "내일 연차 쓰고 싶어")
    assert j["route"] == "system" and j["searches"] == [] and j["sources"] == []
    assert [c["kind"] for c in ai.calls] == ["system"] and len(ai.route_calls) == 1          # v4.61: 뜻은 LLM 분류기가 판단(작은 호출 1회) + 본 호출 1회


def test_general_question_is_routed_then_searched_and_counts_once(client, auth, ai):
    ai.route_general = True
    j = say(client, auth("u_me"), "오늘 서버 점검하는데 에러 났어. connect() failed (111: Connection refused)")
    assert j["mode"] == "claude" and j["route"] == "general" and j["reply"] == "답1답2"
    assert j["searches"] == ["nginx connect() failed (111: Connection refused)"] and j["sources"] == [{"title": "t", "url": "https://example.com/a"}]
    assert [c["kind"] for c in ai.calls] == ["general"] and len(ai.route_calls) == 1          # 판단(GENERAL) → 일반 질문 호출(시스템 호출은 하지 않음)
    assert j["usage"]["used"] == 1                                              # 내부 호출이 여러 번이어도 한도는 1회만 차감
    gen = ai.calls[0]
    assert [t.get("name") for t in gen["tools"]] == ["web_search"] and gen["tools"][0]["type"].startswith("web_search")   # 일반 질문에는 웹 검색만
    assert gen["max_tokens"] > 600
    for secret in ("김서연", "seoyeon", "E-0021", "시차 근무", "연차 잔여"):
        assert secret not in gen["system"]                                       # 회사·개인 정보는 일반 질문 호출에 전달하지 않음


def test_general_route_never_calls_system_handler(client, auth, ai):
    ai.route_general = True
    ai.text = "저는 근태만 도와드려요."                                          # 시스템 호출은 아예 일어나지 않으므로 이 답은 나오지 않는다
    j = say(client, auth("u_me"), "파이썬 리스트 정렬")
    assert j["reply"] == "답1답2" and "근태만" not in j["reply"]


def test_general_answer_without_search_offers_manual_search(client, auth, ai):
    ai.route_general = True
    ai.general_events = [{"type": "text", "text": "검색 없이 아는 대로 답합니다."}, {"type": "stop", "reason": "end_turn"}, {"type": "usage", "in": 10, "out": 5}]
    j = say(client, auth("u_me"), "삼성전자의 26년 이번 분기 배당금은?")
    assert j["route"] == "general" and j["searches"] == [] and j["search_offer"] == "삼성전자의 26년 이번 분기 배당금은?"
    assert ai.calls[0]["tool_choice"] is None and len(ai.route_calls) == 1


def test_force_search_stays_general_and_requires_web_search(client, auth, ai):
    ai.route_general = False                       # 분류기가 돌면 SYSTEM. 수동 검색은 분류기를 타지 않아야 한다.
    r = client.post("/bot/message", json={"text": "삼성전자의 26년 이번 분기 배당금은?", "force_search": True,
                                          "history": [{"role": "assistant", "text": "검색할 수 없습니다.", "route": "general"}]}, headers=auth("u_me"))
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["route"] == "general" and j["searches"] and j["search_offer"] is None and ai.route_calls == []
    call = ai.calls[0]
    assert call["kind"] == "general" and call["tool_choice"] == {"type": "any"}
    assert [t.get("name") for t in call["tools"]] == ["web_search"]
    assert "웹 검색을 명시적으로 요청" in call["system"]


def test_general_falls_back_to_plain_answer_when_web_search_unavailable(client, auth, ai):
    ai.route_general, ai.web_error_status = True, 400
    ai.general_events = [{"type": "text", "text": "검색 없이 답"}]
    j = say(client, auth("u_me"), "docker 최신 버전 권한 오류")
    assert j["reply"] == "검색 없이 답" and any("웹 검색을 사용할 수 없어" in n for n in j["notes"])
    assert [bool(c["tools"]) for c in ai.calls if c.get("kind") == "general"] == [True, False]


def test_general_errors_are_reported_without_breaking(client, auth, ai):
    ai.route_general, ai.general_fail_after = True, "부분 답변"
    j = say(client, auth("u_me"), "최신 뉴스")
    assert j["reply"].startswith("부분 답변") and "끊겼습니다" in j["reply"]
    ai.general_fail_after, ai.web_error_status = None, 500
    j = say(client, auth("u_jh"), "최신 뉴스")
    assert "답변을 만들지 못했습니다" in j["reply"] and j["route"] == "general"


def test_stream_endpoint_events_for_system_and_general(client, auth, ai):
    h = auth("u_me")
    ai.text, ai.tool = "안녕하세요 도와드릴게요", tool()
    ev = sse(client, h, "12월 1일 연차")
    assert [e["type"] for e in ev] == ["meta", "route", "text", "proposal", "done"]      # v5.2 라운드 글은 정리해서 한 번에
    assert "".join(e["text"] for e in ev if e["type"] == "text") == "안녕하세요 도와드릴게요"
    assert ev[0]["mode"] == "claude" and ev[1]["route"] == "system" and ev[3]["proposal"]["command"] == "/연차" and ev[-1]["route"] == "system" and ev[-1]["usage"]["used"] == 1
    ai.route_general = True
    ev = sse(client, h, "nginx 502 최근 이슈")
    assert [e["type"] for e in ev] == ["meta", "route", "search", "sources", "text", "done"] and ev[1]["route"] == "general"   # 짧은 답은 첫 문단 판정 뒤 한 번에
    assert ev[-1]["route"] == "general" and ev[-1]["usage"]["used"] == 2


def test_stream_endpoint_fallback_validation_and_auth(client, auth, ctx):
    ev = sse(client, auth("u_me"), "12월 1일 연차 쓸게")                  # 키 없음 → 일반 챗봇도 같은 이벤트 형식
    assert [e["type"] for e in ev] == ["meta", "note", "text", "proposal", "done"] and ev[0]["mode"] == "fallback" and ev[0]["reason"] == "disabled"
    assert client.post("/bot/stream", json={"text": "  "}, headers=auth("u_me")).status_code == 400
    assert client.post("/bot/stream", json={"text": "hi"}).status_code == 401
    assert client.post("/bot/stream", json={"text": "hi"}, headers=auth("u_new1")).status_code == 403


def test_stream_limit_notice_and_label(client, auth, ctx, ai):
    ctx.settings = dataclasses.replace(ctx.settings, ai_daily_in_tokens=230)   # "a" 1건(분류 30+본문 200)이면 입력 한도
    h = auth("u_me")
    say(client, h, "a")
    ev = sse(client, h, "내일 연차 쓸게")
    assert ev[0]["mode"] == "fallback" and ev[0]["reason"] == "limit" and "입력 토큰" in ev[0]["notice"]
    assert "Claude" not in ev[0]["notice"]                                       # 화면 표기는 '하이쿠 5.5'


# ---------- ClaudeClient.stream: SSE 정규화 ----------
def sse_bytes(*events):
    import json as _j
    return "".join(f"event: {e['type']}\ndata: {_j.dumps(e, ensure_ascii=False)}\n\n" for e in events).encode()


def test_client_stream_normalizes_text_search_sources_and_tool():
    evs = [
        {"type": "message_start", "message": {}},
        {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
        {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "검색해 볼게요."}},
        {"type": "content_block_stop", "index": 0},
        {"type": "content_block_start", "index": 1, "content_block": {"type": "server_tool_use", "id": "s1", "name": "web_search", "input": {}}},
        {"type": "content_block_delta", "index": 1, "delta": {"type": "input_json_delta", "partial_json": "{\"query\": \"nginx 111 "}},
        {"type": "content_block_delta", "index": 1, "delta": {"type": "input_json_delta", "partial_json": "refused\"}"}},
        {"type": "content_block_stop", "index": 1},
        {"type": "content_block_start", "index": 2, "content_block": {"type": "web_search_tool_result", "tool_use_id": "s1",
                                                                       "content": [{"type": "web_search_result", "title": "문서", "url": "https://a.example/x"}, {"type": "web_search_result", "title": "t2", "url": "https://b.example/y"}]}},
        {"type": "content_block_stop", "index": 2},
        {"type": "content_block_start", "index": 3, "content_block": {"type": "text", "text": ""}},
        {"type": "content_block_delta", "index": 3, "delta": {"type": "text_delta", "text": "원인은 ..."}},
        {"type": "content_block_delta", "index": 3, "delta": {"type": "citations_delta", "citation": {"type": "web_search_result_location", "url": "https://a.example/x"}}},
        {"type": "content_block_stop", "index": 3},
        {"type": "content_block_start", "index": 5, "content_block": {"type": "text", "text": ""}},
        {"type": "content_block_delta", "index": 5, "delta": {"type": "text_delta", "text": "이어지는 문장"}},
        {"type": "content_block_stop", "index": 5},
        {"type": "content_block_start", "index": 4, "content_block": {"type": "tool_use", "id": "t1", "name": "propose_command", "input": {}}},
        {"type": "content_block_delta", "index": 4, "delta": {"type": "input_json_delta", "partial_json": "{\"command\": \"/출근\", \"summary\": \"출근\"}"}},
        {"type": "content_block_stop", "index": 4},
        {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {}},
        {"type": "message_stop"},
    ]
    seen = {}

    def handler(req):
        seen["body"] = json.loads(req.content)
        return httpx.Response(200, content=sse_bytes(*evs), headers={"content-type": "text/event-stream"})
    c = ClaudeClient("k", transport=httpx.MockTransport(handler))
    out = list(c.stream("sys", [{"role": "user", "content": "q"}], [{"type": "web_search_20250305", "name": "web_search"}], 900))
    assert seen["body"]["stream"] is True and seen["body"]["model"] == "claude-haiku-5-5" and seen["body"]["thinking"] == {"type": "disabled"}
    assert [e["type"] for e in out] == ["text", "search", "sources", "text", "text", "text", "tool", "stop", "usage"]
    assert out[0]["text"] == "검색해 볼게요." and out[1]["query"] == "nginx 111 refused"
    assert [x["url"] for x in out[2]["items"]] == ["https://a.example/x", "https://b.example/y"]
    assert out[3]["text"] == "\n\n" and out[4]["text"] == "원인은 ..."                  # 검색 앞뒤 텍스트 블록은 문단으로 분리
    assert out[5]["text"] == "이어지는 문장"                                              # 인용으로 쪼개진 텍스트 블록은 문단 구분 없이 이어 붙임(문장 중간 줄바꿈 방지)
    assert {k: v for k, v in out[6].items() if k != "id"} == {"type": "tool", "name": "propose_command", "input": {"command": "/출근", "summary": "출근"}}   # v4.76: id 도 함께
    assert out[7]["reason"] == "end_turn"


def test_client_stream_errors():
    def bad(req):
        return httpx.Response(400, json={"error": {"message": "web_search tool is not enabled"}})
    with pytest.raises(AIError) as e:
        list(ClaudeClient("k", transport=httpx.MockTransport(bad)).stream("s", [{"role": "user", "content": "a"}], None))
    assert e.value.status == 400 and "web_search" in str(e.value)

    def mid(req):
        return httpx.Response(200, content=sse_bytes({"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}}))
    with pytest.raises(AIError):
        list(ClaudeClient("k", transport=httpx.MockTransport(mid)).stream("s", [{"role": "user", "content": "a"}]))

    def boom(req):
        raise httpx.ConnectError("net")
    with pytest.raises(AIError):
        list(ClaudeClient("k", transport=httpx.MockTransport(boom)).stream("s", []))


def test_classifier_uses_recent_context_and_small_budget(client, auth, ai):
    ai.route_general = True
    hist = [{"role": "user", "text": "서버 점검하는데 에러 났어"}, {"role": "assistant", "text": "에러 문구를 알려 주세요"}]
    say(client, auth("u_me"), "connect() failed (111: Connection refused)", hist)
    rc = ai.route_calls[0]
    assert rc["max_tokens"] <= 10 and [m["role"] for m in rc["messages"]] == ["user", "assistant", "user"]   # 후속 정보도 맥락으로 판단


def test_classifier_failure_goes_to_system_route_and_fallback(client, auth, ai):
    ai.err = True
    j = say(client, auth("u_me"), "12월 1일 연차 쓸게")
    assert j["mode"] == "fallback" and j["reason"] == "unavailable" and j["proposal"]["command"] == "/연차"


def test_short_followup_after_general_answer_keeps_context(client, auth, ai):
    ai.route_general = False
    hist = [{"role": "user", "text": "링컨 대통령은 몇%로 당선 됐지?"},
            {"role": "assistant", "text": "1860년 득표율은 39.8%입니다.", "route": "general"}]
    ai.route_general = True                                    # v4.61: 후속인지도 분류기가 판단(직전 분류 힌트를 받음)
    j = say(client, auth("u_me"), "당시 경쟁자는 누구누구?", hist)
    assert j["route"] == "general" and j["reply"] and ai.route_calls[0]["messages"][-1]["content"].startswith("[직전 답변 분류: GENERAL]")
    assert j["notes"] == []                                    # 이어지는 질문에는 '질문이 짧아' 안내를 반복하지 않는다
    assert any("39.8%" in m["content"] for m in ai.calls[0]["messages"])


def test_followup_after_general_answer_is_judged_by_classifier_with_hint(client, auth, ai):
    ai.route_general = True                        # v4.61: 단어 목록으로 이어 붙이지 않고, 힌트를 준 분류기 판단을 따른다
    hist = [{"role": "user", "text": "서버 점검하는데 에러 났어"}, {"role": "assistant", "text": "에러 문구를 알려 주세요", "route": "general"}]
    j = say(client, auth("u_me"), "connect() failed (111: Connection refused)", hist)
    assert j["route"] == "general" and len(ai.route_calls) == 1 and [c["kind"] for c in ai.calls] == ["general"]
    assert ai.route_calls[0]["messages"][-1]["content"].startswith("[직전 답변 분류: GENERAL]")


def test_system_word_after_general_answer_asks_classifier_with_hint(client, auth, ai):
    hist = [{"role": "user", "text": "nginx 502"}, {"role": "assistant", "text": "원인 분석...", "route": "general"}]
    j = say(client, auth("u_me"), "그건 됐고 내일 연차 쓸래", hist)      # 일반 흐름 중이어도 새 근태 요청이면 분류기가 SYSTEM(힌트 포함)
    assert j["route"] == "system" and len(ai.route_calls) == 1
    assert ai.route_calls[0]["messages"][-1]["content"].startswith("[직전 답변 분류: GENERAL]")
    ai.route_calls.clear()
    hist2 = [{"role": "user", "text": "내일 연차"}, {"role": "assistant", "text": "제안드릴게요", "route": "system"}]
    say(client, auth("u_jh"), "nginx 502 왜 나?", hist2)
    assert not ai.route_calls[0]["messages"][-1]["content"].startswith("[직전 답변 분류")        # 직전이 시스템 답변이면 힌트를 주지 않음(오분류 방지)


def test_history_without_route_field_still_works(client, auth, ai):
    hist = [{"role": "assistant", "text": "저는 근태만 도와드려요"}]
    assert say(client, auth("u_me"), "서버 에러 로그 봐줘", hist)["route"] == "system" and len(ai.route_calls) == 1   # 힌트 없음 → 분류기 판단(FakeAI 는 SYSTEM)


def test_general_preface_before_search_is_dropped(client, auth, ai):
    ai.route_general = True
    ai.general_events = [{"type": "text", "text": "검색해 보겠습니다."}, {"type": "search", "query": "q"},
                         {"type": "sources", "items": [{"title": "t", "url": "https://example.com/a"}]},
                         {"type": "text", "text": "\n\n본 답변"}, {"type": "stop", "reason": "end_turn"}]
    j = say(client, auth("u_me"), "삼성전자 주가는?")
    assert j["reply"].strip() == "본 답변" and "검색해 보겠습니다" not in j["reply"]


def test_empty_general_answer_is_replaced(client, auth, ai):
    ai.route_general = True
    ai.general_events = [{"type": "stop", "reason": "end_turn"}, {"type": "usage", "in": 1, "out": 1}]
    j = say(client, auth("u_me"), "최근 5년간 서울의 기온 트렌드 차트를 그려보자.")
    assert "답변을 만들지 못했습니다" in j["reply"] and j["route"] == "general"


def test_route_follows_classifier_without_word_override_v461(client, auth, ai):
    """v4.61: 물음표·단어 유무로 분류 결과를 뒤집지 않는다('내 PJT 몇 개야?' 가 웹 검색으로 가던 문제). 판단은 LLM 분류기."""
    ai.route_general = True
    j = say(client, auth("u_me"), "오늘 날씨는?")
    assert j["route"] == "general" and j["reply"] and ai.calls[0]["kind"] == "general"
    assert j["notes"] == ["질문이 짧아 답변이 제한적일 수 있습니다."]
    ai.route_general = False
    ai.calls.clear()
    j = say(client, auth("u_me"), "내 PJT 몇 개야?")                   # 근태 단어가 없어도 분류기가 SYSTEM 이면 시스템 경로(웹 검색 아님)
    assert j["route"] == "system" and ai.calls[-1]["kind"] == "system" and j["searches"] == []
    j = say(client, auth("u_owner"), "내일 연차?")                     # 짧은 근태 질문은 안내 없이 시스템 경로
    assert j["route"] == "system" and ai.calls[-1]["kind"] == "system" and j["notes"] == []


def test_other_route_answers_lightly_without_tools_or_proposals(client, auth, ai):
    ai.route_other = True
    j = say(client, auth("u_me"), "안녕하세요 고마워요")
    assert j["route"] == "other" and "반갑습니다" in j["reply"] and j["proposal"] is None and j["usage"]["used"] == 1
    assert [c["kind"] for c in ai.calls] == ["other"] and ai.calls[0]["tools"] is None and len(ai.route_calls) == 1


def test_system_prompt_has_date_table_with_weekdays_and_holidays(client, auth, ai):
    say(client, auth("u_me"), "다음주 월요일 연차")
    sysmsg = ai.calls[0]["system"]
    assert "11/27(금)[오늘]=2026-11-27" in sysmsg and "11/28(토)[휴일]=2026-11-28" in sysmsg and "11/30(월)=2026-11-30" in sysmsg
    assert "12/25(금)[공휴일(성탄절)]=2026-12-25" in sysmsg                                   # 시드 공휴일 표시


def test_client_stream_reports_token_usage():
    import httpx
    from app.agent.client import ClaudeClient
    evs = [{"type": "message_start", "message": {"usage": {"input_tokens": 120, "output_tokens": 1}}},
           {"type": "content_block_start", "index": 0, "content_block": {"type": "text"}},
           {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "답"}},
           {"type": "content_block_stop", "index": 0},
           {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 37}}]
    body = "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in evs).encode()
    c = ClaudeClient("k", transport=httpx.MockTransport(lambda r: httpx.Response(200, content=body, headers={"content-type": "text/event-stream"})))
    out = list(c.stream("s", [{"role": "user", "content": "q"}]))
    assert out[-1] == {"type": "usage", "in": 120, "out": 37}


def test_general_preface_without_search_is_dropped(client, auth, ai):
    ai.route_general = True
    ai.general_events = [{"type": "text", "text": "I'll answer from general knowledge rather than search, since this is a stable concept."},
                         {"type": "text", "text": "\n\n양자컴퓨터는 "}, {"type": "text", "text": "큐비트를 쓰는 계산 장치입니다.\n\n- 원리: 중첩"}]
    j = say(client, auth("u_me"), "양자컴퓨터는?")
    assert j["reply"].startswith("양자컴퓨터는 큐비트를 쓰는 계산 장치입니다.") and "I'll" not in j["reply"] and "- 원리: 중첩" in j["reply"]


def test_general_korean_announcement_dropped_but_real_first_paragraph_kept(client, auth, ai):
    ai.route_general = True
    ai.general_events = [{"type": "text", "text": "일반 지식으로 답변드리겠습니다.\n\n리만 가설은 소수 분포에 관한 추측입니다."}]
    assert say(client, auth("u_me"), "리만가설")["reply"] == "리만 가설은 소수 분포에 관한 추측입니다."
    ai.general_events = [{"type": "text", "text": "리만 가설은 1859년의 추측입니다.\n\n- 내용: 영점"}]
    assert say(client, auth("u_me"), "리만가설")["reply"] == "리만 가설은 1859년의 추측입니다.\n\n- 내용: 영점"
    ai.general_events = [{"type": "text", "text": "짧은 답입니다."}]                       # 한 문단뿐이면 그대로
    assert say(client, auth("u_me"), "짧게")["reply"] == "짧은 답입니다."


def test_small_talk_is_other_without_search_offer_or_short_note(client, auth, ai):
    """'안녕?' 처럼 물음표가 있는 인사는 일반 질문(웹 검색)이 아니다: [구글 검색] 버튼·'질문이 짧아' 안내 없음, 판단 호출도 생략."""
    ai.route_general = True
    for t in ("안녕?", "안녕하세요?", "고마워!", "감사합니다~"):
        j = say(client, auth("u_me"), t)
        assert j["route"] == "other" and j["search_offer"] is None and j["notes"] == [], (t, j)
    assert ai.route_calls == []
    j = say(client, auth("u_me"), "감사 보고서 양식 알려줘?")               # '감사'로 시작해도 정보 질문은 그대로 판단
    assert j["route"] == "general"


def test_work_question_is_system_with_today_records(client, auth, ai, ctx):
    """'내 오늘 근무 내용은?' 은 근태 질문: 대화 기록이 아니라 서버의 오늘 기록·근무 시간으로 답한다."""
    me = auth("u_me")
    ctx.clock.set("2026-11-27T09:50:00+09:00")
    client.post("/attendance/punch", json={"kind": "in", "samples": [{"lat": 37.5348, "lng": 126.9023, "acc": 10}] * 3}, headers=me)
    ctx.clock.set("2026-11-27T19:10:00+09:00")
    client.post("/attendance/punch", json={"kind": "out", "samples": [{"lat": 37.5348, "lng": 126.9023, "acc": 10}] * 3}, headers=me)
    ai.route_general = True                                           # 판단기가 일반이라고 해도 '근무' 단어가 있으면 일반으로 바꾸지 않는다
    j = say(client, me, "내 오늘 근무 내용은?")
    assert j["route"] != "general" or ai.route_calls, j
    ai.route_general = False
    ai.calls.clear()
    j = say(client, me, "내 오늘 근무 내용은?")
    assert j["route"] == "system" and j["notes"] == []
    system = ai.calls[-1]["system"]
    assert "오늘 기록: 09:50 출근(" in system and ", 19:10 퇴근(" in system and "오늘 근무 " in system and "이번 주 실근무" in system and "첫 근태 기록일" in system
    assert "최근 기록: 2026-11-27 19:10 퇴근(" in system and "37.53" not in system          # 장소 이름만, 좌표 없음(v4.61)


def test_general_prompt_uses_korean_region_for_local_questions(ctx):
    from app.agent import prompts
    from app.services import bot_service
    me = {**ctx.repo.get("users", "u_me"), "id": "u_me"}
    assert bot_service._region(ctx, me) == "대한민국 서울"                          # 사업장 주소가 없으면 서울
    assert "근무지 지역(대한민국 서울)" in prompts.build_general("2026-11-27", 5, bot_service._region(ctx, me))


def test_token_saving_rules_v445(client, auth, ai):
    """v4.45 토큰 절감: 규칙 판단(분류 호출 생략) · 차트 규칙은 차트를 부탁할 때만 · 웹 검색은 2회·적은 본문."""
    from app.agent.tools import WEB_TOOL
    from app.services.bot_service import _rule_route
    assert _rule_route("/연차 12/24") == "system" and _rule_route("안녕?") == "other"
    for t in ("퇴근할게요", "나 출근", "최근 내 위치 등록", "출근 시간 관련 근로기준법은?", "영업팀 지각 평균 알려줘", "오늘 날씨 어때?"):
        assert _rule_route(t) is None, t                                                    # v4.61: 슬래시·인사 밖은 모두 LLM 이 뜻으로 판단
    assert WEB_TOOL["max_uses"] == 1 and WEB_TOOL["search_context_size"] == "low"
    ai.route_general = True
    say(client, auth("u_me"), "삼성전자 주가는?")
    assert "```chart" not in ai.calls[-1]["system"]
    say(client, auth("u_jh"), "삼성전자 주가 추이 차트로 보여줘")
    assert "```chart" in ai.calls[-1]["system"]


def test_deep_search_only_when_user_asks(client, auth, ai):
    """평소 자동 검색은 가볍게(1회·본문 적게), [구글 검색] 버튼이나 '자세히 검색해줘'는 깊게(4회·본문 보통)."""
    ai.route_general = True
    say(client, auth("u_me"), "삼성전자 주가는?")
    assert ai.calls[-1]["tools"][0]["max_uses"] == 1 and ai.calls[-1]["tools"][0]["search_context_size"] == "low"
    client.post("/bot/message", json={"text": "삼성전자 주가는?", "history": [], "force_search": True}, headers=auth("u_me"))
    assert ai.calls[-1]["tools"][0]["max_uses"] == 4 and ai.calls[-1]["tools"][0]["search_context_size"] == "medium"
    say(client, auth("u_jh"), "nginx 502 원인 자세히 검색해줘")
    assert ai.calls[-1]["tools"][0]["max_uses"] == 4


def test_search_only_when_fresh_info_needed_v455(client, auth, ai):
    """v4.55: 최신 정보가 필요한 표현이 있을 때만 웹 검색(1회). 없으면 지식으로 답 + [구글 검색] 버튼. 이어지는 질문은 앞선 답 기반."""
    from app.services.bot_service import _web_plan
    ai.route_general = True
    ai.general_events = [{"type": "text", "text": "sorted() 를 쓰면 됩니다."}, {"type": "stop", "reason": "end_turn"}, {"type": "usage", "in": 10, "out": 5}]
    j = say(client, auth("u_me"), "파이썬 리스트 정렬하는 방법")
    gen = ai.calls[-1]
    assert not gen["tools"] and "웹 검색 없음" in gen["system"] and j["search_offer"] == "파이썬 리스트 정렬하는 방법" and j["searches"] == []
    say(client, auth("u_me"), "TKG그룹에 대해 조사좀")
    assert ai.calls[-1]["tools"][0]["max_uses"] == 1
    fresh = [{"role": "user", "text": "삼성전자 주가 알려줘"}, {"role": "assistant", "text": "…", "route": "general"}]
    plain = [{"role": "user", "text": "파이썬이 뭐야"}, {"role": "assistant", "text": "…", "route": "general"}]
    assert _web_plan("LG전자는?", fresh) == "one"                  # 최신 주제에서 대상만 바꾼 짧은 후속 질문
    assert _web_plan("그럼 장점은?", plain) is None                  # 이어지는 일반 질문은 앞선 답으로
    assert _web_plan("그 회사 장단점을 길게 비교해서 설명해 줄 수 있을까요 부탁해요", fresh) is None   # 긴 후속 설명 요청은 검색 없이
    assert _web_plan("더 찾아줘", plain) == "deep" and _web_plan("아무거나", [], force=True) == "deep"


def test_fallback_query_vs_command_v461():
    """v4.61: AI 를 못 쓸 때도 조회·변경 문장에는 기록 명령을 제안하지 않는다(골든 57건 오제안 회귀). 위치 조회는 장소·시각으로 답한다."""
    t = "2026-11-27"
    s_in = {"open": True, "recs": [{"kind": "in", "hm": "09:02", "site": "본사"}], "last": {"d": t, "kind": "in", "hm": "09:02", "site": "본사"}}
    s_none = {"open": False, "recs": [], "last": {"d": "2026-11-26", "kind": "out", "hm": "18:05", "site": "본사"}}
    # 명령 형태 → 제안
    for text, cmd in (("나 출근", "/출근"), ("출근 ㄱ", "/출근"), ("지금 바로 출근 기록해줘", "/출근"), ("외근 시작", "/외근")):
        r = fallback.reply(text, t, s_none)
        assert r["proposal"] and r["proposal"]["command"] == cmd, (text, r)
    assert fallback.reply("퇴근 기록해줘", t, s_in)["proposal"]["command"] == "/퇴근"
    # 상태와 맞지 않으면 제안하지 않음
    assert fallback.reply("나 출근", t, s_in)["proposal"] is None and "이미 근무 중" in fallback.reply("나 출근", t, s_in)["reply"]
    assert fallback.reply("퇴근 기록해줘", t, s_none)["proposal"] is None
    # 위치 조회: 장소와 시각으로 답함(좌표 없음), 오늘 기록이 없으면 최근 기록
    r = fallback.reply("최근 내 위치 등록", t, s_in)
    assert r["proposal"] is None and "본사에 09:02 출근으로 등록되어 있습니다" in r["reply"]
    r = fallback.reply("최근 내 위치 등록", t, s_none)
    assert "2026-11-26 본사에 18:05 퇴근으로 등록되어 있습니다" in r["reply"]
    # 조회·변경·잘못된 입력 → 제안 없음
    for text in ("출근 기록 확인해줘", "출근 시간이 몇 시야?", "오늘 출근 취소해줘", "퇴근 시간 바꿔줘", "어제 몇 시에 퇴근했어?",
                 "출근 1시간 전에 찍어도 돼?", "우리 팀 오늘 출근 현황 알려줘", "13/45 연차 올려줘", "12/24 연차하고 12/25 연차 둘 다 넣어줘",
                 "이미 내일 연차 있는데 한 번 더 등록해줘", "연장 25시간", "18:00~17:00 연장", "지난주 연장 2시간 등록해줘",
                 "내일 연장하고 모레 연차 같이 넣어줘", "오늘 연차 쓸 수 있어?"):
        assert fallback.reply(text, t, s_in)["proposal"] is None, text
    r = fallback.reply("출근 기록 확인해줘", t, s_in)
    assert "본사에 09:02 출근" in r["reply"]
    assert fallback.reply("연장 18:00~21:00", t, s_in)["proposal"]["args"] == "18:00~21:00"


def test_fallback_location_words_with_punch_command_v465():
    """v4.65: '현재 위치·여기' 같은 자리 말이 붙어도 기록 종류 + 남겨 달라는 말이면 기록 명령(운영 실사용 오답 회귀).
    기록 종류 없이 위치만 물으면 지금처럼 위치 조회로 답한다."""
    t = "2026-12-10"
    s_in = {"open": True, "recs": [{"kind": "in", "hm": "08:33", "site": "사업장_본사"}], "last": {"d": t, "kind": "in", "hm": "08:33", "site": "사업장_본사"}}
    for text in ("나 현재 위치 외근 등록", "현재 위치로 외근 등록해줘", "여기서 외근 남겨줘", "외근 등록", "외근으로 등록해 주세요"):
        r = fallback.reply(text, t, s_in)
        assert r["proposal"] and r["proposal"]["command"] == "/외근", (text, r)
    for text in ("최근 내 위치 등록", "내 위치 어디로 등록됐어?"):
        r = fallback.reply(text, t, s_in)
        assert r["proposal"] is None and "사업장_본사에 08:33 출근으로 등록되어 있습니다" in r["reply"], text
    assert "바꿀 수 없습니다" in fallback.reply("위치가 틀렸어", t, s_in)["reply"]
    assert fallback.reply("여기서 출근 등록해줘", t, s_in)["proposal"] is None          # 이미 근무 중 → 중복 제안 안 함


def test_prompt_examples_do_not_leak_holdout_cases_v461():
    """분류·시스템 프롬프트의 예문은 골든 holdout(출시 판정용) 문장을 쓰지 않는다. 쓰면 점수가 부풀려진다."""
    import glob
    import re as _re
    from pathlib import Path
    from app.agent import prompts
    norm = lambda s: _re.sub(r"[\s?？!.~]", "", s)
    text = norm(prompts.CLASSIFY + prompts.TEMPLATE + prompts.INTERNAL + prompts.OTHER)
    hold = []
    for p in glob.glob(str(Path(__file__).parent / "ai_eval" / "cases" / "*.jsonl")):
        for line in open(p, encoding="utf-8"):
            c = json.loads(line)
            if c["split"] == "holdout" and len(norm(c["input"]["text"])) >= 4 and norm(c["input"]["text"]) in text:
                hold.append(c["id"])
    assert hold == []


def test_fallback_uses_today_state_v460():
    """기본 응답(규칙)도 오늘 기록을 본다: 중복 출근을 막고, 위치 질문은 정정 안내, 모르는 말은 예시를 준다(v4.60)."""
    t = "2026-11-27"
    none = {"open": False, "recs": []}
    done_in = {"open": True, "recs": [{"kind": "in", "hm": "07:36", "site": ""}]}
    # 이미 한 일(과거형): 기록이 없으면 확인 후 기록 제안, 있으면 제안하지 않음
    r = fallback.reply("출근했어", t, none)
    assert r["proposal"] and r["proposal"]["command"] == "/출근" and "아직 없어요" in r["reply"]
    r = fallback.reply("출근했어", t, done_in)
    assert r["proposal"] is None and "07:36에 이미 출근 기록" in r["reply"]
    # 위치 후속 질문: 기록된 위치는 바꾸지 않고 정정 안내, 제안 없음
    r = fallback.reply("위치가 틀렸어", t, done_in)
    assert r["proposal"] is None and "바꿀 수 없습니다" in r["reply"] and "07:36" in r["reply"] and "정정" in r["reply"]
    assert "아직 기록이 없어요" in fallback.reply("위치 다시 확인", t, none)["reply"]
    # 휴가 말은 위치 규칙에 걸리지 않는다
    assert fallback.reply("내일 연차 위치 상관없어", t, done_in)["proposal"]["command"] == "/연차"
    # 모르는 말: 예시 제시
    assert "이렇게 말해 보세요" in fallback.reply("오늘 점심 뭐 먹지", t, none)["reply"]


# ---------- v4.76 근태 질의응답: LLM 문맥 판단 → 내 정보 조회 → LLM 답 ----------
class LookupAI(FakeAI):
    """시스템 답 1회차에 lookup_my_info 를 부르고, 2회차에 도구 결과를 읽어 답한다."""

    def __init__(self, inp):
        super().__init__()
        self.inp, self.results = inp, []

    def stream(self, system, messages, tools=None, max_tokens=600, tool_choice=None):
        self.calls.append({"system": system, "messages": messages, "tools": tools})
        last = messages[-1]["content"]
        if isinstance(last, list) and last and last[0].get("type") == "tool_result":
            out = json.loads(last[0]["content"])
            self.results.append(out)
            items = out.get("items") or out.get("records") or out.get("leaves") or out.get("weeks") or []
            yield {"type": "text", "text": f"조회 결과 {len(items)}건입니다."}
        else:
            yield {"type": "text", "text": "확인해 볼게요."}
            yield {"type": "tool", "id": "tu1", "name": "lookup_my_info", "input": self.inp}
        yield {"type": "usage", "in": 100, "out": 10}


def test_my_info_lookup_schedule_from_this_device_v476(client, auth, ctx):
    ctx.ai = LookupAI({"topic": "schedule", "from": "2026-11-28", "to": "2026-11-28"})
    local = {"schedule": [{"date": "2026-11-28", "time": "10:00", "title": "고객사 미팅", "client": "대한유통"},
                          {"date": "2026-12-05", "title": "다른 날"}],
             "todo": [{"title": "견적서 검토", "done": False, "kind": "assigned", "from": "한대표"}]}
    r = client.post("/bot/message", json={"text": "내일 일정 뭐있나 조회", "history": [], "local": local}, headers=auth("u_me"))
    j = r.json()
    assert r.status_code == 200 and j["mode"] == "claude" and "조회 결과 1건" in j["reply"]
    res = ctx.ai.results[0]
    assert res["topic"] == "schedule" and [x["title"] for x in res["items"]] == ["고객사 미팅"] and res["items"][0]["place"] == "대한유통"
    second = ctx.ai.calls[1]["messages"]
    assert second[-2]["role"] == "assistant" and second[-2]["content"][-1] == {"type": "tool_use", "id": "tu1", "name": "lookup_my_info",
                                                                             "input": {"topic": "schedule", "from": "2026-11-28", "to": "2026-11-28"}}
    assert second[-1]["content"][0]["tool_use_id"] == "tu1"


def test_my_info_lookup_server_data_and_missing_local_v476(client, auth, ctx):
    from app.services import my_info
    me = ctx.repo.get("users", "u_me")
    today = ctx.clock.today()
    # v4.82: 'my AI 서버 조회 허용'을 안 켰으면 화면에 불러온 자료(local)만
    off = my_info.lookup(ctx, me, {"topic": "leave", "from": "2026-01-01", "to": "2026-12-31"}, {}, today)
    assert off["items"] == [] and "허용" in off["note"]
    off = my_info.lookup(ctx, me, {"topic": "leave", "from": "2026-01-01", "to": "2026-12-31"},
                         {"leave": [{"date": "2026-11-03", "type": "연차", "hours": 8, "status": "승인"}], "leave_bal": {"annual_left_days": 16}}, today)
    assert off["items"][0]["date"] == "2026-11-03" and off["balance"]["annual_left_days"] == 16
    me = ctx.repo.update("users", "u_me", {"ai_share": "2026-11-27T09:00:00+09:00"})
    leave = my_info.lookup(ctx, me, {"topic": "leave", "from": "2026-01-01", "to": "2026-12-31"}, {}, today)
    assert leave["annual_left_days"] == 16 and "leaves" in leave
    week = my_info.lookup(ctx, me, {"topic": "week", "from": today, "to": today}, {}, today)
    assert week["weeks"] and "worked" in week["weeks"][0]
    pun = my_info.lookup(ctx, me, {"topic": "punches", "from": "2026-11-01", "to": today}, {}, today)
    assert all("lat" not in str(x) and "lng" not in str(x) for x in pun["records"])                     # 좌표는 돌려주지 않음
    td = my_info.lookup(ctx, me, {"topic": "todo"}, {}, today)
    assert "items" in td and "open" in td                                                                 # 서버 투두
    exp = my_info.lookup(ctx, me, {"topic": "expense", "from": today, "to": today}, {}, today)
    assert exp["items"] == [] and "서버" in exp["note"]
    assert "error" in my_info.lookup(ctx, me, {"topic": "salary"}, {}, today)
    assert "error" in my_info.lookup(ctx, me, {"topic": "week", "from": "어느날"}, {}, today)
    far = my_info.lookup(ctx, me, {"topic": "punches", "from": "2026-01-01", "to": "2027-12-31"}, {}, today)
    assert far["to"].startswith("2027-01-02")                                                            # 최대 1년(366일)으로 자름


def test_lookup_rounds_are_capped_v476(client, auth, ctx):
    class Loop(LookupAI):
        def stream(self, system, messages, tools=None, max_tokens=600, tool_choice=None):
            self.calls.append({"tools": [t["name"] for t in tools or []]})
            if any(t["name"] == "lookup_my_info" for t in tools or []):
                yield {"type": "tool", "id": f"t{len(self.calls)}", "name": "lookup_my_info", "input": {"topic": "todo"}}
            else:
                yield {"type": "text", "text": "끝"}
            yield {"type": "usage", "in": 1, "out": 1}
    ctx.ai = Loop({})
    j = say(client, auth("u_me"), "투두 뭐 남았어")
    assert j["reply"].strip() == "끝" and len(ctx.ai.calls) == 4 and ctx.ai.calls[-1]["tools"] == ["propose_command"]   # 3번 조회 뒤엔 조회 도구를 빼고 답하게 함
