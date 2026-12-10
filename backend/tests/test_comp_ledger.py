"""선입선출, 37개월차 소멸 경계, 잔여 부족 거부."""
import pytest

from app.domain import comp_ledger as cl


def acc(i, d, h):
    return {"kind": "accrue", "id": i, "date": d, "hours": h}


def test_expire_boundary_is_month_37():
    assert cl.expire_of("2023-09-04", 37) == "2026-09-04"
    ev = [acc("a", "2023-09-04", 5)]
    assert cl.balance(ev, "2026-09-03", 37) == 5       # 36개월 + 소멸 전날까지 사용 가능
    assert cl.balance(ev, "2026-09-04", 37) == 0       # 소멸일부터 제외


def test_fifo_plan_and_insufficient():
    ev = [acc("a", "2024-01-01", 5), acc("b", "2024-03-01", 6)]
    assert cl.plan_use(ev, 7, "2026-01-01", 37) == [("a", 5), ("b", 2)]
    ev.append({"kind": "use", "lot": "a", "date": "2026-01-01", "hours": 5})
    assert cl.balance(ev, "2026-01-02", 37) == 6
    with pytest.raises(ValueError):
        cl.plan_use(ev, 7, "2026-01-02", 37)


def test_expired_lot_skipped_by_fifo():
    ev = [acc("old", "2023-01-01", 5), acc("new", "2025-01-01", 5)]
    assert cl.plan_use(ev, 4, "2026-12-01", 37) == [("new", 4)]


def test_month_end_clamp():
    from app.domain.dates import add_months
    assert add_months("2024-01-31", 1) == "2024-02-29"


# ---- API ----
def test_leave_uses_comp_fifo_then_rejects_when_short(client, auth, ctx):
    h = auth("u_me")
    bal = client.get("/leaves/balance", headers=h).json()
    assert bal["comp_balance"] == 10 and bal["annual_left"] == 16      # 2023-09 적립분은 이미 소멸
    r = client.post("/leaves", headers=h, json={"date": "2026-12-01", "type": "보상휴가", "hours": 8})
    assert r.status_code == 200 and r.json()["status"] == "대기"
    assert client.get("/leaves/balance", headers=h).json()["comp_balance"] == 10
    r2 = client.post("/leaves", headers=h, json={"date": "2026-12-02", "type": "보상휴가", "hours": 8})
    assert r2.status_code == 422 and r2.json()["error"]["code"] == "insufficient_comp"
    assert client.post(f"/admin/leaves/{r.json()['id']}/approve", headers=auth("u_fm")).status_code == 200
    bal = client.get("/leaves/balance", headers=h).json()
    assert bal["comp_balance"] == 2
    uses = ctx.repo.find("comp_ledger", {"uid": "u_me", "kind": "use"})
    assert sorted(u["hours"] for u in uses) == [2, 6]                  # 2024-03 6h 전부 + 2024-12 2h


def test_leave_annual_and_duplicates(client, auth):
    h = auth("u_me")
    r = client.post("/leaves", headers=h, json={"date": "2026-12-03", "type": "연차", "hours": 4, "half": "pm"})
    assert r.status_code == 200 and r.json()["status"] == "대기"
    assert client.get("/leaves/balance", headers=h).json()["annual_left"] == 16
    assert client.post(f"/admin/leaves/{r.json()['id']}/approve", headers=auth("u_fm")).status_code == 200
    assert client.get("/leaves/balance", headers=h).json()["annual_left"] == 15.5
    r = client.post("/leaves", headers=h, json={"date": "2026-12-03", "type": "연차", "hours": 4, "half": "pm"})
    assert r.status_code == 409
    assert client.post("/leaves", headers=h, json={"date": "2026-12-04", "type": "병가", "hours": 8}).status_code == 400
    assert client.post("/leaves", headers=h, json={"date": "2026-12-04", "type": "연차", "hours": 3}).status_code == 400
