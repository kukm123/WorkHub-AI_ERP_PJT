"""v5.5 채팅의 일정·투두 등록·수정을 말뿐 아니라 입력 양식으로도 받는다(2026-12-28 월요일 기준).
- 등록: 빠진 항목이 있으면 말로 묻는 것과 함께 받은 값을 채운 빈칸 양식(form)을 낸다. 반복 일정은 양식을 내지 않는다(말로만 묻는다).
- 수정: 투두·일정 수정 카드는 대상의 현재 값(cur)을 실어 카드 안에서 고치게 한다. 새 값을 말하지 않아도 카드가 뜬다(blank).
- 일정 수정 API 는 날짜·종일도 고친다(하루 일정만, 지난 날짜·회의실 중복은 막는다).
저장은 카드의 [입력]·[실행] 뒤에만 한다(여기서는 카드·답과 API 동작만 본다).
"""
import pytest
from test_chat_guard import PlanAI

from app.services import bot_service as B, chat_actions as CA, entry_service as E

TODAY = "2026-12-28"


@pytest.fixture
def mon(ctx):
    ctx.clock.set("2026-12-28T10:00:00")
    return ctx


def _say(client, h, text, history=None):
    r = client.post("/bot/message", json={"text": text, "history": history or []}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def _ev(client, h, **kw):
    ev = {"date": "2026-12-29", "time": "15:00", "end": "16:00", "title": "주간 회의", "scope": "내부", "kind": "사내미팅", **kw}
    r = client.post("/calendar/events", headers=h, json={"events": [ev]})
    assert r.status_code == 200, r.text
    return r.json()[0]["id"]


# ---------- 1. 등록: 빠진 항목이 있으면 빈칸 양식 ----------
def test_entry_missing_gives_form_with_partial(client, auth, mon):
    h = auth("u_me")
    mon.ai = PlanAI({"name": "propose_entry", "input": {"type": "schedule", "date": "내일", "title": "고객 미팅"}}, "몇 시부터 몇 시까지인가요?")
    j = _say(client, h, "내일 고객 미팅 일정 등록해 줘")
    p = j["proposal"]
    assert p["form"] is True and p["missing"] == ["시간"] and p["entry"]["title"] == "고객 미팅" and p["entry"]["start"] == "2026-12-29"
    assert "몇 시" in j["reply"] and B.FORM_GUIDE in j["reply"] and B.ENTRY_GUIDE not in j["reply"], j["reply"]
    assert not client.get("/calendar/events?start=2026-12-29&end=2026-12-29", headers=h).json()     # 저장은 아직
    mon.ai = PlanAI({"name": "propose_entry", "input": {"type": "schedule", "date": "내일", "title": "고객 미팅", "start_time": "14:00"}}, "")
    j = _say(client, h, "2시부터")                                                               # 다 갖추면 보통 카드
    assert j["proposal"]["entry"]["startTime"] == "14:00" and not j["proposal"].get("form") and B.ENTRY_GUIDE in j["reply"]


def test_entry_form_tool_note_and_repeat_has_no_form(mon):
    me = mon.repo.get("users", "u_me")
    r = E.propose(mon, me, {"type": "todo"}, TODAY)
    f = E.form_event(r)
    assert f["form"] and f["missing"] == ["제목"] and f["entry"]["date"] == TODAY and "빈칸 입력 양식" in E.tool_result(r)["note"]
    r = E.propose(mon, me, {"type": "schedule", "title": "스탠드업", "repeat": "daily", "start_time": "09:00"}, TODAY)
    assert "repeat_until" in r["missing"] and E.form_event(r) is None                          # 반복 칸이 없는 양식은 내지 않는다
    assert E.form_event(E.propose(mon, me, {"type": "todo", "title": "보고서"}, TODAY)) is None    # 다 갖춘 것은 양식이 아니라 카드


def test_fallback_register_form_and_todo(client, auth, mon):
    h = auth("u_me")
    assert mon.ai is None
    j = _say(client, h, "내일 일정 등록해 줘")
    assert j["mode"] == "fallback" and j["proposal"]["form"] and "제목" in j["proposal"]["missing"] and B.FORM_GUIDE in j["reply"], j
    j = _say(client, h, "회의록 정리 투두 등록해 줘")
    assert j["proposal"]["entry"]["title"] == "회의록 정리" and not j["proposal"].get("form")
    j = _say(client, h, "투두 추가해 줘")
    assert j["proposal"]["form"] and j["proposal"]["entry"]["type"] == "todo" and j["proposal"]["missing"] == ["제목"]
    j = _say(client, h, "매일 9시 스탠드업 일정 잡아 줘")                                       # 반복은 말로만(끝 날짜)
    assert not j["proposal"] and "반복 끝 날짜" in j["reply"]
    j = _say(client, h, "등록된 투두 보여줘")                                                   # 조회는 양식이 아니다
    assert not j["proposal"]


# ---------- 2. 수정: 카드에 현재 값을 실어 양식으로 ----------
def test_todo_edit_card_has_form_even_without_value(client, auth, mon):
    h = auth("u_me")
    me = mon.repo.get("users", "u_me")
    client.post("/todos", headers=h, json={"title": "부품 견적서 작성", "due": "2026-12-30", "detail": "A사"})
    a = CA.resolve(mon, me, {}, TODAY, "부품 견적서 투두 수정할래")["action"]
    it = a["items"][0]
    assert a["kind"] == "todo_edit" and a["form"] and a["blank"] and not it.get("patch")
    assert it["cur"] == {"title": "부품 견적서 작성", "due": "2026-12-30", "detail": "A사"}
    assert "카드 양식에 적고" in CA.guide("todo_edit", a["title"], True) and "무엇으로 바꿀지" in CA.tool_result({"action": a})["note"]
    a = CA.resolve(mon, me, {}, TODAY, "부품 견적서 투두 기한 내일로 바꿔 줘")["action"]                # 말로 준 값은 미리 채운다
    assert a["form"] and not a.get("blank") and a["items"][0]["patch"] == {"due": "2026-12-29"} and a["items"][0]["cur"]["due"] == "2026-12-30"


def test_event_edit_card_has_cur_and_series_flag(client, auth, mon):
    h = auth("u_me")
    me = mon.repo.get("users", "u_me")
    _ev(client, h)
    a = CA.resolve(mon, me, {}, TODAY, "내일 주간 회의 일정 수정해 줘")["action"]
    it = a["items"][0]
    assert a["form"] and a["blank"] and it["cur"] == {"title": "주간 회의", "date": "2026-12-29", "time": "15:00", "end": "16:00", "allDay": False, "room": "", "people": "", "noRoom": False}
    assert not it.get("series")
    days = [{"date": d, "time": "", "end": "", "allDay": True, "title": "워크숍", "scope": "내부", "kind": "일반", "series": "s1"} for d in ("2026-12-30", "2026-12-31")]
    client.post("/calendar/events", headers=h, json={"events": days})
    a = CA.resolve(mon, me, {}, TODAY, "워크숍 일정 바꿔 줘")["action"]
    assert a["items"][0]["shape"] == "span" and a["items"][0]["cur"]["allDay"] is True and a["items"][0]["cur"]["endDate"] == "2026-12-31"


# ---------- 3. 일정 수정 API: 날짜·종일 ----------
def test_patch_event_date_and_all_day(client, auth, mon):
    h = auth("u_me")
    eid = _ev(client, h)
    r = client.patch(f"/calendar/events/{eid}", headers=h, json={"date": "2026-12-31", "time": "10:00", "end": "11:00"})
    assert r.status_code == 200 and (r.json()["date"], r.json()["spanFrom"], r.json()["time"]) == ("2026-12-31", "2026-12-31", "10:00"), r.text
    r = client.patch(f"/calendar/events/{eid}", headers=h, json={"allDay": True})
    assert r.json()["allDay"] is True and r.json()["time"] == "" and r.json()["spanAll"] is True
    r = client.patch(f"/calendar/events/{eid}", headers=h, json={"time": "13:00", "end": "14:00"})             # 종일 → 시각
    assert r.json()["allDay"] is False and r.json()["time"] == "13:00"
    assert client.patch(f"/calendar/events/{eid}", headers=h, json={"date": "2026-12-01"}).status_code == 400   # 지난 날짜
    assert client.patch(f"/calendar/events/{eid}", headers=h, json={"date": "12/31"}).status_code == 400
    days = [{"date": d, "time": "", "end": "", "allDay": True, "title": "워크숍", "scope": "내부", "kind": "일반", "series": "s9"} for d in ("2027-01-04", "2027-01-05")]
    sid = client.post("/calendar/events", headers=h, json={"events": days}).json()[0]["id"]
    assert client.patch(f"/calendar/events/{sid}", headers=h, json={"date": "2027-01-06"}).status_code == 400   # 종료일보다 늦은 시작일
    assert client.patch(f"/calendar/events/{sid}", headers=h, json={"date": "2027-01-06", "endDate": "2027-01-07"}).status_code == 200   # v5.5c 여러 날도 옮긴다
    sid = client.get("/calendar/events?start=2027-01-06&end=2027-01-06", headers=h).json()[0]["id"]       # 다시 펼치면 행 번호가 새로
    assert client.patch(f"/calendar/events/{sid}", headers=h, json={"title": "연말 워크숍"}).status_code == 200


def test_patch_event_room_clash_on_new_date(client, auth, mon):
    h = auth("u_me")
    _ev(client, auth("u_fm"), date="2026-12-30", room="10층 라라", title="남의 회의")
    eid = _ev(client, h, room="10층 라라")
    r = client.patch(f"/calendar/events/{eid}", headers=h, json={"date": "2026-12-30"})
    assert r.status_code == 409 and "10층 라라" in r.text
    assert client.patch(f"/calendar/events/{eid}", headers=h, json={"date": "2026-12-31"}).status_code == 200


def test_bare_hour_means_afternoon_in_event_edit():
    """'4시로'만 말하면 16시(근무 시간). 오전·새벽을 말하면 그대로. '3시 회의'의 이전 시각도 같다."""
    assert CA._new_time("월요일 고객 점검 일정 4시로 바꿔 줘") == ("", "16:00")
    assert CA._new_time("3시 회의 5시로 옮겨 줘") == ("15:00", "17:00")
    assert CA._new_time("내일 오후 3시 테스트 일정을 4시로 바꿔 줘") == ("15:00", "16:00")
    assert CA._new_time("오전 10시 회의 11시로 바꿔") == ("10:00", "11:00")
    assert CA._new_time("회의 새벽 4시로 바꿔") == ("", "04:00") and CA._new_time("회의 9시로 바꿔") == ("", "09:00")
