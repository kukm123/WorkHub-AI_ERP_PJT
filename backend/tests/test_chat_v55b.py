"""v5.5b 수정(2026-12-28 월요일 기준).
1. 하루 일정은 묶음 번호(series)가 있어도 하루 일정: 수정 카드에 날짜·시각 칸, 수정 API 도 받는다. 실제 여러 날·반복만 제목·회의실·참석자.
2. 열린 일정 수정 카드에 이어진 말(참석자·회의실)은 새 등록이 아니라 그 일정 수정. '참석자에 박지훈 추가'·'회의실을 그린룸으로'도 수정.
3. 일정 수정 API 의 회의실·함께할 사람, 회의실 중복. AI 없이 등록할 때 문장 속 회의실·참석자를 양식에 넣는다. 조직도 목록에 인건비 정보 없음.
4. 날짜를 적은 근태 조회('12/15 출근 기록')가 대기 문장 뒤에 오늘로 바뀌지 않는다.
저장은 카드의 [입력]·[실행] 뒤에만 한다(여기서는 카드·답과 API 동작만 본다).
"""
import pytest
from test_chat_guard import PlanAI

from app.services import bot_service as B, chat_actions as CA, chat_guard as CG

TODAY = "2026-12-28"


@pytest.fixture
def mon(ctx):
    ctx.clock.set("2026-12-28T10:00:00")
    return ctx


