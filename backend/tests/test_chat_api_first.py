"""v5.0 API 우선 회귀: my AI 점검 문장 10개(2026-12-25)가 되묻기·'다시 말해 달라'로 끝나지 않게.
실제 모델 판단은 여기서 볼 수 없으므로 (1) 모델이 그 도구를 불렀을 때 서버가 조회 결과·카드를 돌려주는지,
(2) 프롬프트가 거절·되묻기 대신 도구 호출을 지시하는지를 본다. 화면 쪽(자연어가 AI 로 가는지, "입력해"·"취소")은 e2e_entry.mjs.
"""
import json

from test_bot import FakeAI, say

from app.agent import prompts
from app.agent.tools import SYSTEM_TOOLS

TODAY = "2026-11-27"   # 금요일(DEV_CLOCK)


class ScriptAI(FakeAI):
    """시스템 답 호출마다 steps 를 하나씩 쓴다: dict 면 그 도구를 부르고, 문자열이면 그 글로 답한다. 도구 결과는 results 에 모은다."""

    def __init__(self, *steps):
        super().__init__(text="")
        self.steps, self.results = list(steps), []

    def stream(self, system, messages, tools=None, max_tokens=600, tool_choice=None):
        if "기타 도우미" in system or "범용 도우미" in system:
            yield from super().stream(system, messages, tools, max_tokens, tool_choice)
            return
        self.calls.append({"system": system, "messages": messages, "tools": tools, "kind": "system"})
        last = messages[-1]["content"] if messages else ""
        if isinstance(last, list):
            self.results += [json.loads(b["content"]) for b in last if b.get("type") == "tool_result"]
        step = self.steps.pop(0) if self.steps else "끝"
        if isinstance(step, dict):
            yield {"type": "tool", "id": f"t{len(self.calls)}", "name": step["name"], "input": step.get("input") or {}}
        else:
            yield {"type": "text", "text": step}
        yield {"type": "usage", "in": 10, "out": 5}


def _run(client, ctx, h, text, *steps):
    ctx.ai = ScriptAI(*steps)
    return say(client, h, text), ctx.ai


SYS = prompts.build(TODAY, 5, "09:00", "주40", "출근 전", 10, 4, "11/30(월)")


# ---------- 프롬프트·도구: 거절 문구 대신 조회 지시 ----------
def test_prompt_no_longer_redirects_stock_and_pjt_to_fixed_phrases():
    assert "'재고 현황'이라고 말하면" not in SYS and "'PJT 현황'이라고 말하면" not in SYS        # 7·8번의 원인 문구
    assert "lookup_stock" in SYS and "lookup_pjt" in SYS
    assert "'조회해 드릴까요?'라고 되묻지 말고" in SYS                                           # 2번
    assert "한 문장에 요청이 둘 이상이면 각각 처리" in SYS and "둘 다 하고 둘 다 답합니다" in SYS and "종류마다 propose_action 을 따로" in SYS   # 9번 · v5.3 · v5.4
    assert "'연차'라고 말했으면 종일 연차 1일" in SYS and "모자라도 신청 제안은 그대로" in SYS        # 6번
    assert "구분(내부·외부)과 종류는 사용자가 말하지 않았으면 묻지 말고" in SYS                      # 3번
    assert "'네'라고 답해 주세요" in SYS
    names = {t["name"] for t in SYSTEM_TOOLS}
    assert {"lookup_my_info", "propose_entry", "propose_command", "lookup_stock", "lookup_pjt", "make_dashboard"} <= names
    assert not names & {"save_entry", "stock_move", "create_task"}                                  # 쓰기 도구는 주지 않는다
    assert "재고" in prompts.CLASSIFY and "참여 중인 프로젝트 상태 알려줘" in prompts.CLASSIFY


