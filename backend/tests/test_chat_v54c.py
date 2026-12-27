"""v5.4 수정(2026-12-28 월요일 기준, 주는 월요일 시작): 답 글을 이번 턴의 실제 카드·서버 결과에 맞춘다.
- 카드가 없으면 '확인 카드를 띄웠어요'·'[실행]/[확인]을 누르'·'네라고 답해'·되묻기를 남기지 않고 서버 결과만.
- 카드가 있으면 안내는 서버 문장 한 번, 버튼 이름은 카드와 같게([저장]·[빼기]·[경비 내역으로 확정]).
- '할 일 끝났어?'는 조회, '삭제된 투두'는 남은 투두가 아님, 업무 기록 조회 기간은 날짜가 없으면 최근 7일,
  복합 문장은 절마다 판정, 물음표 뒤 이어진 말도 나눔, AI 없이도 '서버 조회 허용' 설정을 따름.
저장은 하지 않는다(카드·답만 본다).
"""
import pytest
from test_chat_guard import PlanAI

from app.services import chat_actions as CA

TODAY = "2026-12-28"
CARD_WORDS = ("카드를 띄웠", "띄울까요", "띄워 드릴", "[실행]", "[확인]", "'네'라고", "알려 주시면", "조회가 필요")


@pytest.fixture
def mon(ctx):
    ctx.clock.set("2026-12-28T10:00:00")
    return ctx


