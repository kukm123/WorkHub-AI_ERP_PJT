"""챗봇 신청 점검에서 나온 문제의 회귀 테스트: 연장 겹침·취소·알림·주의, 지난 날짜, 경비 중복·빼기·0건 확정, 예비 응답의 제안.
오늘 = 2026-11-27(금). u_me 는 시차 근무 10:00~19:00."""
import pytest

from app.agent import fallback, followup, guard
from app.domain.dates import near_date

T = "2026-11-27"


def ot(client, h, date, a, b, reason="배포 작업"):
    return client.post("/ot-requests", headers=h, json={"date": date, "start": a, "end": b, "reason": reason})


def texts(ctx, uid):
    return [m["text"] for m in (ctx.repo.get("my_chat", f"{uid}_{T}") or {}).get("msgs", [])]


def test_ot_overlap_blocked_and_cancel_frees_the_time(client, auth, ctx):
    h = auth("u_me")
    r = ot(client, h, T, "19:00", "21:00").json()
    assert ot(client, h, T, "19:00", "21:00").status_code == 409
    assert ot(client, h, T, "20:00", "22:00").status_code == 409
    assert ot(client, h, T, "21:00", "22:00").status_code == 200                 # 맞닿기만 하면 된다
    assert client.post("/ot-requests/preview", headers=h, json={"date": T, "start": "20:00", "end": "22:00"}).status_code == 409
    assert client.post(f"/ot-requests/{r['id']}/cancel", headers=auth("u_jh")).status_code == 403
    assert client.post(f"/ot-requests/{r['id']}/cancel", headers=h).json()["status"] == "취소"
    assert client.post(f"/ot-requests/{r['id']}/cancel", headers=h).status_code == 409
    assert client.post(f"/admin/ot-requests/{r['id']}/approve", headers=auth("u_fm")).status_code == 409
    assert ot(client, h, T, "19:00", "21:00").status_code == 200


def test_ot_decision_notifies_and_approved_cancel_rules(client, auth, ctx):
    h, adm = auth("u_me"), auth("u_fm")
    a = ot(client, h, T, "19:00", "21:00").json()["id"]
    old = ot(client, h, "2026-11-26", "19:00", "21:00").json()["id"]
    for i in (a, old):
        assert client.post(f"/admin/ot-requests/{i}/approve", headers=adm).status_code == 200
    assert any("연장근무 승인" in t and "11/27(금) 19:00~21:00" in t for t in texts(ctx, "u_me"))
    can = {r["id"]: r["can_cancel"] for r in client.get("/ot-requests", headers=h).json()}
    assert can[a] is True and can[old] is False
    assert client.post(f"/ot-requests/{old}/cancel", headers=h).status_code == 409
    assert client.post(f"/ot-requests/{a}/cancel", headers=h).status_code == 200
    assert any("연장근무 취소" in t for t in texts(ctx, "u_fm"))


def test_legacy_overlapping_pending_cannot_be_approved_twice(client, auth, ctx):
    ids = [ctx.repo.add("ot_requests", {"uid": "u_me", "date": T, "from": "19:00", "to": "21:00", "reason": "x", "status": "대기"})["id"] for _ in range(2)]
    adm = auth("u_fm")
    assert client.post(f"/admin/ot-requests/{ids[0]}/approve", headers=adm).status_code == 200
    assert client.post(f"/admin/ot-requests/{ids[1]}/approve", headers=adm).status_code == 409
    assert client.post(f"/admin/ot-requests/{ids[1]}/reject", headers=adm).status_code == 200


def test_ot_inside_work_hours_is_allowed_with_warning(client, auth):
    h = auth("u_me")
    assert "10:00~19:00" in ot(client, h, "2026-12-03", "13:00", "15:00").json()["warn"]
    assert ot(client, h, "2026-12-03", "19:00", "21:00").json()["warn"] == ""
    assert ot(client, h, "2026-11-28", "13:00", "15:00").json()["warn"] == ""    # 토요일


def test_past_leave_warns_and_other_year_is_shown(client, auth, ctx):
    h = auth("u_me")
    v = client.post("/leaves/preview", headers=h, json={"date": "2026-11-25", "type": "연차"}).json()
    assert "지난 날짜" in v["warn"]
    r = client.post("/leaves", headers=h, json={"date": "2026-11-25", "type": "연차"}).json()
    assert r["warn"] == v["warn"] and any("지난 날짜" in t for t in texts(ctx, "u_fm"))
    rows = client.get("/admin/leave-requests?start=2026-11-01&end=2026-11-30", headers=auth("u_fm")).json()["rows"]
    assert next(x for x in rows if x["id"] == r["id"])["past"] is True
    f = client.post("/leaves/preview", headers=h, json={"date": "2027-01-05", "type": "연차"}).json()
    assert f["warn"] == "" and f["summary"].startswith("2027년 1/5(화)")


