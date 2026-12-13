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
    assert t["entries"][0]["place"] != "등록되지 않은 위치"                # 사업장 반경 안 → 사업장 이름
    assert t["entries"][1]["place"] == "등록되지 않은 위치"                # 등록 거래처 아님
    assert t["worked"] >= 150                                          # 09:00 출근 후 근무 중(지금 11:30까지)

    w = client.get("/attendance/report?scope=week", headers=fm).json()
    assert w["mon"] == "2026-11-23" and w["days"][-1]["day"] == "2026-11-27" and len(w["days"]) == 5   # 월~오늘
    fri = w["days"][-1]
    assert fri["dow"] == "금" and fri["t_in"] == "09:00" and fri["fields"] == ["등록되지 않은 위치"]
    assert w["worked"] == sum(d["net"] for d in w["days"])

    m = client.get("/attendance/report?scope=month", headers=fm).json()
    assert m["month"] == "2026-11" and [(p["from"], p["to"]) for p in m["parts"]] == [(1, 10), (11, 20), (21, 30)]
    assert m["parts"][2]["fields"] == ["등록되지 않은 위치"] and m["parts"][2]["last"] is True
    assert m["worked"] == sum(p["worked"] for p in m["parts"])


def test_report_scope_validated_and_own_only(client, auth):
    me = auth("u_me")
    assert client.get("/attendance/report?scope=year", headers=me).status_code == 400
    assert client.get("/attendance/report?scope=today").status_code == 401
