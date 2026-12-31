"""v5.3 개선 회귀(기준일 2026-12-27 일요일, 주는 월요일 시작).
실사용 테스트(67ba657 이후)에서 나온 문장들: 조회 실패·권한 핑계, 앞 답 섞임, 카드 없는 '아래 양식'·'제안드릴게요',
복합 요청, 확인 카드(투두 완료·일정 삭제·휴가 취소·경비 확정·업무 기록·일일 업무보고·반복 일정), 일정 답의 근무시간 줄.
저장은 확인 카드의 [실행]/[입력] 뒤에만 한다(여기서는 누르지 않는다).
"""
import pytest
from test_chat_guard import PlanAI, _clean

from app.domain import relweek as RW
from app.services import chat_actions as CA, chat_guard as CG, entry_service as E

TODAY = "2026-12-27"


@pytest.fixture
def sun(ctx):
    ctx.clock.set("2026-12-27T10:00:00")
    return ctx


def _run(client, ctx, h, text, *steps, history=None):
    ctx.ai = PlanAI(*steps)
    r = client.post("/bot/message", json={"text": text, "history": history or []}, headers=h)
    assert r.status_code == 200, r.text
    return r.json(), ctx.ai


def test_dates_for_sunday_base():
    assert RW.week_range(TODAY, 0) == ("2026-12-21", "2026-12-27")
    assert RW.week_range(TODAY, 1) == ("2026-12-28", "2027-01-03")
    assert RW.week_range(TODAY, -1) == ("2026-12-14", "2026-12-20")
    for t, d in (("다음 주 월요일", "2026-12-28"), ("담주 화요일", "2026-12-29"), ("다음 주 수요일", "2026-12-30"), ("다음 주 목요일", "2026-12-31"),
                 ):
        assert RW.rel_day(t, TODAY) == d, t
    assert CG.lookup_intent("모레 일정 뭐 있어", TODAY)["input"]["from"].startswith("2026-12-29")


# ---------- 1. 재고: 실패 문구 대신 서버 조회 ----------
def test_stock_fail_text_is_replaced_by_server_lookup(client, auth, sun):
    j, ai = _run(client, sun, auth("u_me"), "재고 뭐 있어", "재고를 조회하지 못했습니다. 잠시 후 다시 시도해 주세요.")
    _clean(j["reply"])
    assert "못했" not in j["reply"] and "재고" in j["reply"]


def test_stock_question_without_tool_runs_lookup(client, auth, sun):
    j, ai = _run(client, sun, auth("u_me"), "A4 용지 재고 몇 개야", "A4 용지는 충분합니다.")
    _clean(j["reply"])
    assert "없습니다" in j["reply"] and "충분합니다" not in j["reply"]          # 조회 없이 지어낸 답은 쓰지 않는다


# ---------- 2. 권한 핑계 → 일정 조회 ----------
def test_permission_excuse_becomes_schedule_lookup(client, auth, sun):
    j, ai = _run(client, sun, auth("u_me"), "모레 일정 뭐 있어", "일정 조회 권한이 필요합니다. 캘린더근태 탭에서 확인해 주세요.")
    _clean(j["reply"])
    assert "권한이 필요" not in j["reply"] and "탭에서 확인해 주세요" not in j["reply"]          # 모델 핑계는 서버 답으로 바뀐다
    assert "12/29" in j["reply"] or "12월 29일" in j["reply"] or "모레" in j["reply"]
    assert "일정이 없습니다" not in j["reply"] and "확인할 수 없습니다" in j["reply"]              # v5.7e 화면 자료가 없으면 '없다'가 아니라 확인 불가


# ---------- 3. 앞 답 섞임 ----------
def test_prior_apology_and_echo_dropped(client, auth, sun):
    hist = [{"role": "user", "text": "참여 PJT"}, {"role": "assistant", "text": "참여 중인 프로젝트는 PJT-2026-022 입니다."}]
    j, _ = _run(client, sun, auth("u_me"), "연차 며칠 남았어",
                "죄송합니다, 앞에서 날짜를 잘못 잡았습니다. 참여 중인 프로젝트는 PJT-2026-022 입니다. 연차 잔여는 10일입니다.", history=hist)
    assert j["reply"] == "연차 잔여는 10일입니다."
    assert CG.drop_echo("죄송합니다. 오늘 일정은 없습니다.", []) == "오늘 일정은 없습니다."


