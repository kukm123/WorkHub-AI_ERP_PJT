"""v5.7a 기타비용(etc) 발주: 생성·승인 차감, 기타비용 행이 없거나 배정 0 인 프로젝트는 400(서버 오류 없음), 다른 항목은 그대로."""
from app.domain import budget as B

P1 = "p_demo1"          # 김서연(u_me) PM · 박지훈(u_jh) PL · 예전 4항목 결의(기타비용 행 없음)


def _with_etc(ctx, alloc=200_000):
    p = ctx.repo.get("projects", P1)
    rows = [r for r in p["budget"] if r["k"] != "etc"] + [{"k": "etc", "name": "기타비용", "pct": 0.1, "alloc": alloc}]
    ctx.repo.update("projects", P1, {"budget": rows})


def _order(client, h, cat, price=100_000, th="main", item="테스트"):
    return client.post(f"/projects/{P1}/orders", json={"item": item, "qty": 1, "price": price, "cat": cat, "th": th}, headers=h)


def _row(client, h, k):
    return next(r for r in client.get(f"/projects/{P1}", headers=h).json()["budget"] if r["k"] == k)


def test_etc_order_in_main_and_sub_thread_then_approve(client, auth, ctx):
    me = auth("u_me")
    _with_etc(ctx)
    ovh0 = _row(client, me, "ovh")["left"]
    ids = []
    for th in ("main", "t1"):
        r = _order(client, me, "etc", th=th)
        assert r.status_code == 200, r.text
        o = r.json()
        assert o["cat"] == "etc" and o["th"] == th
        ids.append(o["id"])
    msgs = client.get(f"/projects/{P1}", headers=me).json()["msgs"]
    assert sum(1 for m in msgs if m.get("card", {}).get("type") == "order" and m["card"]["id"] in ids) == 2      # 두 스레드 모두 발주서 카드
    r = client.post(f"/orders/{ids[0]}/approve", headers=me)
    assert r.status_code == 200, r.text
    etc = _row(client, me, "etc")
    assert etc["spent"] == 100_000 and etc["left"] == 100_000 and etc["name"] == "기타비용"
    assert _row(client, me, "ovh")["left"] == ovh0                                                          # 제경비는 그대로
    sysm = [m["text"] for m in client.get(f"/projects/{P1}", headers=me).json()["msgs"] if m["kind"] == "system"]
    assert any("기타비용 차감" in t and "100,000원" in t for t in sysm)
    big = _order(client, me, "etc", price=150_000).json()                                                   # 잔여 100,000 보다 큼
    r = client.post(f"/orders/{big['id']}/approve", headers=me)
    assert r.status_code == 422 and "잔여 예산" in r.json()["error"]["message"]


def test_other_items_still_work(client, auth, ctx):
    me = auth("u_me")
    _with_etc(ctx)
    for cat in ("ovh", "mat", "out"):
        assert _order(client, me, cat).status_code == 200, cat


def test_etc_without_row_or_zero_alloc_is_400(client, auth, ctx):
    me = auth("u_me")
    r = _order(client, me, "etc")                                                                           # 예전 4항목 결의: 기타비용 행 없음
    assert r.status_code == 400 and "기타비용 예산이 없습니다" in r.json()["error"]["message"]
    _with_etc(ctx, alloc=0)
    r = _order(client, me, "etc")
    assert r.status_code == 400 and "기타비용 예산이 없습니다" in r.json()["error"]["message"]
    assert _order(client, me, "xyz").status_code == 400


def test_old_order_without_row_approve_is_422_not_500(client, auth, ctx):
    me = auth("u_me")
    o = ctx.repo.add("orders", {"pid": P1, "th": "main", "item": "예전 발주", "qty": 1, "price": 1000, "amount": 1000, "cat": "etc", "plan": None,
                                "status": "요청", "by": "u_me", "t": "2026-11-27T09:00:00+09:00"}, prefix="od_")
    r = client.post(f"/orders/{o['id']}/approve", headers=me)
    assert r.status_code == 422 and "기타비용 예산이 없어" in r.json()["error"]["message"]


def test_purchase_plan_etc_name_no_keyerror():
    e = B.purchase_errors([{"item": "소모품", "qty": 1, "price": 500_000, "cat": "etc"}], {"etc": 100_000})
    assert e == ["기타비용 구매 계획 합계(500,000원)가 배정액(100,000원)보다 큽니다."]
    assert B.purchase_errors([{"item": "소모품", "qty": 1, "price": 50_000, "cat": "etc"}], {"etc": 100_000}) == []
