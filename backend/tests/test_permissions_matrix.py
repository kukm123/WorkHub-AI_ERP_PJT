"""역할(소유자·관리자·직원·비승인)별 엔드포인트 200·401·403 표 + 토큰 폐기."""
import pytest

ENDPOINTS = [
    # (메서드, 경로, 본문, {역할: 기대 상태})  - member=직원, admin=관리자, owner=소유자, pending=승인 대기
    ("GET", "/admin/users", None, {"member": 403, "admin": 200, "owner": 200, "pending": 403}),
    ("GET", "/admin/audit", None, {"member": 403, "admin": 200, "owner": 200, "pending": 403}),
    ("GET", "/admin/settings", None, {"member": 403, "admin": 200, "owner": 200, "pending": 403}),
    ("GET", "/admin/attendance/pending", None, {"member": 403, "admin": 200, "owner": 200, "pending": 403}),
    ("GET", "/admin/weeks?mon=2026-11-16", None, {"member": 403, "admin": 200, "owner": 200, "pending": 403}),
    ("PUT", "/admin/rules", {"thr": 40}, {"member": 403, "admin": 403, "owner": 200, "pending": 403}),
    ("POST", "/admin/sites", {"name": "신규", "lat": 37, "lng": 127, "r": 100}, {"member": 403, "admin": 403, "owner": 200, "pending": 403}),
    ("PATCH", "/admin/regimes/R1", {"brk": 60}, {"member": 403, "admin": 403, "owner": 200, "pending": 403}),
    ("POST", "/admin/holidays", {"d": "2026-12-30", "n": "휴일"}, {"member": 403, "admin": 200, "owner": 409, "pending": 403}),   # 관리자가 먼저 등록 → 소유자는 중복(권한은 통과)
    ("POST", "/admin/users/u_me/admin", {"on": True}, {"member": 403, "admin": 403, "owner": 200, "pending": 403}),
    ("GET", "/attendance/day", None, {"member": 200, "admin": 200, "owner": 200, "pending": 403}),
    ("GET", "/leaves/balance", None, {"member": 200, "admin": 200, "owner": 200, "pending": 403}),
    ("POST", "/auth/session", None, {"member": 200, "admin": 200, "owner": 200, "pending": 200}),
]
USER = {"member": "u_jh", "admin": "u_fm", "owner": "u_owner", "pending": "u_new1"}


@pytest.mark.parametrize("method,path,body,expect", ENDPOINTS)
def test_matrix(client, auth, method, path, body, expect):
    for role, want in expect.items():
        r = client.request(method, path, json=body, headers=auth(USER[role]))
        assert r.status_code == want, f"{role} {method} {path}: {r.status_code} {r.text}"


def test_no_or_bad_token_is_401(client):
    assert client.get("/attendance/day").status_code == 401
    assert client.get("/attendance/day", headers={"Authorization": "Bearer abc.def"}).status_code == 401
    assert client.get("/admin/users", headers={"Authorization": "Basic zzz"}).status_code == 401


def test_token_expires_and_tamper_detected(client, auth, ctx):
    h = auth("u_fm")
    tok = h["Authorization"][7:]
    body, sig = tok.split(".")
    bad = {"Authorization": f"Bearer {body}.{sig[:-2]}xx"}
    assert client.get("/admin/users", headers=bad).status_code == 401
    ctx.auth.ttl = -1
    expired = ctx.auth.issue(ctx.repo.get("users", "u_fm"))
    assert client.get("/admin/users", headers={"Authorization": "Bearer " + expired}).status_code == 401


def test_suspend_revokes_existing_token(client, auth):
    jh = auth("u_jh")
    assert client.get("/attendance/day", headers=jh).status_code == 200
    r = client.post("/admin/users/u_jh/suspend", json={"on": True}, headers=auth("u_owner"))
    assert r.status_code == 200
    assert client.get("/attendance/day", headers=jh).status_code == 401           # 기존 토큰 즉시 무효
    again = auth("u_jh")                                                           # 다시 로그인해도 정지 상태는 업무 차단
    assert client.get("/attendance/day", headers=again).status_code == 403
    client.post("/admin/users/u_jh/suspend", json={"on": False}, headers=auth("u_owner"))
    assert client.get("/attendance/day", headers=auth("u_jh")).status_code == 200


def test_role_change_revokes_token(client, auth):
    me = auth("u_me")
    assert client.get("/admin/users", headers=me).status_code == 403
    assert client.post("/admin/users/u_me/admin", json={"on": True}, headers=auth("u_owner")).status_code == 200
    assert client.get("/admin/users", headers=me).status_code == 401              # 권한 변경 시 토큰 폐기
    assert client.get("/admin/users", headers=auth("u_me")).status_code == 200    # 새 토큰은 관리자 권한
