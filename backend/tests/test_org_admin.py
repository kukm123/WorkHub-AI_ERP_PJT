"""조직 관리자(org_admin): 지정된 본부·팀·파트(하위 포함) 직원만 다루고, 전사 설정·관리자 지정 등은 못 한다."""


def ot(client, h, date="2026-12-01"):
    return client.post("/ot-requests", headers=h, json={"date": date, "start": "19:00", "end": "21:00", "reason": "야근"}).json()["id"]


def test_org_admin_sees_and_approves_only_own_org(client, auth):
    tl, me, jh, fm = auth("u_tl"), auth("u_me"), auth("u_jh"), auth("u_fm")
    inside = ot(client, me)                                   # 김서연: 백엔드파트(o4) ⊂ 개발1팀(o2)
    outside = ot(client, fm, "2026-12-02")                    # 오지원: 재무팀(o7) → 담당 밖
    ids = [r["id"] for r in client.get("/admin/attendance/pending", headers=tl).json()["ot_requests"]]
    assert inside in ids and outside not in ids
    assert client.post(f"/admin/ot-requests/{outside}/approve", headers=tl).status_code == 403
    assert client.post(f"/admin/ot-requests/{inside}/approve", headers=tl).json()["status"] == "승인"
    names = {u["name"] for u in client.get("/admin/users", headers=tl).json()}
    assert "김서연" in names and "박지훈" in names and "오지원" not in names and "한대표" not in names
    assert {r["name"] for r in client.get("/admin/weeks", params={"mon": "2026-11-16"}, headers=tl).json()["rows"]} == {"이한솔", "김서연", "박지훈"}
    assert client.post("/admin/weeks/u_fm/close", params={"mon": "2026-11-16"}, headers=tl).status_code == 403
    assert client.post("/admin/weeks/u_me/close", params={"mon": "2026-11-16"}, headers=tl).status_code == 200
    assert client.post("/admin/weeks/close-all", params={"mon": "2026-11-16"}, headers=tl).json()["closed"] == 2     # 담당 직원 중 아직 안 닫힌 2명
    assert {r["name"] for r in client.get("/admin/leave-status", headers=tl).json()["rows"]} == {"이한솔", "김서연", "박지훈"}


def test_org_admin_cannot_use_company_wide_features(client, auth):
    tl = auth("u_tl")
    assert client.get("/admin/settings", headers=tl).status_code == 200            # 조직 목록 등 조회는 가능
    assert client.get("/admin/payroll", headers=tl).json()["rows"] == [] and {r["name"] for r in client.get("/admin/leave-balances", headers=tl).json()["rows"]} == {"이한솔", "김서연", "박지훈"}
    for method, path, body in (("patch", "/admin/regimes/R1", {"brk": 30}), ("post", "/admin/orgs", {"kind": "본부", "name": "x"}),
                               ("get", "/admin/audit", None), ("post", "/admin/users/u_me/admin", {"on": True}),
                               ("post", "/admin/users/u_new1/approve", {"hr": {}}), ("post", "/admin/users/u_me/suspend", {"on": True}),
                               ("put", "/admin/leave-rules", {"advanceMax": 3}), ("post", "/admin/leave-ledger/adjust", {"uid": "u_me", "days": 1, "reason": "테스트"})):
        r = getattr(client, method)(path, headers=tl, **({"json": body} if body is not None else {}))
        assert r.status_code == 403, (path, r.status_code)


def test_owner_grants_org_admin_and_global_admin(client, auth):
    own = auth("u_owner")
    assert client.post("/admin/users/u_me/admin", json={"on": True, "level": "org"}, headers=own).status_code == 400          # 담당 조직 필수
    assert client.post("/admin/users/u_me/admin", json={"on": True, "level": "org", "orgs": ["zzz"]}, headers=own).status_code == 400
    r = client.post("/admin/users/u_me/admin", json={"on": True, "level": "org", "orgs": ["o4"]}, headers=own).json()
    assert r["role"] == "org_admin" and r["scope"] == ["o4"]
    assert client.get("/admin/attendance/pending", headers=auth("u_me")).status_code == 200      # 새 토큰(재로그인) 기준
    assert {u["name"] for u in client.get("/admin/users", headers=auth("u_me")).json()} == {"김서연"}                    # 백엔드파트 소속만
    assert client.post("/admin/users/u_me/admin", json={"on": True, "level": "admin"}, headers=own).json()["role"] == "admin"
    assert client.post("/admin/users/u_me/admin", json={"on": False}, headers=own).json()["role"] == "member"
    assert client.post("/admin/users/u_tl/admin", json={"on": True, "level": "org", "orgs": ["o2"]}, headers=auth("u_fm")).status_code == 403   # 소유자만 지정
