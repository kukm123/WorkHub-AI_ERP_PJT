"""재고: 바코드 하나당 품목 하나, 비슷한 이름은 확인 후에만 등록, 수량은 입고·불출의 합."""


def test_stock_register_move_and_dashboard(client, auth):
    me, owner = auth("u_me"), auth("u_owner")
    assert client.get("/stock", headers=auth("u_new1")).status_code == 403
    assert client.post("/stock/items", headers=me, json={"barcode": "", "name": "SSD"}).status_code == 400

    made = client.post("/stock/items", headers=me, json={"barcode": "*8801*", "name": "SSD 2TB", "unit": "개", "safety": 5}).json()
    assert made["qty"] == 0 and made["barcodes"] == ["8801"] and made["low"]

    again = client.post("/stock/items", headers=me, json={"barcode": "8801", "name": "다른 이름"})
    assert again.status_code == 409 and "SSD 2TB" in again.json()["error"]["message"]

    sim = client.post("/stock/items", headers=me, json={"barcode": "8809", "name": "SSD 1TB"})
    assert sim.status_code == 409 and sim.json()["error"]["code"] == "similar"
    other = client.post("/stock/items", headers=me, json={"barcode": "8809", "name": "SSD 1TB", "confirm": True}).json()
    assert other["name"] == "SSD 1TB" and other["qty"] == 0

    attached = client.post("/stock/items", headers=me, json={"mode": "attach", "item_id": made["id"], "barcode": "ab12", "name": "SSD 2TB"}).json()
    assert attached["barcodes"] == ["8801", "AB12"]

    inn = client.post("/stock/moves", headers=me, json={"kind": "in", "barcode": "ab12", "qty": 3}).json()
    assert inn["qty"] == 3 and inn["low"]
    by_name = client.post("/stock/moves", headers=me, json={"kind": "out", "name": "ssd  2tb", "qty": 1}).json()
    assert by_name["qty"] == 2
    short = client.post("/stock/moves", headers=me, json={"kind": "out", "barcode": "8801", "qty": 9})
    assert short.status_code == 422 and "2개" in short.json()["error"]["message"]
    assert client.post("/stock/moves", headers=me, json={"kind": "in", "barcode": "없는코드", "qty": 1}).status_code == 404

    hit = client.get("/stock/lookup", headers=me, params={"q": "8801"}).json()
    assert hit["match"] == "barcode" and hit["item"]["qty"] == 2
    near = client.get("/stock/lookup", headers=me, params={"q": "SSD"}).json()
    assert near["item"] is None and {s["name"] for s in near["similar"]} >= {"SSD 2TB", "SSD 1TB"}

    board = client.get("/admin/dashboard", headers=owner).json()["stock"]
    assert board["demo"] is False and board["count"] == 2 and board["low"] == 1
    assert board["month_in"] == 3 and board["month_out"] == 1
    row = next(r for r in board["rows"] if r["name"] == "SSD 2TB")
    assert row["qty"] == 2 and row["barcodes"] == ["8801", "AB12"]
