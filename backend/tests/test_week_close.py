"""같은 주 두 번 마감해도 불변, 진행 중인 주 마감 거부(409), 마감 후 변경 차단."""


def close(client, h, uid, mon):
    return client.post(f"/admin/weeks/{uid}/close", params={"mon": mon}, headers=h)


def test_close_is_idempotent_and_accrues_comp(client, auth, ctx):
    h = auth("u_fm")
    r = close(client, h, "u_me", "2026-11-16")
    assert r.status_code == 200 and r.json()["created"] is True
    n = len(ctx.repo.find("comp_ledger"))
    r2 = close(client, h, "u_me", "2026-11-16")
    assert r2.status_code == 200 and r2.json()["created"] is False
    assert len(ctx.repo.find("comp_ledger")) == n                     # 중복 적립 없음
    accr = sorted((e["date"], e["hours"]) for e in ctx.repo.find("comp_ledger", {"uid": "u_me", "week": "2026-11-16"}))
    assert accr == [("2026-11-20", 7.5), ("2026-11-22", 4.5)]         # 합 12.0h
    bal = client.get("/leaves/balance", headers=auth("u_me")).json()
    assert bal["comp_balance"] == 22.0                                # 6 + 4(기존) + 12(적립)


def test_close_pay_mode_creates_payroll(client, auth):
    h = auth("u_fm")
    assert close(client, h, "u_fm", "2026-11-16").json()["created"] is True
    close(client, h, "u_fm", "2026-11-16")
    p = client.get("/admin/payroll", params={"month": "2026-11"}, headers=h).json()
    row = next(r for r in p["rows"] if r["uid"] == "u_fm")
    assert row["amount"] == 135000 and row["min"] is False


def test_cannot_close_running_week_or_non_monday(client, auth):
    h = auth("u_fm")
    r = close(client, h, "u_me", "2026-11-23")                        # 11/29(일)이 오늘(11/27)보다 뒤
    assert r.status_code == 409 and r.json()["error"]["code"] == "week_not_over"
    assert close(client, h, "u_me", "2026-11-24").status_code == 400
    assert client.post("/admin/weeks/close-all", params={"mon": "2026-11-23"}, headers=h).status_code == 409


def test_close_all_counts_and_is_stable(client, auth):
    h = auth("u_owner")
    r = client.post("/admin/weeks/close-all", params={"mon": "2026-11-16"}, headers=h)
    assert r.status_code == 200 and r.json()["closed"] == 5           # 활성 직원 5명
    assert client.post("/admin/weeks/close-all", params={"mon": "2026-11-16"}, headers=h).json()["closed"] == 0


def test_closed_week_blocks_leave_and_ot(client, auth):
    close(client, auth("u_fm"), "u_me", "2026-11-16")
    h = auth("u_me")
    r = client.post("/leaves", headers=h, json={"date": "2026-11-18", "type": "연차", "hours": 8})
    assert r.status_code == 409 and r.json()["error"]["code"] == "week_closed"
    r = client.post("/ot-requests", headers=h, json={"date": "2026-11-18", "start": "19:00", "end": "21:00", "reason": "야근"})
    assert r.status_code == 409


def _pending_leave(client, auth, ctx, day="2026-11-18"):
    r = client.post("/leaves", headers=auth("u_me"), json={"date": day, "type": "연차", "hours": 8})
    assert r.status_code == 200, r.text
    return next(l for l in ctx.repo.find("leaves", {"uid": "u_me"}) if l["date"] == day and l.get("status") == "대기")


def test_pending_request_blocks_close_and_shows_in_overview(client, auth, ctx):
    """v4.97 승인 대기 건이 남은 주는 마감하지 않는다(마감 뒤에는 처리할 수 없게 되므로)."""
    _pending_leave(client, auth, ctx)
    h = auth("u_fm")
    me = next(r for r in client.get("/admin/weeks", params={"mon": "2026-11-16"}, headers=h).json()["rows"] if r["uid"] == "u_me")
    assert me["pending"] == {"leaves": 1, "ot": 0}
    r = close(client, h, "u_me", "2026-11-16")
    assert r.status_code == 409 and r.json()["error"]["code"] == "pending_requests"


def test_close_all_skips_users_with_pending(client, auth, ctx):
    _pending_leave(client, auth, ctx)
    r = client.post("/admin/weeks/close-all", params={"mon": "2026-11-16"}, headers=auth("u_owner")).json()
    assert r["closed"] == 4 and len(r["skipped"]) == 1


def test_closed_week_pending_can_be_rejected_not_approved(client, auth, ctx):
    """예전 데이터처럼 마감된 주에 대기 건이 남았으면 반려만 된다(승인은 마감 숫자를 바꾼다)."""
    l = _pending_leave(client, auth, ctx)
    h = auth("u_fm")
    ctx.repo.update("leaves", l["id"], {"status": "임시"})            # 마감을 통과시키려 잠시 숨긴다
    assert close(client, h, "u_me", "2026-11-16").status_code == 200
    ctx.repo.update("leaves", l["id"], {"status": "대기"})
    r = client.post(f"/admin/leaves/{l['id']}/approve", headers=h)
    assert r.status_code == 409 and r.json()["error"]["code"] == "week_closed"
    r = client.post(f"/admin/leaves/{l['id']}/reject", headers=h)
    assert r.status_code == 200 and r.json()["status"] == "반려"


def test_overview_lists_active_users_with_closed_flag(client, auth):
    h = auth("u_fm")
    close(client, h, "u_me", "2026-11-16")
    o = client.get("/admin/weeks", params={"mon": "2026-11-16"}, headers=h).json()
    assert o["closable"] is True and len(o["rows"]) == 5
    me = next(r for r in o["rows"] if r["uid"] == "u_me")
    assert me["closed"] and me["ot_min"] == 450
    assert next(r for r in o["rows"] if r["uid"] == "u_jh")["closed"] is None