# ---------- 4. 일요일 일정 '아래 양식' 인데 카드 없음 ----------
def test_card_claim_without_tool_builds_entry_on_sunday(client, auth, sun):
    j, _ = _run(client, sun, auth("u_me"), "오늘 오후 4시에 점검 일정 잡아줘", "아래 양식을 확인하고 [입력]을 눌러 주세요.")
    e = j["proposal"]["entry"]
    assert (e["start"], e["startTime"]) == ("2026-12-27", "16:00") and "점검" in e["title"]
    assert "휴일" not in j["reply"]                                    # 일정에는 휴일 규칙을 쓰지 않는다
    assert CG.entry_from_text("오늘 오후 4시에 점검 일정 잡아줘", TODAY) == {"type": "schedule", "date": "2026-12-27", "start_time": "16:00", "title": "점검"}


# ---------- 5. 연장 '제안드릴게요' 인데 카드 없음 / 이번 문장 날짜 ----------
def test_prop_claim_without_tool_builds_ot_from_this_turn(client, auth, sun):
    hist = [{"role": "user", "text": "다음 주 수요일 2시간 연장"}, {"role": "assistant", "text": "12/30 연장 신청을 제안드릴게요."}]
    j, _ = _run(client, sun, auth("u_me"), "다음 주 목요일 1시간 연장 배포 작업", "12월 30일 연장 1시간 신청을 제안드릴게요.", history=hist)
    p = j["proposal"]
    assert p["command"] == "/연장" and p["args"].startswith("2026-12-31") and "사유 배포 작업" in p["args"]
    assert CG.proposal_from_text("다음 주 목요일 1시간 연장 배포 작업", TODAY)["args"] == "2026-12-31 1 사유 배포 작업"


# ---------- 6. 출퇴근 안내는 [예] ----------
def test_punch_text_says_yes_button():
    assert CG.punch_text("아래 [실행]을 누르면 출근이 기록됩니다.") == "아래 [예]를 누르면 출근이 기록됩니다."


# ---------- 7. 복합 요청 ----------
def test_compound_todo_done_and_schedule(client, auth, sun):
    h = auth("u_me")
    client.post("/todos", headers=h, json={"title": "회의록 정리"})
    j, ai = _run(client, sun, h, "투두 하나 완료 처리하고 오늘 일정 알려줘",
                 {"name": "lookup_my_info", "input": {"topic": "schedule", "from": TODAY, "to": TODAY}}, "오늘 일정은 없습니다.")
    assert [a["kind"] for a in j["actions"]] == ["todo_done"]
    assert "일정" in j["reply"] and "지원하지 않" not in j["reply"]
    assert not [t for t in client.get("/todos", headers=h).json() if t.get("done")]       # 확인 전에는 완료되지 않음


