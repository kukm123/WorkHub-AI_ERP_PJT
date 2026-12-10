"""1:1 서버 메시징(v4.40): 당사자 두 사람만, 양쪽 대화방, 재전송 한 번만 저장, 안 읽은 수, 7일 보관·요약 카드, 실시간 알림(롱 폴링)."""
import threading
import time

from app import realtime
from tests.test_dm_summary import SumAI


def test_room_send_read_and_privacy(client, auth, ctx):
    me, jh, owner, fm = auth("u_me"), auth("u_jh"), auth("u_owner"), auth("u_fm")
    assert client.post("/dm/rooms", json={"peer": "u_me"}, headers=me).status_code == 404          # 자기 자신과는 못 함
    assert client.post("/dm/rooms", json={"peer": "nope"}, headers=me).status_code == 404
    r = client.post("/dm/rooms", json={"peer": "u_jh"}, headers=me).json()
    assert r["peerId"] == "u_jh" and r["label"]
    assert [x["peerId"] for x in client.get("/dm/rooms", headers=jh).json()] == ["u_me"]             # 상대 목록에도 생김
    m = client.post("/dm/u_jh/msgs", json={"mid": "m1abcd", "text": "내일 10시 회의 어때요?"}, headers=me).json()
    assert m["uid"] == "u_me" and m["t"] and m["sum"] is False
    again = client.post("/dm/u_jh/msgs", json={"mid": "m1abcd", "text": "내일 10시 회의 어때요?"}, headers=me).json()
    assert again["t"] == m["t"]                                                                         # 재전송은 한 번만
    room = client.get("/dm/rooms", headers=jh).json()[0]
    assert room["unread"] == 1 and room["last_t"] == m["t"]
    got = client.get("/dm/u_me", headers=jh).json()                                                     # 상대가 다른 기기에서 읽음
    assert [x["text"] for x in got["msgs"]] == ["내일 10시 회의 어때요?"] and got["sums"] == []
    assert client.get("/dm/rooms", headers=jh).json()[0]["unread"] == 0                                 # 읽으면 0
    client.post("/dm/u_me/msgs", json={"mid": "m2abcd", "text": "좋아요", "sheet": {"kind": "att", "rows": []}}, headers=jh)
    mine = client.get("/dm/u_jh", headers=me).json()["msgs"]
    assert [x["text"] for x in mine] == ["내일 10시 회의 어때요?", "좋아요"] and mine[1]["sheet"] == {"kind": "att", "rows": []}
    # 대화방이 없는 제3자·관리자·소유자는 못 읽고 못 보낸다
    for h in (owner, fm):
        assert client.get("/dm/u_jh", headers=h).status_code == 404
        assert client.post("/dm/u_jh/msgs", json={"mid": "x1abcd", "text": "끼어들기"}, headers=h).status_code == 404
    assert client.get("/dm/rooms", headers=owner).json() == []
    # 형식 검사
    assert client.post("/dm/u_jh/msgs", json={"mid": "bad id!", "text": "a"}, headers=me).status_code == 400
    assert client.post("/dm/u_jh/msgs", json={"mid": "m3abcd", "text": "  "}, headers=me).status_code == 400
    assert client.post("/dm/u_jh/msgs", json={"mid": "m3abcd", "text": "가" * 4001}, headers=me).status_code == 400
    assert not any("회의" in str(a) for a in ctx.repo.find("audit"))                                    # 감사 로그에 내용 없음


def test_retention_and_summary_card(client, auth, ctx):
    me, jh = auth("u_me"), auth("u_jh")
    client.post("/dm/rooms", json={"peer": "u_jh"}, headers=me)
    pair = "u_jh__u_me"
    ctx.repo.put("dm_msgs", pair + "__oldmsg", {"id": pair + "__oldmsg", "pair": pair, "mid": "oldmsg", "uid": "u_jh", "name": "박지훈",
                                                 "text": "오래된 말", "t": "2026-11-10T09:00:00+09:00", "day": "2026-11-10", "sum": False})
    ctx.repo.put("dm_sums", "s_old", {"id": "s_old", "pair": pair, "at": "2026-03-01T09:00:00+09:00", "count": 1, "speakers": [], "brief": "옛 요약"})
    client.post("/dm/u_jh/msgs", json={"mid": "n1abcd", "text": "자료 준비 부탁해요"}, headers=me)
    client.post("/dm/u_me/msgs", json={"mid": "n2abcd", "text": "네 가져갈게요"}, headers=jh)
    got = client.get("/dm/u_jh", headers=me).json()
    assert [x["text"] for x in got["msgs"]] == ["자료 준비 부탁해요", "네 가져갈게요"] and got["sums"] == []    # 7일·6개월 지난 것은 지움
    assert ctx.repo.get("dm_msgs", pair + "__oldmsg") is None and ctx.repo.get("dm_sums", "s_old") is None
    ai = SumAI({"speakers": [{"name": "김서연", "text": "자료 준비를 부탁했다."}, {"name": "박지훈", "text": "가져가겠다고 했다."}], "brief": "자료는 박지훈이 준비."})
    ctx.ai = ai
    r = client.post("/dm/u_jh/summary", headers=me)
    assert r.status_code == 200, r.text
    assert r.json()["sum"]["brief"] == "자료는 박지훈이 준비." and r.json()["sum"]["count"] == 2
    view = client.get("/dm/u_me", headers=jh).json()                                                     # 상대에게도 요약 카드
    assert len(view["sums"]) == 1 and all(m["sum"] for m in view["msgs"])                               # 원문은 7일 동안 남고 '요약됨'
    assert client.post("/dm/u_jh/summary", headers=me).status_code == 400                               # 새 대화 없음


def test_events_long_poll_wakes_on_change(client, auth):
    me, jh = auth("u_me"), auth("u_jh")
    v = client.get("/me/events", headers=jh).json()["v"]                                                 # v 없이 → 바로 현재 번호
    t0 = time.monotonic()
    assert client.get(f"/me/events?v={v}&t=0.3", headers=jh).json()["v"] == v                           # 변화 없으면 기다렸다가 같은 번호
    assert time.monotonic() - t0 >= 0.25
    out = {}

    def waiter():
        s = time.monotonic()
        out["v"] = client.get(f"/me/events?v={v}&t=10", headers=jh).json()["v"]
        out["dt"] = time.monotonic() - s
    th = threading.Thread(target=waiter)
    th.start()
    time.sleep(0.3)
    client.post("/dm/rooms", json={"peer": "u_jh"}, headers=me)                                          # 상대가 방을 만듦 → 깨어남
    th.join(5)
    assert out["v"] != v and out["dt"] < 3, out
    # my AI 대화 저장도 내 다른 기기를 깨운다
    v2 = realtime.version("u_me")
    client.put("/me/chat/2026-11-27", json={"rev": 0, "msgs": [{"id": "a", "t": "2026-11-27T09:00:00+09:00"}]}, headers=me)
    assert realtime.version("u_me") != v2
    assert client.get("/me/events").status_code == 401