# ---------- 문장별 ----------
def test_1_today_attendance(client, auth, ctx):
    j, ai = _run(client, ctx, auth("u_me"), "오늘 내 근태 알려줘",
                 {"name": "lookup_my_info", "input": {"topic": "punches", "from": TODAY, "to": TODAY}}, "오늘 출퇴근 기록이 없습니다.")
    assert j["mode"] == "claude" and "기록" in j["reply"] and ai.results[0]["topic"] == "punches"


def test_2_this_week_todo_is_looked_up(client, auth, ctx):
    h = auth("u_me")
    j, ai = _run(client, ctx, h, "이번 주 할 일 보여줘",
                 {"name": "lookup_my_info", "input": {"topic": "todo", "from": "2026-11-23", "to": "2026-11-29"}}, "이번 주 할 일은 2개입니다.")
    assert ai.results[0]["topic"] == "todo" and "조회해 드릴까요" not in j["reply"]


def test_3_schedule_without_scope_gets_card_with_defaults(client, auth, ctx):
    j, ai = _run(client, ctx, auth("u_me"), "내일 오후 3시에 테스트 일정 잡아줘",
                 {"name": "propose_entry", "input": {"type": "schedule", "title": "테스트", "date": "2026-11-28", "start_time": "15:00"}},
                 "아래 양식을 확인하고 [입력]을 누르거나 '입력'이라고 답해 주세요.")
    e = j["proposal"]["entry"]
    assert (e["scope"], e["kind"], e["startTime"], e["endTime"], e["title"]) == ("내부", "일반", "15:00", "16:00", "테스트")
    assert ai.results[0]["ok"] is True and "구분 내부" in ai.results[0]["note"] and "'입력'" in ai.results[0]["note"]
    assert not ctx.repo.find("cal_events", {"title": "테스트"})                                      # 저장은 확인 뒤


def test_3b_stated_scope_is_kept_and_only_real_gaps_are_asked(client, auth, ctx):
    from app.services import entry_service as E
    me = ctx.repo.get("users", "u_me")
    e = E.propose(ctx, me, {"type": "schedule", "title": "점검", "date": "2026-11-30", "start_time": "10:00", "scope": "외부"}, TODAY)["entry"]
    assert (e["scope"], e["kind"]) == ("외부", "일반")
    r = E.propose(ctx, me, {"type": "schedule", "title": "점검", "date": "2026-11-30", "start_time": "10:00", "scope": "외부", "event_kind": "방문점검"}, TODAY)
    assert r["missing"] == ["client"]                                                                 # 정말 빠진 값만
    assert not E.propose(ctx, me, {"type": "schedule", "title": "a", "date": "2026-11-30", "start_time": "10:00", "scope": "내부", "event_kind": "사내미팅"}, TODAY)["filled"]


def test_4_todo_card(client, auth, ctx):
    j, _ = _run(client, ctx, auth("u_me"), "내일 할 일에 워크허브 채팅 테스트 추가해줘",
                {"name": "propose_entry", "input": {"type": "todo", "title": "워크허브 채팅 테스트", "date": "2026-11-28"}}, "아래 양식을 확인해 주세요.")
    assert j["proposal"]["entry"]["title"] == "워크허브 채팅 테스트" and j["proposal"]["entry"]["due"] == "2026-11-28"


def test_5_month_expense_total(client, auth, ctx):
    j, ai = _run(client, ctx, auth("u_me"), "이번 달 내 경비 합계 알려줘",
                 {"name": "lookup_my_info", "input": {"topic": "expense", "from": "2026-11-01", "to": "2026-11-30"}}, "이번 달 경비는 0원입니다.")
    assert "error" not in ai.results[0] and "0원" in j["reply"]


def test_6_annual_leave_goes_straight_to_proposal(client, auth, ctx):
    j, _ = _run(client, ctx, auth("u_me"), "다음 주 월요일 연차 신청해줘",
                {"name": "propose_command", "input": {"command": "/연차", "args": "2026-11-30", "summary": "2026-11-30(월) 연차 1일 신청"}},
                "2026-11-30(월) 연차 1일 신청을 제안드릴게요. [실행]을 누르거나 '네'라고 답해 주세요.")
    assert j["proposal"]["command"] == "/연차" and j["proposal"]["args"] == "2026-11-30"
    assert not [l for l in ctx.repo.find("leaves", {"uid": "u_me"}) if l.get("date") == "2026-11-30"]   # 신청은 확인 뒤


