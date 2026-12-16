"""관리자 대시보드: 전사 관리자·소유자만, 근태·PJT·재고 실집계 + 매출/수주 더미."""


def test_dashboard_access_and_shape(client, auth):
    for uid, code in (("u_me", 403), ("u_tl", 403), ("u_fm", 200), ("u_owner", 200)):
        assert client.get("/admin/dashboard", headers=auth(uid)).status_code == code, uid
    d = client.get("/admin/dashboard", headers=auth("u_owner")).json()
    a = d["attendance"]
    assert a["date"] == "2026-11-27" and a["total"] == 5 and len(a["week"]) == 7
    assert a["present"] + a["leave"] + a["absent"] == a["total"] and a["ot_wait"] == 1
    p = d["pjt"]
    assert p["open"] == 2 and p["closed"] == 1 and {r["code"] for r in p["rows"]} >= {"PJT-2026-014", "PJT-2026-022"}
    erp = next(r for r in p["rows"] if r["code"] == "PJT-2026-014")
    assert erp["pct"] == 62 and erp["hot"] and erp["pending"] == 1
    assert d["sales"]["demo"] and len(d["sales"]["months"]) == 6 and d["sales"]["months"][-1]["month"] == "2026-11"
    assert d["stock"]["demo"] is False and d["stock"]["count"] == 0 and d["stock"]["low"] == 0 and d["stock"]["rows"] == []


def test_dashboard_attendance_uses_real_hours(client, auth):
    """근태 탭은 더미가 아니라 출퇴근으로 계산한 근무시간이다. 김서연 11월 기록 합은 79.8시간."""
    assert client.get("/admin/dashboard/attendance?month=2026-11&day=2026-11-27", headers=auth("u_me")).status_code == 403
    assert client.get("/admin/dashboard/attendance?month=2026-13&day=2026-11-27", headers=auth("u_owner")).status_code == 400
    d = client.get("/admin/dashboard/attendance?month=2026-11&day=2026-11-20", headers=auth("u_owner")).json()
    me = next(r for r in d["rows"] if r["name"] == "김서연")
    assert me["work"] == 79.8 and me["days"] == 10 and me["kind"] == "in" and me["org"] == "개발본부"
    assert me["avg"] == 8.0 and me["week_max"] == 47.5
    jh = next(r for r in d["rows"] if r["name"] == "박지훈")
    assert jh["kind"] == "field"
    hit = next(g for g in d["gps"] if g["name"] == "김서연")
    assert hit["pts"] and hit["pts"][0]["lat"] and hit["pts"][0]["t"] == "10:00"
    assert "차장" in d["ranks"] and d["workdays"] >= 20
