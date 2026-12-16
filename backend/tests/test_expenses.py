"""경비는 서버 컬렉션 expenses. 문서 번호는 YYMMDD_이메일아이디_####. 본인만 본다."""


def test_expense_saved_on_server_and_private(client, auth):
    me, jh = auth("u_me"), auth("u_jh")
    assert client.get("/expenses", headers=auth("u_new1")).status_code == 403
    empty = client.get("/expenses", headers=me)
    assert empty.status_code == 200 and empty.json() == {"items": [], "months": {}}
    bad = client.post("/expenses", json={"date": "2026-11-27", "label": "", "amt": 0}, headers=me)
    assert bad.status_code == 400
    made = client.post("/expenses", json={"date": "2026-11-27", "label": "택시", "amt": 12800, "receipt": ""}, headers=me)
    assert made.status_code == 200
    row = made.json()
    assert row["id"] == "261127_seoyeon.kim_0001"
    assert row["date"] == "2026-11-27" and row["amt"] == 12800 and row["on"] is False
    again = client.post("/expenses", json={"date": "2026-11-27", "label": "택시", "amt": 12800}, headers=me)
    assert again.json()["id"] == row["id"]
    checked = client.patch(f"/expenses/{row['id']}", json={"on": True}, headers=me)
    assert checked.status_code == 200 and checked.json()["on"] is True
    assert client.patch(f"/expenses/{row['id']}", json={"on": False}, headers=jh).status_code == 404
    closed = client.post("/expenses/months", json={"month": "2026-11"}, headers=me)
    assert closed.json() == {"month": "2026-11", "closed": True}
    assert client.post("/expenses/months", json={"month": "2026-11"}, headers=me).json()["closed"] is True
    board = client.get("/expenses", headers=me).json()
    assert board["months"] == {"2026-11": True} and board["items"][0]["on"] is True
    assert client.get("/expenses", headers=jh).json()["items"] == []
    brought = client.post("/expenses/import", json={
        "items": [{"date": "2026-11-03", "label": "커피", "amt": 4500, "on": True},
                  {"date": "2026-11-27", "label": "택시", "amt": 12800}],
        "months": ["2026-10"],
    }, headers=me).json()
    labels = [x["label"] for x in brought["items"]]
    assert labels == ["커피", "택시"] and brought["months"]["2026-10"] is True
    coffee = next(x for x in brought["items"] if x["label"] == "커피")
    assert coffee["id"] == "261127_seoyeon.kim_0003" and coffee["on"] is True