def test_7_stock_status_uses_server_ledger(client, auth, ctx):
    h = auth("u_me")
    assert client.post("/stock/items", headers=h, json={"mode": "new", "barcode": "8801234567890", "name": "A4 용지", "unit": "박스", "safety": 5}).status_code == 200
    assert client.post("/stock/moves", headers=h, json={"kind": "in", "qty": 3, "barcode": "8801234567890", "name": "A4 용지"}).status_code == 200
    j, ai = _run(client, ctx, h, "재고 현황 알려줘", {"name": "lookup_stock", "input": {}}, "재고 1종, A4 용지 3박스(안전재고 미달)입니다.")
    r = ai.results[0]
    assert r["count"] == 1 and r["low"] == 1 and r["items"][0] == {"name": "A4 용지", "qty": 3, "unit": "박스", "low": True}
    assert "재고 현황'이라고" not in j["reply"]
    _, ai = _run(client, ctx, h, "A4 용지 몇 개 남았어", {"name": "lookup_stock", "input": {"q": "A4 용지"}}, "3박스")
    assert ai.results[0]["item"]["qty"] == 3
    _, ai = _run(client, ctx, h, "볼펜 재고", {"name": "lookup_stock", "input": {"q": "볼펜"}}, "없습니다")
    assert ai.results[0]["item"] is None and "등록" in ai.results[0]["note"]


def test_8_pjt_status_respects_project_visibility(client, auth, ctx):
    for uid in ("u_me", "u_tl"):
        h = auth(uid)
        mine = [p["code"] for p in client.get("/projects", headers=h).json()]
        j, ai = _run(client, ctx, h, "참여 중인 프로젝트 상태 알려줘", {"name": "lookup_pjt", "input": {}}, "진행 중 PJT 현황입니다.")
        r = ai.results[0]
        assert [p["code"] for p in r["projects"]] == mine[:12] and r["count"] == len(mine)              # 화면 /projects 와 같은 범위
    me = ctx.repo.get("users", "u_me")
    from app.services import chat_lookup as CL
    one = CL.pjt(ctx, me, {"q": "현장점검"}, TODAY)
    assert one["count"] == 1 and one["projects"][0]["my_role"] == "PL" and "budget_used_pct" in one["projects"][0]
    assert CL.pjt(ctx, me, {"q": "없는프로젝트"}, TODAY)["note"]


def test_9_two_requests_still_answers_supported_part(client, auth, ctx):
    j, ai = _run(client, ctx, auth("u_me"), "어제 뭐 했는지 정리해서 오늘 할 일까지 같이 알려줘",
                 {"name": "lookup_my_info", "input": {"topic": "todo"}},
                 "업무 기록은 아직 지원하지 않습니다. 오늘 할 일은 다음과 같습니다.")
    assert ai.results[0]["topic"] == "todo" and "오늘 할 일" in j["reply"]


def test_dashboard_request_is_decided_by_ai(client, auth, ctx):
    j, ai = _run(client, ctx, auth("u_me"), "내 이번 달 근태랑 투두 현황 대시보드로 보여줘",
                 {"name": "make_dashboard", "input": {"topics": ["attendance", "todo"], "period": "month"}}, "대시보드를 열었어요.")
    assert j["dashboard"]["topics"][:2] == ["attendance", "todo"] and ai.results[0]["ok"] is True


def test_lookup_rounds_are_capped(client, auth, ctx):
    j, ai = _run(client, ctx, auth("u_me"), "재고", *[{"name": "lookup_stock", "input": {}}] * 10)
    assert len(ai.calls) == 4 and j["mode"] == "claude"                                              # LOOKUP_ROUNDS(3) + 마지막 답
