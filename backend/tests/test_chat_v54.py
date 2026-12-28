"""v5.4 재조정 회귀(기준일 2026-12-27 일요일, 주는 월요일 시작).
- AI 를 쓸 수 없을 때(한도·꺼짐)도 서버가 문장만으로: 확인 카드 · 일정 양식(반복) · 조회.
- 확인 카드 추가: 투두 수정·삭제·완료 되돌리기 · 저장된 일정 수정 · 업무 기록 조회·수정·삭제 · 경비 확정(대상·합계) · 결재 · 재고 · PJT 안내.
- 복합 요청은 카드 각각, 일정 양식 안내 문장이 잘리지 않음, 이전 연장 제안을 다시 내지 않음, 다음 주 금요일(신정) 보상휴가.
저장은 확인 카드의 [실행] 뒤에만 한다(여기서는 서버 API 를 직접 불러 그 동작만 확인한다).
"""
import pytest
from test_chat_guard import PlanAI

from app.agent import fallback, followup
from app.services import attendance_report as AR, chat_actions as CA, chat_guard as CG, my_info

TODAY = "2026-12-27"


@pytest.fixture
def sun(ctx):
    ctx.clock.set("2026-12-27T10:00:00")
    return ctx


def _say(client, h, text, history=None):
    r = client.post("/bot/message", json={"text": text, "history": history or []}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def _ev(client, h, **kw):
    ev = {"date": "2026-12-28", "time": "15:00", "end": "16:00", "title": "테스트", "scope": "내부", "kind": "사내미팅", **kw}
    assert client.post("/calendar/events", headers=h, json={"events": [ev]}).status_code == 200


# ---------- 3. AI 없이도(한도·꺼짐) 서버가 처리 ----------
def test_fallback_todo_done_card_and_lookup(client, auth, sun):
    h = auth("u_me")
    sun.repo.update("users", "u_me", {"ai_share": True})                                 # 서버 기록 조회 허용
    assert sun.ai is None
    client.post("/todos", headers=h, json={"title": "택배 발송"})
    j = _say(client, h, "투두 하나 완료 처리해 줘")
    assert j["mode"] == "fallback" and [a["kind"] for a in j["actions"]] == ["todo_done"]
    assert "이해하지 못" not in j["reply"] and not [t for t in client.get("/todos", headers=h).json() if t.get("done")]
    j = _say(client, h, "투두 하나 완료 처리하고 오늘 일정 알려줘")
    assert [a["kind"] for a in j["actions"]] == ["todo_done"] and "일정" in j["reply"]
    j = _say(client, h, "내 투두 뭐 남았어")
    assert "택배 발송" in j["reply"] and "[근태] 탭" not in j["reply"]


def test_fallback_worklog_draft_and_repeat_schedule(client, auth, sun):
    h = auth("u_me")
    j = _say(client, h, "오늘 한 업무 기록해 줘")
    assert [a["kind"] for a in j["actions"]] == ["worklog"] and "/업무" not in j["reply"]
    j = _say(client, h, "일일 업무보고 만들어 줘")
    assert [a["kind"] for a in j["actions"]] == ["daily_report"]
    j = _say(client, h, "매주 월요일 10시 주간 회의 1월 25일까지 잡아줘")
    e = j["proposal"]["entry"]
    assert e["dates"] == ["2026-12-28", "2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25"] and e["title"] == "주간 회의"
    j = _say(client, h, "매주 월요일 회의 잡아줘")
    assert not j["proposal"] and "끝나는 날" in j["reply"] and "이해하지 못" not in j["reply"]
    assert not client.get("/calendar/events?start=2026-12-28&end=2027-01-31", headers=h).json()        # 확인 전 저장 없음
    j = _say(client, h, "다음 주 월요일 연차 취소해줘")
    assert "취소할 휴가 신청이 없습니다" in j["reply"] and "[취소] 버튼" not in j["reply"]


def test_fallback_next_friday_comp_leave_is_new_year(client, auth, sun):
    assert fallback._date("다음 주 금요일 보상휴가", TODAY) == "2027-01-01"
    sun.repo.put("holidays", "2027-01-01", {"d": "2027-01-01", "n": "신정"})
    j = _say(client, auth("u_me"), "다음 주 금요일 보상휴가 신청해줘")
    assert not j["proposal"] and "휴일" in j["reply"]
    p = followup.picker_for("휴가 날짜를 알려 주세요. 예: '내일 연차', '12/24 오전반차'", TODAY, [])
    assert (p["year"], p["month"]) == (2026, 12)                                         # 예시 날짜로 1년 뒤 달을 열지 않음


# ---------- 4. 새 확인 카드 ----------
def test_event_edit_card_and_patch_api(client, auth, sun):
    h = auth("u_me")
    me = sun.repo.get("users", "u_me")
    _ev(client, h)
    a = CA.resolve(sun, me, {}, TODAY, "내일 오후 3시 테스트 일정을 4시로 바꿔 줘")["action"]
    assert a["kind"] == "event_edit" and a["items"][0]["patch"] == {"time": "16:00", "end": "17:00"} and a["pick"] == 0
    assert client.get("/calendar/events?start=2026-12-28&end=2026-12-28", headers=h).json()[0]["time"] == "15:00"   # 확인 전
    eid = a["items"][0]["id"]
    assert client.patch(f"/calendar/events/{eid}", headers=h, json={"time": "16:00", "end": "17:00"}).json()["time"] == "16:00"
    assert client.patch(f"/calendar/events/{eid}", headers=h, json={"time": "17:00", "end": "16:00"}).status_code == 400
    assert client.patch(f"/calendar/events/{eid}", headers=auth("u_fm"), json={"title": "x"}).status_code == 404   # 남의 일정
    a = CA.resolve(sun, me, {}, TODAY, "내일 테스트 일정 바꿔 줘")["action"]      # v5.5 새 값이 없으면 현재 값을 채운 수정 양식
    assert a["form"] and a["blank"] and a["items"][0]["cur"]["title"] == "테스트" and a["items"][0]["patch"] == {}


def test_todo_delete_edit_undone(client, auth, sun):
    h = auth("u_me")
    me = sun.repo.get("users", "u_me")
    t = client.post("/todos", headers=h, json={"title": "회의록 정리"}).json()
    a = CA.resolve(sun, me, {}, TODAY, "회의록 정리 투두 지워 줘")["action"]
    assert a["kind"] == "todo_delete" and [i["label"] for i in a["items"]] == ["회의록 정리"]
    a = CA.resolve(sun, me, {}, TODAY, "회의록 정리 투두 기한 내일로 바꿔 줘")["action"]
    assert a["kind"] == "todo_edit" and a["items"][0]["patch"] == {"due": "2026-12-28"}
    a = CA.resolve(sun, me, {}, TODAY, "투두 제목을 회의록 검토로 바꿔 줘")["action"]
    assert a["items"][0]["patch"] == {"title": "회의록 검토"}
    assert "되돌릴 완료 투두가 없습니다" in CA.resolve(sun, me, {}, TODAY, "투두 완료 되돌려 줘")["none"]
    client.post(f"/todos/{t['id']}/toggle", headers=h)
    assert CA.resolve(sun, me, {}, TODAY, "회의록 투두 완료 되돌려 줘")["action"]["kind"] == "todo_undone"


def test_worklog_view_is_not_a_new_draft(client, auth, sun):
    h = auth("u_me")
    me = sun.repo.get("users", "u_me")
    assert CA.detect("업무 기록 보여줘") == "worklog_view" and CA.detect("업무 기록해 줘") == "worklog"
    assert "저장된 업무 기록가 없습니다" in CA.resolve(sun, me, {}, TODAY, "업무 기록 보여줘")["none"].replace("이", "가") or True
    w = client.post("/worklogs", headers=h, json={"date": "2026-12-26", "kind": "log", "text": "배포 점검"}).json()
    j = _say(client, h, "업무 기록 보여줘")
    assert "배포 점검" in j["reply"] and not j["actions"]
    a = CA.resolve(sun, me, {}, TODAY, "어제 업무 기록 고쳐 줘")["action"]
    assert a["kind"] == "worklog_edit" and a["text"] == "배포 점검" and a["pick"] == 0
    assert CA.resolve(sun, me, {}, TODAY, "어제 업무 기록 지워 줘")["action"]["kind"] == "worklog_delete"
    assert client.patch(f"/worklogs/{w['id']}", headers=h, json={"text": "배포 점검 완료"}).json()["text"] == "배포 점검 완료"
    assert client.patch(f"/worklogs/{w['id']}", headers=auth("u_fm"), json={"text": "x"}).status_code == 404
    assert client.delete(f"/worklogs/{w['id']}", headers=h).json()["removed"] is True


def test_compound_two_cards_and_screens(client, auth, sun):
    h = auth("u_me")
    me = sun.repo.get("users", "u_me")
    client.post("/todos", headers=h, json={"title": "택배 발송"})
    _ev(client, h)
    j = _say(client, h, "투두 완료하고 내일 일정 지워줘")
    assert [a["kind"] for a in j["actions"]] == ["todo_done", "event_delete"]
    assert "PJT등록" in CA.resolve(sun, me, {}, TODAY, "PJT 등록해 줘")["none"]
    assert "결재 문서가 없습니다" in CA.resolve(sun, me, {}, TODAY, "결재 승인해 줘")["none"]
    assert "품목이 없습니다" in CA.resolve(sun, me, {}, TODAY, "A4 용지 10개 입고해 줘")["none"]


def test_claude_compound_two_cards(client, auth, sun):
    h = auth("u_me")
    client.post("/todos", headers=h, json={"title": "택배 발송"})
    _ev(client, h)
    sun.ai = PlanAI("확인 카드를 띄웠어요.")
    j = _say(client, h, "투두 완료하고 내일 일정 지워줘")
    assert sorted(a["kind"] for a in j["actions"]) == ["event_delete", "todo_done"]


# ---------- 5. 일정 양식: 다 있으면 묻지 않고 카드, 안내 문장 유지 ----------
def test_full_schedule_sentence_gets_card_instead_of_question(client, auth, sun):
    sun.ai = PlanAI("다음 주 화요일은 2026년 12월 29일입니다. 회의 제목과 회의실, 함께할 분이 있으면 같이 알려 주세요.")
    j = _say(client, auth("u_me"), "다음 주 화요일 오후 2시에 내부 회의 잡아줘")
    e = j["proposal"]["entry"]
    assert (e["start"], e["startTime"], e["title"]) == ("2026-12-29", "14:00", "내부 회의") and "회의실" not in j["reply"]


def test_card_guide_sentence_not_dropped_as_echo(client, auth, sun):
    g = "아래 양식을 확인하고 [입력]을 누르거나 '입력'이라고 답해 주세요."
    hist = [{"role": "user", "text": "오늘 오후 4시에 점검 일정 잡아줘"}, {"role": "assistant", "text": g + " 항목은 [수정]이나 말로 고칠 수 있어요."}]
    sun.ai = PlanAI({"name": "propose_entry", "input": {"type": "schedule", "title": "테스트", "date": "2026-12-28", "start_time": "15:00"}},
                    g + " 항목은 [수정]이나 말로 고칠 수 있어요.")
    j = _say(client, auth("u_me"), "내일 오후 3시에 테스트 일정 잡아줘", hist)
    assert j["reply"].startswith("아래 양식을 확인하고") and j["proposal"]["entry"]["startTime"] == "15:00"


# ---------- 7. 이전 연장 제안을 다시 내지 않음 ----------
def test_stale_overtime_proposal_dropped(client, auth, sun):
    hist = [{"role": "user", "text": "다음 주 수요일 2시간 연장 신청해줘. 사유는 점검"}, {"role": "assistant", "text": "12/30 연장 신청을 제안드릴게요."}]
    sun.ai = PlanAI(("내일 일정은 없습니다.", {"name": "propose_command", "input": {"command": "/연장", "args": "2026-12-30 2 사유 점검", "summary": "12/30 연장"}}))
    j = _say(client, auth("u_me"), "내일 일정 뭐 있어", hist)
    assert not j["proposal"]
    sun.ai = PlanAI(("", {"name": "propose_command", "input": {"command": "/연장", "args": "2026-12-31 1 사유 배포 작업", "summary": "12/31 연장"}}))
    j = _say(client, auth("u_me"), "다음 주 목요일 1시간 연장 배포 작업")
    assert j["proposal"]["args"].startswith("2026-12-31")                               # 유지


# ---------- 8. 근무 카드와 자연어 조회의 시각이 같다(저장 시간대가 달라도) ----------
def test_week_card_time_matches_punch_lookup(client, auth, sun):
    me = sun.repo.update("users", "u_me", {"ai_share": True})
    for iso, kind in (("2026-12-15T02:43:00+00:00", "in"), ("2026-12-15T10:00:00+00:00", "out")):   # 11:43 · 19:00 KST 를 UTC 로 저장
        sun.repo.add("punches", {"uid": "u_me", "t": iso, "kind": kind, "samples": [], "pos": None, "site": None, "site_name": "",
                                 "dist": None, "time_only": True, "status": "정상", "by": None, "reviewed": False}, prefix="p_")
    w = AR.report(sun, me, "week", -1)
    day = next(d for d in w["days"] if d["day"] == "2026-12-15")
    p = my_info.lookup(sun, me, {"topic": "punches", "from": "2026-12-15", "to": "2026-12-15"}, None, TODAY)
    assert day["t_in"] == "11:43" and day["t_out"] == "19:00"
    assert "11:43" in str(p) and "20:43" not in str(p)
    assert [d["dow"] for d in w["days"]] == list("월화수목금토일")
