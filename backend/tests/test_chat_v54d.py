"""v5.4 수정 2(2026-12-28 월요일 기준): 조회는 결과로 끝낸다 · 조회 절과 실행 절을 둘 다 답한다 · '삭제된 거 말고'는 남은 투두.
저장은 하지 않는다(카드·답만 본다).
"""
import pytest
from test_chat_guard import PlanAI

from app.services import chat_actions as CA

TODAY = "2026-12-28"
WAIT = ("조회 중", "기다려")


@pytest.fixture
def mon(ctx):
    ctx.clock.set("2026-12-28T10:00:00")
    ctx.repo.update("users", "u_me", {"ai_share": True})
    return ctx


def _say(client, h, text, history=None):
    r = client.post("/bot/message", json={"text": text, "history": history or []}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def _punch(ctx, iso, kind):
    ctx.repo.add("punches", {"uid": "u_me", "t": iso, "kind": kind, "samples": [], "pos": None, "site": None, "site_name": "",
                             "dist": None, "time_only": True, "status": "정상", "by": None, "reviewed": False}, prefix="p_")


# ---------- 1. '조회 중·기다려 주세요'로 끝내지 않는다 ----------
def test_wait_answer_replaced_by_lookup(client, auth, mon):
    h = auth("u_me")
    mon.ai = PlanAI("지난주 금요일은 12/25(금)입니다. 아직 조회 중이니 잠시만 기다려 주세요.")
    j = _say(client, h, "지난주 금요일 퇴근 기록 보여줘")
    assert "12/25(금)" in j["reply"] and "기록이 없습니다" in j["reply"] and not any(w in j["reply"] for w in WAIT) and not j["actions"], j["reply"]
    mon.ai = PlanAI({"name": "lookup_my_info", "input": {"topic": "punches", "from": "2026-12-25", "to": "2026-12-25"}}, "아직 조회 중입니다.")
    j = _say(client, h, "지난주 금요일 퇴근 기록 보여줘")
    assert "12/25(금)" in j["reply"] and "기록이 없습니다" in j["reply"] and not any(w in j["reply"] for w in WAIT), j["reply"]
    _punch(mon, "2026-12-27T18:10:00+09:00", "out")
    for s, want in (("지난주 금요일 출근 기록 보여줘", "12/25"), ("어제 퇴근 기록 보여줘", "18:10"), ("지난주 근무 현황 알려줘", "12/21")):
        mon.ai = PlanAI(f"{s.split()[0]} 기록은 아직 조회 중이니 잠시만 기다려 주세요.")
        j = _say(client, h, s)
        assert want in j["reply"] and not any(w in j["reply"] for w in WAIT), (s, j["reply"])
    mon.ai = PlanAI("12/25(금)에는 출퇴근 기록이 없습니다.")                  # 모델이 이미 결과를 말했으면 그대로
    assert _say(client, h, "지난주 금요일 퇴근 기록 보여줘")["reply"] == "12/25(금)에는 출퇴근 기록이 없습니다."


def test_wait_answer_fallback_unchanged(client, auth, mon):
    assert mon.ai is None
    r = _say(client, auth("u_me"), "지난주 금요일 퇴근 기록 보여줘")["reply"]
    assert "12/25(금)" in r and "기록이 없습니다" in r


# ---------- 2. 조회 절과 실행 절 둘 다 ----------
@pytest.mark.parametrize("step", ["text", "lookup", "action"])
def test_query_and_action_clauses_both_answered(client, auth, mon, step):
    h = auth("u_me")
    s = "업무 기록 있어? 내일 일정 지워 줘"
    first = {"text": "내일 일정을 지울게요.", "lookup": {"name": "lookup_my_info", "input": {"topic": "schedule", "from": "2026-12-29", "to": "2026-12-29"}},
             "action": {"name": "propose_action", "input": {"kind": "event_delete"}}}[step]
    mon.ai = PlanAI(first, "지울 일정을 찾았어요.") if step != "text" else PlanAI(first)
    j = _say(client, h, s)
    assert "12/22(화)~12/28(월)에 저장된 업무 기록이 없습니다" in j["reply"] and "지울 내 일정이 없습니다" in j["reply"] and not j["actions"], j["reply"]
    client.post("/calendar/events", headers=h, json={"events": [{"date": "2026-12-29", "time": "15:00", "end": "16:00", "title": "테스트", "scope": "내부", "kind": "사내미팅"}]})
    mon.ai = PlanAI(first, "지울 일정을 찾았어요.") if step != "text" else PlanAI(first)
    j = _say(client, h, s)
    assert [a["kind"] for a in j["actions"]] == ["event_delete"] and "업무 기록이 없습니다" in j["reply"], j["reply"]
    assert j["reply"].count("확인 카드를 띄웠어요") == 1 and "[실행]을 누르" in j["reply"]
    assert client.get("/calendar/events?start=2026-12-29&end=2026-12-29", headers=h).json()                  # 지우지 않음


def test_schedule_query_clause_kept_with_delete(client, auth, mon):
    h = auth("u_me")
    client.post("/calendar/events", headers=h, json={"events": [{"date": "2026-12-28", "time": "11:00", "end": "12:00", "title": "주간 회의", "scope": "내부", "kind": "사내미팅"}]})
    mon.ai = PlanAI("내일 일정을 지울게요.")
    j = _say(client, h, "오늘 일정 뭐 있어? 내일 일정 지워 줘")
    assert "주간 회의" in j["reply"] and "지울 내 일정이 없습니다" in j["reply"], j["reply"]
    mon.ai = PlanAI("오늘(12/28)은 11:00 주간 회의가 있습니다. 내일 지울 일정은 없어요.")
    j = _say(client, h, "오늘 일정 뭐 있어? 내일 일정 지워 줘")
    assert "11:00 주간 회의" in j["reply"] and j["reply"].count("지울") == 1, j["reply"]


def test_compound_todo_and_schedule_still_both(client, auth, mon):
    h = auth("u_me")
    client.post("/todos", headers=h, json={"title": "택배 발송"})
    mon.ai = PlanAI({"name": "propose_action", "input": {"kind": "todo_done"}}, "확인 카드를 띄웠어요. 오늘(12/28) 일정은 없습니다.")
    j = _say(client, h, "투두 하나 완료 처리하고 오늘 일정 알려줘")
    assert [a["kind"] for a in j["actions"]] == ["todo_done"] and "오늘(12/28) 일정은 없습니다" in j["reply"] and j["reply"].count("확인 카드를 띄웠어요") == 1
    mon.ai = PlanAI("완료한 투두가 없습니다.")
    j = _say(client, h, "투두 끝났어? 아니 회의록 정리 완료 처리해 줘")
    assert not j["actions"] and not [t for t in client.get("/todos", headers=h).json() if t.get("done")]


# ---------- 3. '삭제된 거 말고'는 남은 투두 ----------
def test_deleted_todo_exclusion_means_remaining(client, auth, mon):
    h = auth("u_me")
    me = mon.repo.get("users", "u_me")
    client.post("/todos", headers=h, json={"title": "택배 발송"})
    for s in ("투두 삭제된 거 말고 남은 거 보여줘", "삭제된 거 빼고 남은 투두 보여줘", "삭제하지 않은 투두 보여줘"):
        r = CA.resolve(mon, me, {}, TODAY, s)["none"]
        assert "남은 투두" in r and "택배 발송" in r and "이력" not in r, (s, r)
    for s in ("삭제된 투두 있어?", "지운 할 일 있어?", "삭제된 할 일 보여줘"):
        assert "삭제된 투두 이력은 채팅에서 볼 수 없습니다" in CA.resolve(mon, me, {}, TODAY, s)["none"], s
    mon.ai = PlanAI("남은 투두를 보여 드릴게요.")
    j = _say(client, h, "투두 삭제된 거 말고 남은 거 보여줘")
    assert "택배 발송" in j["reply"] and "이력" not in j["reply"] and not j["actions"], j["reply"]
