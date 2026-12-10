"""관리자 대시보드: 전사 관리자·소유자만, 근태·PJT 실집계 + 매출/수주·재고 더미."""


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
    assert d["stock"]["demo"] and d["stock"]["low"] == 2