def _say(client, h, text, history=None):
    r = client.post("/bot/message", json={"text": text, "history": history or []}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def _add(cl, h, days, **kw):
    """캘린더 화면처럼 묶음 번호를 붙여 저장한다(하루 일정도)."""
    evs = [{"date": d, "time": "15:00", "end": "16:00", "title": "내부미팅", "scope": "내부", "kind": "사내미팅", "series": kw.pop("series", "s_" + days[0]),
            "spanFrom": days[0], "spanTo": days[-1], **kw} for d in days]
    r = cl.post("/calendar/events", headers=h, json={"events": evs})
    assert r.status_code == 200, r.text
    return r.json()[0]["id"]


# ---------- 1. 묶음 번호가 있는 하루 일정 ----------
def test_single_day_with_series_is_editable(client, auth, mon):
    h = auth("u_me")
    me = mon.repo.get("users", "u_me")
    eid = _add(client, h, ["2026-12-28"])
    a = CA.resolve(mon, me, {}, TODAY, "오늘 일정 수정")["action"]
    it = a["items"][0]
    assert not it.get("series") and not a.get("onlyTitle") and it["cur"]["time"] == "15:00"
    assert "날짜·시각" in CA.guide("event_edit", a["title"], True)
    a = CA.resolve(mon, me, {}, TODAY, "오늘 내부미팅 16시로 옮겨 줘")["action"]
    assert a["items"][0]["patch"] == {"time": "16:00", "end": "17:00"} and not a["items"][0].get("blocked")
    assert client.get("/calendar/events?start=2026-12-28&end=2026-12-28", headers=h).json()[0]["time"] == "15:00"   # [실행] 전
    r = client.patch(f"/calendar/events/{eid}", headers=h, json={"date": "2026-12-29", "time": "16:00", "end": "17:00"})
    assert r.status_code == 200 and (r.json()["date"], r.json()["time"]) == ("2026-12-29", "16:00"), r.text
    d = CA.resolve(mon, me, {}, TODAY, "내일 내부미팅 지워 줘")["action"]
    assert not d["items"][0]["sub"]                                                       # 여러 날 문구 없음


def test_multi_day_span_edits_dates_and_times(client, auth, mon):
    """v5.5c 여러 날 일정도 카드·API 에서 시작일·종료일·시각을 고친다. 캘린더 화면으로 보내지 않는다."""
    h = auth("u_me")
    me = mon.repo.get("users", "u_me")
    evs = [{"date": "2026-12-29", "time": "13:00", "end": "24:00"}, {"date": "2026-12-30", "time": "", "end": "", "allDay": True},
           {"date": "2026-12-31", "time": "00:00", "end": "12:00"}]
    r = client.post("/calendar/events", headers=h, json={"events": [{**e, "title": "워크숍", "scope": "내부", "kind": "일반", "series": "s_ws",
                                                                      "spanFrom": "2026-12-29", "spanTo": "2026-12-31"} for e in evs]})
    sid = r.json()[0]["id"]
    a = CA.resolve(mon, me, {}, TODAY, "워크숍 일정 수정")["action"]
    it = a["items"][0]
    assert it["shape"] == "span" and (it["cur"]["date"], it["cur"]["endDate"], it["cur"]["time"], it["cur"]["end"]) == ("2026-12-29", "2026-12-31", "13:00", "12:00")
    assert "캘린더근태" not in str(a) and not it.get("blocked")
    a = CA.resolve(mon, me, {}, TODAY, "워크숍 일정 2시로 바꿔 줘")["action"]
    assert a["items"][0]["patch"] == {"time": "14:00"} and not a["items"][0].get("blocked")
    assert len(client.get("/calendar/events?start=2026-12-29&end=2026-12-31", headers=h).json()) == 3             # [실행] 전
    r = client.patch(f"/calendar/events/{sid}", headers=h, json={"date": "2027-01-04", "endDate": "2027-01-05", "time": "10:00", "end": "17:00", "people": "박지훈"})
    assert r.status_code == 200, r.text
    rows = client.get("/calendar/events?start=2027-01-01&end=2027-01-10", headers=h).json()
    assert [(x["date"], x["time"], x["end"]) for x in rows] == [("2027-01-04", "10:00", "24:00"), ("2027-01-05", "00:00", "17:00")]
    assert all(x["title"] == "워크숍" and x["people"] == "박지훈" and x["series"] == "s_ws" and x["spanTo"] == "2027-01-05" for x in rows)
    assert not client.get("/calendar/events?start=2026-12-29&end=2026-12-31", headers=h).json()
    nid = rows[0]["id"]
    for bad in ({"date": "2027-01-06", "endDate": "2027-01-05"}, {"date": "2027-01-04", "endDate": "2027-01-20"}, {"date": "2026-12-01", "endDate": "2026-12-02"}):
        rr = client.patch(f"/calendar/events/{nid}", headers=h, json=bad)
        assert rr.status_code == 400 and "캘린더근태" not in rr.text, rr.text
    r = client.patch(f"/calendar/events/{nid}", headers=h, json={"allDay": True})
    assert all(x["allDay"] for x in client.get("/calendar/events?start=2027-01-04&end=2027-01-05", headers=h).json())
    d = CA.resolve(mon, me, {}, TODAY, "워크숍 일정 지워 줘")["action"]
    assert d["items"][0]["sub"] == "여러 날 일정 전체가 지워집니다"


def test_repeat_edit_one_or_all(client, auth, mon):
    """v5.5c 반복(매주): 카드에서 '이 회차만' 또는 '오늘 이후 전체'. 지난 회차는 그대로."""
    h = auth("u_me")
    me = mon.repo.get("users", "u_me")
    days = ["2026-12-21", "2026-12-28", "2027-01-04", "2027-01-11"]
    rs = client.post("/calendar/events", headers=h, json={"events": [{"date": d, "time": "10:00", "end": "11:00", "title": "주간 회의", "scope": "내부",
                                                                       "kind": "사내미팅", "series": "s_wk", "spanFrom": days[0], "spanTo": days[-1]} for d in days]}).json()
    ids = {x["date"]: x["id"] for x in rs}
    a = CA.resolve(mon, me, {}, TODAY, "주간 회의 일정 4시로 바꿔 줘")["action"]
    it = a["items"][0]
    assert it["shape"] == "repeat" and it["cur"]["count"] == 4 and it["patch"] == {"time": "16:00", "end": "17:00"} and not it.get("blocked")
    r = client.patch(f"/calendar/events/{ids['2027-01-04']}", headers=h, json={"time": "14:00", "end": "15:00", "scope": "one"})
    assert r.status_code == 200
    got = {x["date"]: x["time"] for x in client.get("/calendar/events?start=2026-12-20&end=2027-01-12", headers=h).json()}
    assert got == {"2026-12-21": "10:00", "2026-12-28": "10:00", "2027-01-04": "14:00", "2027-01-11": "10:00"}
    r = client.patch(f"/calendar/events/{ids['2026-12-28']}", headers=h, json={"date": "2026-12-29", "time": "16:00", "end": "17:00", "scope": "all"})
    assert r.status_code == 200, r.text
    got = {x["date"]: x["time"] for x in client.get("/calendar/events?start=2026-12-20&end=2027-01-13", headers=h).json()}
    assert got == {"2026-12-21": "10:00", "2026-12-29": "16:00", "2027-01-05": "16:00", "2027-01-12": "16:00"}   # 지난 회차(12/21)는 그대로
    assert client.patch(f"/calendar/events/{ids['2026-12-28']}", headers=h, json={"date": "2026-12-01", "scope": "all"}).status_code == 400


def test_no_calendar_screen_redirect_left():
    import pathlib
    root = pathlib.Path(__file__).resolve().parents[2]
    for f in [*root.joinpath("backend/app").rglob("*.py"), *root.joinpath("frontend/js").rglob("*.js")]:
        assert "캘린더근태 화면에서 고쳐" not in f.read_text(encoding="utf-8"), f


# ---------- 2. 열린 수정 카드에 이어진 말 ----------
def test_follow_up_continues_open_edit(client, auth, mon):
    h = auth("u_me")
    eid = _add(client, h, ["2026-12-28"])
    hist = [{"role": "user", "text": "오늘 일정 수정"},
            {"role": "assistant", "text": "일정 수정 카드를 띄웠어요.", "route": "system"},
            {"role": "assistant", "text": f"[일정 수정 카드 · 실행 전] id={eid} · 12/28(월) 15:00 내부미팅~16:00 · 회의실=없음 · 함께할 사람=없음", "route": "system"}]
    for ai in (None, PlanAI("새 일정을 등록할게요. 날짜·시각·제목도 함께 알려 주세요.")):
        mon.ai = ai
        j = _say(client, h, "조직도에서 참석 대상자 지정하고 싶다. 회의실도 예약 병행", hist)
        assert not j["proposal"] and [a["kind"] for a in j["actions"]] == ["event_edit"], j
        assert j["actions"][0]["items"][0]["id"] == eid and "날짜·시각·제목도" not in j["reply"] and "조직도에서 선택" in j["reply"], j["reply"]
    mon.ai = None
    j = _say(client, h, "16시로 옮겨 줘", hist)
    assert j["actions"][0]["items"][0]["patch"] == {"time": "16:00", "end": "17:00"}
    j = _say(client, h, "내일 오후 3시 고객 미팅 일정 등록해 줘", hist)                     # 새 등록이라고 하면 등록
    assert j["proposal"] and not j["actions"]
    assert client.get("/calendar/events?start=2026-12-28&end=2026-12-28", headers=h).json()[0]["people"] == ""   # 저장 없음


def test_attendee_and_room_sentences_are_edits(client, auth, mon):
    h = auth("u_me")
    _add(client, h, ["2026-12-28"])
    j = _say(client, h, "내부미팅 참석자에 박지훈 추가해 줘")
    assert not j["proposal"] and j["actions"][0]["kind"] == "event_edit" and j["actions"][0]["items"][0]["patch"] == {"people": "박지훈"}, j
    j = _say(client, h, "내부미팅 회의실을 그린룸으로 예약해 줘")
    assert j["actions"][0]["items"][0]["patch"] == {"room": "10층 그린룸"}, j
    assert CA.detect("내일 3시 그린룸에서 회의 잡아줘") is None


# ---------- 3. 회의실·참석자 저장, 중복, AI 없이 등록 ----------
def test_patch_room_people_and_clash(client, auth, mon):
    h = auth("u_me")
    _add(client, auth("u_jh"), ["2026-12-29"], room="10층 그린룸", title="남의 회의", series="s_jh")
    eid = _add(client, h, ["2026-12-29"], series="s_me")
    r = client.patch(f"/calendar/events/{eid}", headers=h, json={"room": "그린룸"})
    assert r.status_code == 409 and "그린룸" in r.text
    r = client.patch(f"/calendar/events/{eid}", headers=h, json={"room": "라라", "people": "박지훈, 이한솔"})
    assert r.status_code == 200 and (r.json()["room"], r.json()["people"]) == ("10층 라라", "박지훈, 이한솔"), r.text
    assert client.patch(f"/calendar/events/{eid}", headers=h, json={"room": "없는 방"}).status_code == 400
    assert client.patch(f"/calendar/events/{eid}", headers=h, json={"room": ""}).json()["room"] == ""
    out = _add(client, h, ["2026-12-30"], kind="방문점검", scope="외부", client="A사", series="s_out")
    assert client.patch(f"/calendar/events/{out}", headers=h, json={"room": "라라"}).status_code == 400


def test_fallback_register_reads_room_and_people(client, auth, mon):
    assert mon.ai is None
    j = _say(client, auth("u_me"), "내일 오후 3시에 그린룸에서 박지훈과 내부 회의 잡아줘")
    e = j["proposal"]["entry"]
    assert (e["start"], e["startTime"], e["room"], e["people"]) == ("2026-12-29", "15:00", "10층 그린룸", "박지훈") and e["title"] == "내부 회의", e


def test_directory_has_no_pay_fields(client, auth, mon):
    d = client.get("/calendar/directory", headers=auth("u_me")).json()
    assert d["orgs"] and any(p["name"] == "박지훈" for p in d["people"])
    assert all(set(p) == {"id", "name", "rank", "org", "org_id"} for p in d["people"])


# ---------- 4. 날짜를 적은 근태 조회 ----------
def test_dated_punch_lookup_keeps_date(client, auth, mon):
    mon.repo.update("users", "u_me", {"ai_share": True})
    h = auth("u_me")
    for t in ("12/15 출근 기록 보여줘", "12월 15일 출근 기록 보여줘"):
        mon.ai = PlanAI("아직 조회 중이니 잠시만 기다려 주세요.")
        r = _say(client, h, t)["reply"]
        assert "12/15" in r and "12/28" not in r and "기다려" not in r, r
    mon.ai = None
    r = _say(client, h, "12/15 출근 기록 보여줘")["reply"]
    assert "12/15" in r and "오늘 근태" not in r, r
    assert CG.num_range("1/3 일정", TODAY) == ("2027-01-03", "2027-01-03") and CG.num_range("2/30 기록", TODAY) is None
