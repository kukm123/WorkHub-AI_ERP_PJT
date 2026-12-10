"""my AI 대화 동기화(v4.37): 본인만, 날짜별 rev, 충돌 시 id 병합, 10일 보관, 전체 삭제."""
M = lambda i, t="2026-11-27T09:00:00+09:00", text="x": {"id": i, "who": "me", "kind": "text", "text": text, "t": t}


def test_put_get_merge_and_privacy(client, auth):
    me, other, owner = auth("u_me"), auth("u_jh"), auth("u_owner")
    r = client.put("/me/chat/2026-11-27", json={"rev": 0, "msgs": [M("a"), {"id": "ty", "kind": "typing"}]}, headers=me).json()
    assert r["rev"] == 1 and [m["id"] for m in r["msgs"]] == ["a"]                 # 생각 중 표시는 저장하지 않음
    # 웹이 rev 1 기준으로 b 추가
    assert client.put("/me/chat/2026-11-27", json={"rev": 1, "msgs": [M("a"), M("b", "2026-11-27T09:01:00+09:00")]}, headers=me).json()["rev"] == 2
    # 휴대폰은 rev 1 을 보고 c 추가 → 충돌 → 병합(a, b, c 시간순)
    r = client.put("/me/chat/2026-11-27", json={"rev": 1, "msgs": [M("a"), M("c", "2026-11-27T09:02:00+09:00")]}, headers=me).json()
    assert r["merged"] and [m["id"] for m in r["msgs"]] == ["a", "b", "c"] and r["rev"] == 3
    # 최신 rev 로 보내면 그대로 바꿈(삭제 반영)
    r = client.put("/me/chat/2026-11-27", json={"rev": 3, "msgs": [M("a")]}, headers=me).json()
    assert not r["merged"] and [m["id"] for m in r["msgs"]] == ["a"]
    days = client.get("/me/chat", headers=me).json()
    assert [d["day"] for d in days] == ["2026-11-27"] and days[0]["rev"] == 4
    assert client.get("/me/chat", headers=other).json() == [] and client.get("/me/chat", headers=owner).json() == []   # 다른 사람·소유자도 못 봄


def test_retention_and_clear(client, auth, ctx):
    me = auth("u_me")
    assert client.put("/me/chat/2026-11-01", json={"msgs": [M("old")]}, headers=me).status_code == 400   # 10일보다 오래된 날
    ctx.repo.put("my_chat", "u_me_2026-11-10", {"id": "u_me_2026-11-10", "uid": "u_me", "day": "2026-11-10", "msgs": [M("o")], "rev": 1})
    client.put("/me/chat/2026-11-26", json={"msgs": [M("y")]}, headers=me)
    assert [d["day"] for d in client.get("/me/chat", headers=me).json()] == ["2026-11-26"]                # 지난 문서는 읽을 때 삭제
    assert ctx.repo.get("my_chat", "u_me_2026-11-10") is None
    assert client.delete("/me/chat", headers=me).status_code == 200
    assert client.get("/me/chat", headers=me).json() == []