# ---------- 8. 확인 카드 ----------
def test_actions_resolve_without_saving(client, auth, sun):
    h = auth("u_me")
    me = sun.repo.get("users", "u_me")
    client.post("/todos", headers=h, json={"title": "택배 발송"})
    client.post("/todos", headers=h, json={"title": "회의록 정리"})
    a = CA.resolve(sun, me, {"kind": "todo_done", "query": "택배"}, TODAY)["action"]
    assert [i["label"] for i in a["items"]] == ["택배 발송"] and a["pick"] == 0
    a = CA.resolve(sun, me, {"kind": "todo_done"}, TODAY)["action"]
    assert len(a["items"]) >= 2 and a["pick"] is None

    ev = {"date": "2026-12-29", "time": "14:00", "end": "15:00", "title": "주간 점검", "scope": "내부", "kind": "사내미팅"}
    assert client.post("/calendar/events", headers=h, json={"events": [ev]}).status_code == 200
    a = CA.resolve(sun, me, {}, TODAY, "모레 주간 점검 일정 지워 줘")["action"]
    assert a["kind"] == "event_delete" and "주간 점검" in a["items"][0]["label"]
    assert client.get("/calendar/events?start=2026-12-29&end=2026-12-29", headers=h).json()           # 아직 남아 있음

    assert client.post("/leaves", headers=h, json={"date": "2026-12-28", "type": "연차", "hours": 8}).status_code == 200
    a = CA.resolve(sun, me, {}, TODAY, "다음 주 월요일 연차 취소")["action"]
    assert a["kind"] == "leave_cancel" and len(a["items"]) == 1

    assert "모아 둔 경비가 없습니다" in CA.resolve(sun, me, {}, TODAY, "이번 달 경비 상신해 줘")["none"]
    client.post("/expenses", headers=h, json={"date": "2026-12-16", "label": "택시", "amt": 12800, "on": True})
    client.post("/expenses", headers=h, json={"date": "2026-12-17", "label": "식대", "amt": 9000, "on": False})
    a = CA.resolve(sun, me, {}, TODAY, "이번 달 경비 상신해 줘")["action"]
    assert a["kind"] == "expense_close" and a["month"] == "2026-12" and a["total"] == 12800 and len(a["items"]) == 1
    assert "12,800원" in a["note"] and "체크 안 된 1건" in a["note"]
    assert not client.get("/expenses", headers=h).json()["months"]                                  # 확인 전 확정 없음
    a = CA.resolve(sun, me, {"kind": "worklog", "text": "배포 점검"}, TODAY)["action"]
    assert a["wk"] == "log" and a["date"] == TODAY and "배포 점검" in a["text"]
    a = CA.resolve(sun, me, {}, TODAY, "오늘 일일 업무보고 써 줘")["action"]
    assert a["kind"] == "daily_report" and a["text"].startswith("2026-12-27(일) 일일 업무보고")
    assert "앞날" in CA.resolve(sun, me, {"kind": "worklog", "date": "2026-12-28"}, TODAY)["error"]
    assert not client.get("/worklogs", headers=h).json()                                            # 카드만, 저장 없음


def test_action_preview_and_worklog_api(client, auth, sun):
    h = auth("u_me")
    r = client.post("/me/actions/preview", headers=h, json={"kind": "daily_report", "said": "/일보"})
    assert r.status_code == 200 and r.json()["action"]["wk"] == "daily"
    assert client.post("/worklogs", headers=h, json={"date": TODAY, "kind": "log", "text": "배포 점검"}).status_code == 200
    rows = client.get("/worklogs", headers=h).json()
    assert len(rows) == 1 and rows[0]["text"] == "배포 점검"
    assert client.post("/worklogs", headers=h, json={"date": "2026-12-28", "kind": "log", "text": "x"}).status_code == 400
    assert client.post("/worklogs", headers=h, json={"date": TODAY, "kind": "log", "text": ""}).status_code == 400
    assert client.get("/worklogs").status_code == 401


def test_recurring_weekly_schedule_card(sun):
    me = sun.repo.get("users", "u_me")
    base = {"type": "schedule", "title": "주간 회의", "start_time": "10:00", "scope": "내부", "event_kind": "사내미팅", "repeat": "weekly", "repeat_weekdays": "월"}
    assert "repeat_until" in E.propose(sun, me, base, TODAY)["missing"]
    e = E.propose(sun, me, {**base, "repeat_until": "2027-01-25"}, TODAY)["entry"]
    assert e["dates"] == ["2026-12-28", "2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25"] and e["start"] == "2026-12-28"


def test_prompt_lists_confirm_cards():
    from app.agent import prompts
    s = prompts.build(TODAY, 0, "10:00", "주40", "기록 없음", 10, 4, "")
    assert "확인 카드로 처리하는 일" in s and "아직 처리하지 않는 일" not in s and "propose_action" in s


# ---------- 9. 일정 답: 근무시간 줄 없음 + 대기 신청 한 줄 ----------
def test_schedule_answer_has_no_work_line(client, auth, sun):
    j, _ = _run(client, sun, auth("u_me"), "모레 일정 알려줘",
                {"name": "lookup_my_info", "input": {"topic": "schedule", "from": "2026-12-29", "to": "2026-12-29"}},
                "모레(12/29) 일정은 없습니다. 실근무 8h, 소정 8h 입니다.")
    assert "실근무" not in j["reply"] and "없습니다" in j["reply"]
    assert CG.strip_work("오늘 일정 1건입니다. 근무시간 8h 입니다.") == "오늘 일정 1건입니다."