def _say(client, h, text, history=None):
    r = client.post("/bot/message", json={"text": text, "history": history or []}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def _no_card_talk(reply):
    return not any(w in reply for w in CARD_WORDS)


# ---------- 1. 대상이 없으면 카드 안내 없이 서버 결과만 ----------
def test_no_target_no_card_talk(client, auth, mon):
    h = auth("u_me")
    mon.ai = PlanAI({"name": "propose_action", "input": {"kind": "stock_in", "query": "A4 용지", "qty": 10}},
                    "A4 용지 10개 입고 확인 카드를 띄웠어요. [실행]을 누르거나 '네'라고 답해 주세요.")
    j = _say(client, h, "A4 용지 10개 입고해 줘")
    assert not j["actions"] and "'A4 용지' 품목이 없습니다" in j["reply"] and _no_card_talk(j["reply"]), j["reply"]
    mon.ai = PlanAI("12/16 택시 경비 한 건을 빼는 확인 카드를 띄울까요? 금액이 여러 건이면 카드에서 골라 주세요. 바로 띄우려면 [확인]을 누르시면 됩니다.")
    j = _say(client, h, "12/16 택시 경비 빼 줘")
    assert not j["actions"] and j["reply"].startswith("12/16(수) 택시 경비가 없습니다") and _no_card_talk(j["reply"]), j["reply"]
    mon.ai = PlanAI("이번 달(12월) 체크된 경비를 결재하는 확인 카드를 띄울까요? 진행하시려면 [실행]을 누르거나 '네'라고 답해 주세요.")
    j = _say(client, h, "이번 달 경비 결재 올려 줘")
    assert not j["actions"] and j["reply"].startswith("12월에 모아 둔 경비가 없습니다") and _no_card_talk(j["reply"]), j["reply"]
    assert not client.get("/expenses", headers=h).json()["months"]


def test_target_card_has_one_guide_with_card_button(client, auth, mon):
    h = auth("u_me")
    x = client.post("/expenses", headers=h, json={"date": "2026-12-16", "label": "택시", "amt": 12800, "on": True}).json()
    mon.ai = PlanAI({"name": "propose_action", "input": {"kind": "expense_delete"}}, "경비 빼기 확인 카드를 띄웠어요. [실행]을 눌러 주세요.")
    j = _say(client, h, "12/16 택시 경비 빼 줘")
    assert [a["kind"] for a in j["actions"]] == ["expense_delete"] and j["reply"].count("확인 카드를 띄웠어요") == 1
    assert "[빼기]를 누르" in j["reply"] and "[실행]" not in j["reply"]
    mon.ai = PlanAI("이번 달 경비 결재 확인 카드를 띄웠어요. [실행]을 누르거나 '네'라고 답해 주세요.")
    j = _say(client, h, "이번 달 경비 결재 올려 줘")
    assert [a["kind"] for a in j["actions"]] == ["expense_close"] and j["reply"].count("확인 카드") == 1 and "[경비 내역으로 확정]을 누르" in j["reply"]
    assert [e["id"] for e in client.get("/expenses", headers=h).json()["items"]] == [x["id"]]          # 빼지 않음
    assert not client.get("/expenses", headers=h).json()["months"]                                       # 확정 안 함
    assert CA.tool_result(CA.resolve(mon, mon.repo.get("users", "u_me"), {"kind": "daily_report"}, TODAY, "일일 업무보고 만들어 줘"))["note"].count("[저장]") >= 1


# ---------- 2. 안내 중복·버튼 이름·앞 대화 주제 ----------
def test_worklog_daily_guide_once_and_no_old_topic(client, auth, mon):
    h = auth("u_me")
    hist = [{"role": "user", "text": "지난주 근무 현황 알려줘"}, {"role": "assistant", "text": "지난주(12/21~12/27) 실근무 30시간입니다."}]
    mon.ai = PlanAI("지난주 근무 현황은 앞서 안내드린 내용과 같고, 오늘 업무 기록은 어떤 내용인지 알려 주시면 확인 카드로 준비해 드릴게요. 말씀해 주신 내용을 그대로 기록에 남겨 드립니다.")
    j = _say(client, h, "오늘 한 업무 기록해 줘", hist)
    assert [a["kind"] for a in j["actions"]] == ["worklog"] and "지난주" not in j["reply"]
    assert j["reply"] == "업무 기록 확인 카드를 띄웠어요. 확인하고 [저장]을 누르거나 '네'라고 답해 주세요.", j["reply"]
    mon.ai = PlanAI({"name": "propose_action", "input": {"kind": "daily_report"}},
                    "일일 업무보고 확인 카드를 띄웠어요. 내용을 확인하고 [실행]을 누르거나 '네'라고 답해 주세요.")
    j = _say(client, h, "일일 업무보고 만들어 줘")
    assert [a["kind"] for a in j["actions"]] == ["daily_report"] and j["reply"].count("확인 카드를 띄웠어요") == 1
    assert "[저장]" in j["reply"] and "[실행]" not in j["reply"]
    assert not client.get("/worklogs", headers=h).json()
    mon.ai = PlanAI("PJT 메뉴에서 새 프로젝트를 등록해 주세요.")
    j = _say(client, h, "PJT 하나 등록해 줘")
    assert j["reply"].count("등록") >= 1 and "PJT 메뉴에서" not in j["reply"] and j["reply"].count("채팅에서는 등록하지 않습니다") == 1
    mon.ai = PlanAI("경비 금액은 /경비 목록에서 고쳐 주세요.")
    j = _say(client, h, "12/16 택시 경비를 15000원으로 고쳐 줘")
    assert j["reply"].count("채팅에서 고칠 수 없습니다") == 1 and "/경비 목록에서 고쳐" not in j["reply"] and not j["actions"]
    assert not client.get("/expenses", headers=h).json()["items"]


# ---------- 3. 삭제 요청은 다시 묻지 않는다 ----------
def test_delete_yesterday_registered_event_no_reask(client, auth, mon):
    h = auth("u_me")
    mon.ai = PlanAI("어제(12/27) 등록한 일정이 있는지 확인하려면 조회가 필요합니다. 제목이나 내용을 알려 주시면 삭제 확인 카드를 띄워 드릴게요.")
    j = _say(client, h, "어제 등록한 일정 지워 줘")
    assert not j["actions"] and j["reply"].startswith("지울 내 일정이 없습니다") and _no_card_talk(j["reply"]), j["reply"]
    mon.clock.set("2026-12-27T15:00:00")
    client.post("/calendar/events", headers=h, json={"events": [{"date": "2026-12-30", "time": "15:00", "end": "16:00", "title": "점검", "scope": "내부", "kind": "사내미팅"}]})
    mon.clock.set("2026-12-28T10:00:00")
    mon.ai = PlanAI("제목을 알려 주시면 삭제 확인 카드를 띄워 드릴게요.")
    j = _say(client, h, "어제 등록한 일정 지워 줘")
    assert [a["kind"] for a in j["actions"]] == ["event_delete"] and "점검" in j["actions"][0]["items"][0]["label"]
    assert "알려 주시면" not in j["reply"] and j["reply"].count("확인 카드를 띄웠어요") == 1
    assert client.get("/calendar/events?start=2026-12-30&end=2026-12-30", headers=h).json()                # 지우지 않음


# ---------- 4·5. 끝을 묻는 말 · 삭제된 투두 ----------
def test_todo_end_question_and_deleted_todo(client, auth, mon):
    h = auth("u_me")
    me = mon.repo.get("users", "u_me")
    for s in ("할 일 끝났어?", "할 일 다 했나요?", "삭제된 투두 있어?", "지운 할 일 있어?"):
        assert CA.is_query(s) and CA.detect(s) == "todo_view", s
    assert CA.detect("투두 하나 완료 처리해 줘") == "todo_done" and CA.detect("회의록 투두 끝냈어") == "todo_done"
    mon.ai = PlanAI("'할 일 끝났어?'는 완료된 투두를 묻는 조회라서 어느 기간의 할 일을 보고 싶으신지 알려 주시면 조회해 드리겠습니다.")
    j = _say(client, h, "할 일 끝났어?")
    assert not j["actions"] and "완료한 투두" in j["reply"] and "완료할 남은 투두" not in j["reply"] and "기간" not in j["reply"], j["reply"]
    r = CA.resolve(mon, me, {}, TODAY, "삭제된 투두 있어?")["none"]
    assert "삭제된 투두 이력은 채팅에서 볼 수 없습니다" in r and "남은 투두가 없습니다" not in r
    assert "볼 수 없습니다" in _say(client, h, "삭제된 투두 있어?")["reply"]


# ---------- 8. 업무 기록 조회 기간 ----------
def test_worklog_view_period(client, auth, mon):
    me = mon.repo.get("users", "u_me")
    for s in ("업무 기록 있어?", "업무 기록 보여줘"):
        r = CA.resolve(mon, me, {"kind": "worklog_view", "date": "2026-12-28"}, TODAY, s)["none"]
        assert "12/22(화)~12/28(월)" in r, (s, r)
    assert "12/28(월)에 저장된" in CA.resolve(mon, me, {"kind": "worklog_view"}, TODAY, "오늘 업무 기록 있어?")["none"]
    assert "12/21(월)~12/27(일)" in CA.resolve(mon, me, {}, TODAY, "지난주 업무 보고 알려줘")["none"]
    assert "12/27(일)에 저장된" in CA.resolve(mon, me, {}, TODAY, "어제 업무 기록 있어?")["none"]


# ---------- 9. 복합 문장 · 서버 조회 허용 · 물음표 ----------
def test_compound_clause_keeps_action_card(client, auth, mon):
    h = auth("u_me")
    client.post("/todos", headers=h, json={"title": "택배 발송"})
    mon.ai = PlanAI({"name": "propose_action", "input": {"kind": "todo_done"}}, "확인 카드를 띄웠어요. 오늘(12/28) 일정은 없습니다.")
    j = _say(client, h, "투두 하나 완료 처리하고 오늘 일정 알려줘")
    assert [a["kind"] for a in j["actions"]] == ["todo_done"] and j["reply"].count("확인 카드를 띄웠어요") == 1 and "일정" in j["reply"], j["reply"]
    assert not [t for t in client.get("/todos", headers=h).json() if t.get("done")]


def test_fallback_follows_ai_share_setting(client, auth, mon):
    h = auth("u_me")
    assert mon.ai is None
    mon.repo.add("punches", {"uid": "u_me", "t": "2026-12-25T18:27:00+09:00", "kind": "out", "samples": [], "pos": None, "site": None, "site_name": "",
                             "dist": None, "time_only": True, "status": "정상", "by": None, "reviewed": False}, prefix="p_")
    mon.repo.update("users", "u_me", {"ai_share": False})
    assert "18:27" not in _say(client, h, "지난주 금요일 퇴근 기록 보여줘")["reply"]                     # 꺼져 있으면 화면 자료만
    mon.repo.update("users", "u_me", {"ai_share": True})
    r = _say(client, h, "지난주 금요일 퇴근 기록 보여줘")["reply"]
    assert "18:27" in r and "12/25" in r


def test_question_mark_splits_clauses(client, auth, mon):
    h = auth("u_me")
    assert [k for k, _ in CA.detect_all("업무 기록 있어? 내일 일정 지워 줘")] == ["worklog_view", "event_delete"]
    client.post("/calendar/events", headers=h, json={"events": [{"date": "2026-12-29", "time": "15:00", "end": "16:00", "title": "테스트", "scope": "내부", "kind": "사내미팅"}]})
    j = _say(client, h, "업무 기록 있어? 내일 일정 지워 줘")
    assert [a["kind"] for a in j["actions"]] == ["event_delete"] and "업무 기록이 없습니다" in j["reply"]
    assert client.get("/calendar/events?start=2026-12-29&end=2026-12-29", headers=h).json()
