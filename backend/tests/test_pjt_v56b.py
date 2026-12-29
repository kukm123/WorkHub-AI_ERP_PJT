"""v5.6b PJT 수행 창 대화: 말풍선 할일은 사람이 쓴 일반 글만, 최근 400개보다 앞선 대화 조회."""
from app.services import project_service as P

P1 = "p_demo1"


def _msgs(client, h):
    return client.get(f"/projects/{P1}", headers=h).json()["msgs"]


def test_msg_to_task_rejects_commands_and_bot(client, auth, ctx):
    me = auth("u_me")
    for text in ("/할일 화면 시안", "@에이전트 예산 알려줘"):
        m = ctx.repo.add("pjt_msgs", {"pid": P1, "th": "main", "who": "u_me", "kind": "text", "text": text, "t": "2026-11-27T09:00:00+09:00"}, prefix="pm_")
        r = client.post(f"/pjt-msgs/{m['id']}/task", headers=me)
        assert r.status_code == 400 and "할일로 만들 수 없습니다" in r.json()["error"]["message"], text
    for who in ("bot", "ai"):
        m = ctx.repo.add("pjt_msgs", {"pid": P1, "th": "main", "who": who, "kind": "text", "text": "안내 문장입니다", "t": "2026-11-27T09:00:00+09:00"}, prefix="pm_")
        assert client.post(f"/pjt-msgs/{m['id']}/task", headers=me).status_code == 400, who
    before = len(ctx.repo.find("tasks", where={"pid": P1}))
    m = ctx.repo.add("pjt_msgs", {"pid": P1, "th": "main", "who": "u_me", "kind": "text", "text": "로그 보관 기간 정리", "t": "2026-11-27T09:00:00+09:00"}, prefix="pm_")
    assert client.post(f"/pjt-msgs/{m['id']}/task", headers=me).status_code == 200            # 사람이 쓴 일반 글은 그대로 된다
    assert len(ctx.repo.find("tasks", where={"pid": P1})) == before + 1


def test_older_messages_beyond_limit(client, auth, ctx):
    me = auth("u_me")
    base = len(ctx.repo.find("pjt_msgs", where={"pid": P1}))
    for i in range(P.MSG_LIMIT + 30):
        ctx.repo.add("pjt_msgs", {"pid": P1, "th": "main", "who": "u_me", "kind": "text", "text": f"글 {i:03d}",
                                  "t": f"2026-11-28T{9 + i // 60:02d}:{i % 60:02d}:00+09:00"}, prefix="pm_")
    d = client.get(f"/projects/{P1}", headers=me).json()
    total = base + P.MSG_LIMIT + 30
    assert len(d["msgs"]) == P.MSG_LIMIT and d["msgs_older"] == total - P.MSG_LIMIT
    first = d["msgs"][0]
    r = client.get(f"/projects/{P1}/messages", params={"before": first["t"], "before_id": first["id"]}, headers=me).json()
    assert len(r["msgs"]) == total - P.MSG_LIMIT and not r["more"]
    assert all(m["t"] <= first["t"] for m in r["msgs"]) and first["id"] not in {m["id"] for m in r["msgs"]}
    seen = {m["id"] for m in r["msgs"]} | {m["id"] for m in d["msgs"]}
    assert len(seen) == total                                                                    # 빠지거나 겹친 글 없음
    r2 = client.get(f"/projects/{P1}/messages", params={"before": first["t"], "before_id": first["id"], "limit": 10}, headers=me).json()
    assert len(r2["msgs"]) == 10 and r2["more"] and r2["msgs"] == r["msgs"][-10:]
    assert client.get(f"/projects/{P1}/messages", params={"before": first["t"]}, headers={}).status_code == 401            # 로그인 없으면 막힘
