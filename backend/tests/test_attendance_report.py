"""v4.91 my AI 근무 기록 카드: GET /attendance/report?scope=today|week|month (본인 것만)."""
from conftest import BUSAN, HQ


def test_report_today_week_month(client, auth, ctx):
    fm = auth("u_fm")
    ctx.clock.set("2026-11-27T09:00:00+09:00")                    # 금요일
    assert client.post("/attendance/punch", headers=fm, json={"kind": "in", "samples": HQ}).status_code == 200
    ctx.clock.set("2026-11-27T11:30:00+09:00")
    assert client.post("/attendance/punch", headers=fm, json={"kind": "field", "samples": BUSAN}).status_code == 200

    t = client.get("/attendance/report?scope=today", headers=fm).json()
    assert t["date"] == "2026-11-27" and t["dow"] == "금" and t["open"] is True
    assert [(e["t"], e["kind_name"]) for e in t["entries"]] == [("09:00", "출근"), ("11:30", "외근")]
    assert t["entries"][0]["place"] != "미등록지"                # 사업장 반경 안 → 사업장 이름
    assert t["entries"][1]["place"] == "미등록지"                # 등록 거래처 아님
    assert t["worked"] == 150                                          # 근무 중: 실제로 흐른 09:00~11:30(외근일이라고 근로제도 구간 통째로 넣지 않음)
    assert t["entries"][1]["lat"] == BUSAN[0]["lat"] or t["entries"][1]["lat"] is not None          # 눌러서 지도용 좌표

    w = client.get("/attendance/report?scope=week", headers=fm).json()
    assert w["mon"] == "2026-11-23" and w["days"][-1]["day"] == "2026-11-27" and len(w["days"]) == 5   # 월~오늘
    fri = w["days"][-1]
    assert fri["dow"] == "금" and fri["t_in"] == "09:00" and fri["fields"] == ["미등록지"]
    assert w["worked"] == sum(d["net"] for d in w["days"]) and fri["net"] == 150

    m = client.get("/attendance/report?scope=month", headers=fm).json()
    assert m["month"] == "2026-11" and [(p["from"], p["to"]) for p in m["parts"]] == [(1, 10), (11, 20), (21, 30)]
    assert m["parts"][2]["fields"] == ["미등록지"] and m["parts"][2]["last"] is True
    assert m["worked"] == sum(p["worked"] for p in m["parts"])


def test_report_scope_validated_and_own_only(client, auth):
    me = auth("u_me")
    assert client.get("/attendance/report?scope=year", headers=me).status_code == 400
    assert client.get("/attendance/report?scope=today").status_code == 401


def _punch(client, h, t, kind, s=HQ):
    return client.post("/attendance/punch", headers=h, json={"kind": kind, "samples": s})


def test_report_past_periods_and_short_weeks(client, auth, ctx):
    """v4.94 지난주 · N월 마지막 주 · 지난달 · 소정 미달 주(앱 사용 전 주는 미달로 보지 않음)."""
    fm = auth("u_tl")                                               # 기록이 없던 사람
    ctx.clock.set("2026-11-16T09:00:00+09:00")                    # 첫 기록(월)
    assert _punch(client, fm, None, "in").status_code == 200
    ctx.clock.set("2026-11-16T18:00:00+09:00")
    assert _punch(client, fm, None, "out").status_code == 200
    ctx.clock.set("2026-11-27T09:00:00+09:00")                    # 오늘(금)

    w = client.get("/attendance/report?scope=week&off=-1", headers=fm).json()
    assert w["mon"] == "2026-11-16" and w["rel"] == -1 and w["before"] is False
    assert [d["dow"] for d in w["days"]] == list("월화수목금토일")    # v5.3 지난 주도 월~일 모두
    assert w["days"][5].get("empty") and w["days"][6].get("empty")    # 빈 주말은 기록 없음 표시(합계는 그대로)
    assert w["days"][0]["t_in"] == "09:00" and w["days"][0]["net"] > 0

    o = client.get("/attendance/report?scope=week&month=10&nth=last", headers=fm).json()
    assert o["mon"] == "2026-10-26" and o["before"] is True and o["first"] == "2026-11-16"
    assert client.get("/attendance/report?scope=week&month=11&nth=last", headers=fm).status_code == 400   # 11/30 주는 아직
    assert client.get("/attendance/report?scope=week&off=1", headers=fm).status_code == 400

    m = client.get("/attendance/report?scope=month&off=-1", headers=fm).json()
    assert m["month"] == "2026-10" and m["this"] is False and m["before"] is True and m["end"] == "2026-10-31"
    assert client.get("/attendance/report?scope=month&month=12", headers=fm).json()["month"] == "2025-12"   # 아직 안 온 달 → 작년

    s = client.get("/attendance/report?scope=short&weeks=4", headers=fm).json()
    assert [(x["mon"], x["status"]) for x in s["weeks"]] == [
        ("2026-11-02", "before"), ("2026-11-09", "before"), ("2026-11-16", "short"), ("2026-11-23", "current")]
    assert s["short"] == 1 and s["weeks"][2]["worked"] < s["weeks"][2]["sched"]
    s2 = client.get("/attendance/report?scope=short&since=11", headers=fm).json()
    assert s2["from"] == "2026-10-26" and s2["weeks"][-1]["status"] == "current"


def test_ai_week_lookup_live_and_no_record(client, auth, ctx):
    """v4.94 AI 조회도 카드와 같은 값: 근무 중인 오늘은 실제 경과, 첫 기록 이전 주는 no_record."""
    from app.services import my_info
    fm = auth("u_tl")
    ctx.clock.set("2026-11-27T09:00:00+09:00")
    assert _punch(client, fm, None, "in").status_code == 200
    ctx.clock.set("2026-11-27T10:30:00+09:00")
    assert _punch(client, fm, None, "field", BUSAN).status_code == 200
    user = next(u for u in ctx.repo.find("users") if u["id"] == "u_tl")
    user = {**user, "ai_share": True}
    r = my_info.lookup(ctx, user, {"topic": "week", "from": "2026-11-16", "to": "2026-11-27"}, None, "2026-11-27")
    assert r["first_record"] == "2026-11-27"
    assert "no_record" in r["weeks"][0]
    fri = r["weeks"][1]["days"][-1]
    assert fri["work"].startswith("1.5h") and r["weeks"][1]["worked"].startswith("1.5h")


def test_short_site_name():
    from app.services.attendance_report import short_site
    assert short_site("사업장_본사") == "본사" and short_site("판교 지사") == "판교 지사" and short_site("") == "사업장"
