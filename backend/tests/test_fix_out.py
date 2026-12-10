"""퇴근 정정(v4.51): 지난 날 퇴근 누락·다음 날로 넘어간 퇴근 → 본인이 실제 퇴근 시각 입력 → 관리자 확인 대기 → 확정해야 근무시간 반영."""
from app.clock import Clock  # noqa: F401
from app.domain.dates import parse_dt


def _at(ctx, iso):
    ctx.clock.set(parse_dt(iso))


def _p(ctx, uid, iso, kind):
    return ctx.repo.add("punches", {"uid": uid, "t": iso, "kind": kind, "samples": [], "pos": None, "site": None, "site_name": "",
                                    "dist": None, "time_only": True, "status": "정상", "by": None, "reviewed": False}, prefix="p_")


def _row(client, h, day):
    w = client.get("/attendance/week", params={"mon": "2026-11-30"}, headers=h).json()
    return next(r for r in w["rows"] if r["day"] == day)


def test_open_from_yesterday_fix_then_admin_confirm(client, auth, ctx):
    h, adm = auth("u_me"), auth("u_fm")
    p_in = _p(ctx, "u_me", "2026-12-03T09:00:00+09:00", "in")
    _at(ctx, "2026-12-04T09:30:00+09:00")
    d = client.get("/attendance/day", headers=h).json()
    assert d["open"]["id"] == p_in["id"] and d["fix"]["in"]["id"] == p_in["id"] and d["fix"]["next"] is None
    # 형식·범위 검사
    assert client.post("/attendance/fix-out", headers=h, json={"in_id": p_in["id"], "date": "2026-12-03", "time": "8:00"}).status_code == 400
    assert client.post("/attendance/fix-out", headers=h, json={"in_id": p_in["id"], "date": "2026-12-03", "time": "08:00"}).status_code == 422
    assert client.post("/attendance/fix-out", headers=h, json={"in_id": p_in["id"], "date": "2026-12-05", "time": "18:00"}).status_code == 400
    assert client.post("/attendance/fix-out", headers=h, json={"in_id": "p_x", "date": "2026-12-03", "time": "18:00"}).status_code == 409
    r = client.post("/attendance/fix-out", headers=h, json={"in_id": p_in["id"], "date": "2026-12-03", "time": "18:00"})
    assert r.status_code == 200 and r.json()["status"] == "확인대기" and r.json()["fix"] is True
    assert client.post("/attendance/fix-out", headers=h, json={"in_id": p_in["id"], "date": "2026-12-03", "time": "18:00"}).status_code == 409   # 중복
    d = client.get("/attendance/day", headers=h).json()
    assert d["open"] is None and d["fix"] is None                       # 출근 가능
    row = _row(client, h, "2026-12-03")
    assert row["net"] == 0 and row["open"] is False                    # 확인 전에는 계산하지 않음
    assert client.post("/attendance/punch", headers=h, json={"kind": "in", "samples": []}).status_code == 200
    q = client.get("/admin/attendance/pending", headers=adm).json()["pending"]
    fx = next(p for p in q if p["fix"])
    assert fx["uid"] == "u_me" and fx["req_at"]
    _at(ctx, "2026-12-04T19:00:00+09:00")
    client.post("/attendance/punch", headers=h, json={"kind": "out", "samples": []})
    assert ctx.repo.get("punches", fx["id"])["status"] == "확인대기"   # 다음 기록이 생겨도 자동 승인하지 않음
    assert client.post(f"/admin/attendance/{fx['id']}/confirm", headers=adm).json()["status"] == "확정"
    assert _row(client, h, "2026-12-03")["net"] > 7 * 60              # 09:00~18:00 (휴게 차감)
    whats = [a["what"] for a in client.get("/admin/audit", headers=adm).json()]
    assert "퇴근 정정 요청" in whats and "퇴근 정정 확정" in whats


def test_overnight_out_can_be_fixed_and_old_out_ignored(client, auth, ctx):
    """어제 출근 → 오늘 퇴근(철야로 묶임) → 실제는 어제 17:00 퇴근: 정정 확정 후 어제는 출근~17:00, 오늘 아침 퇴근은 짝 없는 기록."""
    h, adm = auth("u_me"), auth("u_fm")
    p_in = _p(ctx, "u_me", "2026-12-03T10:15:00+09:00", "in")
    _p(ctx, "u_me", "2026-12-04T10:27:00+09:00", "out")
    _at(ctx, "2026-12-04T10:30:00+09:00")
    assert _row(client, h, "2026-12-03")["net"] > 20 * 60              # 철야로 계산된 상태
    tg = client.get("/attendance/fix-out", headers=h).json()["target"]
    assert tg["in"]["id"] == p_in["id"] and tg["next"]["kind"] == "out"
    assert client.post("/attendance/fix-out", headers=h, json={"in_id": p_in["id"], "date": "2026-12-04", "time": "10:40"}).status_code == 422   # 기존 퇴근 뒤
    r = client.post("/attendance/fix-out", headers=h, json={"in_id": p_in["id"], "date": "2026-12-03", "time": "17:00"})
    assert r.status_code == 200
    assert _row(client, h, "2026-12-03")["net"] == 0                   # 확인 전: 철야도, 정정분도 계산하지 않음
    fid = r.json()["id"]
    client.post(f"/admin/attendance/{fid}/confirm", headers=adm)
    r3 = _row(client, h, "2026-12-03")
    assert 5 * 60 <= r3["net"] <= 6 * 60 + 45 and r3["t_out"] == 17 * 60
    assert _row(client, h, "2026-12-04")["net"] == 0
    assert client.get("/attendance/fix-out", headers=h).json()["target"] is None


def test_same_day_out_is_not_fixable(client, auth, ctx):
    h = auth("u_me")
    _p(ctx, "u_me", "2026-12-03T09:00:00+09:00", "in")
    _p(ctx, "u_me", "2026-12-03T18:00:00+09:00", "out")
    _at(ctx, "2026-12-04T09:30:00+09:00")
    assert client.get("/attendance/fix-out", headers=h).json()["target"] is None


def test_rejected_fix_reopens(client, auth, ctx):
    h, adm = auth("u_me"), auth("u_fm")
    p_in = _p(ctx, "u_me", "2026-12-03T09:00:00+09:00", "in")
    _at(ctx, "2026-12-04T09:30:00+09:00")
    fid = client.post("/attendance/fix-out", headers=h, json={"in_id": p_in["id"], "date": "2026-12-03", "time": "18:00"}).json()["id"]
    client.post(f"/admin/attendance/{fid}/reject", headers=adm)
    d = client.get("/attendance/day", headers=h).json()
    assert d["open"]["id"] == p_in["id"] and d["fix"]["in"]["id"] == p_in["id"]   # 다시 정정 요청 가능


def test_fallback_and_guard_propose_fix():
    from app.agent.fallback import reply
    from app.agent.guard import clean_proposal
    r = reply("어제 오후 5시 퇴근처리하고, 퇴근 미처리. 지금 오늘 출근", "2026-12-06")
    assert r["proposal"]["command"] == "/퇴근정정"
    assert reply("퇴근", "2026-12-06")["proposal"]["command"] == "/퇴근"
    assert clean_proposal({"name": "propose_command", "input": {"command": "/퇴근정정", "args": "17:00", "summary": "x"}})["args"] == ""