def test_expense_second_same_item_remove_and_empty_close(client, auth):
    h, row = auth("u_me"), {"date": T, "label": "택시", "amt": 12800}
    a = client.post("/expenses", json=row, headers=h).json()
    assert client.post("/expenses", json=row, headers=h).json()["dup"] is True
    b = client.post("/expenses", json={**row, "again": True}, headers=h).json()
    assert b["id"] != a["id"]
    assert client.post("/expenses/months", json={"month": "2026-11"}, headers=h).status_code == 400
    assert client.delete(f"/expenses/{b['id']}", headers=auth("u_jh")).status_code == 404
    assert client.delete(f"/expenses/{b['id']}", headers=h).status_code == 200
    assert [x["id"] for x in client.get("/expenses", headers=h).json()["items"]] == [a["id"]]


def test_near_date():
    assert near_date(11, 25, T) == "2026-11-25" and near_date(12, 24, T) == "2026-12-24"
    assert near_date(3, 1, T) == "2027-03-01" and near_date(12, 30, "2027-01-05") == "2026-12-30"
    assert near_date(2, 30, T) is None and near_date(13, 1, T) is None


@pytest.mark.parametrize("text,cmd,args", [
    ("12/10 오후에 2시간만 보상휴가로 일찍 퇴근할게", "/보상휴가", "2026-12-10 2시간 일찍퇴근"),
    ("12월 11일 보상휴가로 1시간 반 늦게 출근할래", "/보상휴가", "2026-12-11 1.5시간 늦게출근"),
    ("12월 23일 오후부터 28일 오전까지 연차", "/연차", "2026-12-23 오후 ~ 2026-12-28 오전"),
    ("12월 8일 3시간 연장 신청, 사유는 배포 작업", "/연장", "2026-12-08 3 사유 배포 작업"),
    ("어제 2시간 야근한 거 연장 신청해줘", "/연장", "2026-11-26 2"),
    ("12/9 연장 1시간 30분", "/연장", "2026-12-09 1.5"),
    ("12월 10일 저녁 7시부터 10시까지 연장근무", "/연장", "2026-12-10 19:00~22:00"),
    ("오늘 저녁 7시부터 2시간 연장", "/연장", "19:00~21:00"),
])
def test_fallback_keeps_what_was_said(text, cmd, args):
    p = fallback.reply(text, T)["proposal"]
    assert p and (p["command"], p["args"]) == (cmd, args)
    assert guard.clean_proposal({"name": "propose_command", "input": p})["args"] == args


@pytest.mark.parametrize("text", ["12/17 연차 2시간만 쓸게", "12/10 오후 3시부터 보상휴가", "내일 오후 연차", "7시부터 10시까지 연장", "12월 8일 연장"])
def test_fallback_asks_instead_of_guessing(text):
    assert fallback.reply(text, T)["proposal"] is None


def test_followup_half_day_and_hours():
    h = [{"role": "user", "text": "반차 쓸래"}, {"role": "assistant", "text": "휴가 날짜를 알려 주세요."}]
    r = followup.resolve("12월 16일", h, T, [])
    h += [{"role": "user", "text": "12월 16일"}, {"role": "assistant", "text": r["reply"]}]
    assert followup.resolve("오후", h, T, [])["proposal"]["command"] == "/오후반차"
    h = [{"role": "user", "text": "보상휴가 2시간 쓸래"}, {"role": "assistant", "text": "휴가 날짜를 알려 주세요."}]
    assert followup.resolve("12월 16일", h, T, []) is None                       # 종일로 바꾸지 않는다


def _ask(client, h, text):
    r = client.post("/bot/stream", headers=h, json={"text": text, "history": []})
    assert r.status_code == 200, r.text
    return r.text


def test_fallback_answers_balance_and_refuses_holiday(client, auth):
    h = auth("u_me")
    a = _ask(client, h, "연차 얼마나 남았어?")
    assert "연차는 16일, 보상휴가는 10시간 남았습니다" in a and '"proposal"' not in a
    client.post("/leaves", headers=h, json={"date": "2026-12-02", "end": "2026-12-04", "type": "연차"})
    assert "승인 대기 중인 휴가가 1건" in _ask(client, h, "보상휴가 몇 시간 남았어?")
    w = _ask(client, h, "내일 연차 쓸게")                                    # 토요일
    assert "11월 28일(토)은 휴일" in w and '"proposal"' not in w
    assert '"proposal"' in _ask(client, h, "12/2 오후반차")


def test_fallback_punch_texts_do_not_ask_to_press_run():
    for t in ("어제 퇴근 못 찍었어", "출근할게", "외근 나갑니다"):
        r = fallback.reply(t, T)
        assert r["proposal"] and "[실행]" not in r["reply"]
