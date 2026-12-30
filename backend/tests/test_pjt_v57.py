"""v5.7 PJT 대화방(슬랙·디스코드 방식): 답글 스레드, 반응, 수정·삭제, 고정, 검색, 스레드 이름·주제·보관."""
P1 = "p_demo1"          # 김서연(u_me) PM · 박지훈(u_jh) PL


def _send(client, h, text, th="main"):
    r = client.post(f"/projects/{P1}/messages", json={"th": th, "text": text}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def _detail(client, h):
    return client.get(f"/projects/{P1}", headers=h).json()


def test_reply_thread_kept_out_of_flow(client, auth):
    me, jh = auth("u_me"), auth("u_jh")
    root = _send(client, me, "배포 체크리스트 검토 부탁드립니다")
    r1 = client.post(f"/pjt-msgs/{root['id']}/replies", json={"text": "DB 백업 항목 추가했어요"}, headers=jh).json()
    client.post(f"/pjt-msgs/{r1['id']}/replies", json={"text": "확인했습니다"}, headers=me)             # 답글의 답글 → 원글에
    also = client.post(f"/pjt-msgs/{root['id']}/replies", json={"text": "모두 확인 부탁드려요", "also": True}, headers=jh).json()
    d = _detail(client, me)
    ids = {m["id"] for m in d["msgs"]}
    p = next(m for m in d["msgs"] if m["id"] == root["id"])
    assert r1["id"] not in ids and also["id"] in ids                     # 답글은 흐름에서 빠지고, 채널에도 보낸 답글만 남음
    assert p["nre"] == 3 and p["re_who"] == ["u_me", "u_jh"] and p["re_t"] == also["t"]
    rs = client.get(f"/pjt-msgs/{r1['id']}/replies", headers=me).json()
    assert rs["parent"]["id"] == root["id"] and [x["text"] for x in rs["replies"]] == ["DB 백업 항목 추가했어요", "확인했습니다", "모두 확인 부탁드려요"]
    for bad in ("/할일 검토", "@에이전트 예산"):
        r = client.post(f"/pjt-msgs/{root['id']}/replies", json={"text": bad}, headers=me)
        assert r.status_code == 400 and "입력창" in r.json()["error"]["message"], bad
    sysm = next(m for m in d["msgs"] if m["kind"] == "system")
    assert client.post(f"/pjt-msgs/{sysm['id']}/replies", json={"text": "x"}, headers=me).status_code == 400


def test_react_toggle_and_names(client, auth):
    me, jh = auth("u_me"), auth("u_jh")
    m = _send(client, me, "오늘 회의 14시")
    client.post(f"/pjt-msgs/{m['id']}/react", json={"e": "👍"}, headers=me)
    x = client.post(f"/pjt-msgs/{m['id']}/react", json={"e": "👍"}, headers=jh).json()
    assert x["rx"] == {"👍": ["u_me", "u_jh"]} and x["u"]
    x = client.post(f"/pjt-msgs/{m['id']}/react", json={"e": "👍"}, headers=me).json()            # 다시 누르면 취소
    assert x["rx"] == {"👍": ["u_jh"]}
    x = client.post(f"/pjt-msgs/{m['id']}/react", json={"e": "👍"}, headers=jh).json()
    assert x["rx"] == {}
    assert client.post(f"/pjt-msgs/{m['id']}/react", json={"e": "💩"}, headers=me).status_code == 400
    assert "👍" in _detail(client, me)["reacts"]


def test_edit_delete_author_only(client, auth, ctx):
    me, jh = auth("u_me"), auth("u_jh")
    m = _send(client, me, "배포는 금요일")
    assert client.patch(f"/pjt-msgs/{m['id']}", json={"text": "남의 글 고치기"}, headers=jh).status_code == 403
    x = client.patch(f"/pjt-msgs/{m['id']}", json={"text": "배포는 다음 주 월요일"}, headers=me).json()
    assert x["text"] == "배포는 다음 주 월요일" and x["edited"]
    assert client.patch(f"/pjt-msgs/{m['id']}", json={"text": "/할일 바꿔치기"}, headers=me).status_code == 400
    cmd = _send(client, me, "/스레드 QA")
    assert client.delete(f"/pjt-msgs/{cmd['id']}", headers=me).status_code == 400                  # 명령 기록은 못 지움
    client.post(f"/pjt-msgs/{m['id']}/react", json={"e": "✅"}, headers=jh)
    rp = client.post(f"/pjt-msgs/{m['id']}/replies", json={"text": "네"}, headers=jh).json()
    assert client.delete(f"/pjt-msgs/{m['id']}", headers=jh).status_code == 403
    x = client.delete(f"/pjt-msgs/{m['id']}", headers=me).json()
    assert x["deleted"] and x["text"] == "" and x["rx"] == {}
    assert client.post(f"/pjt-msgs/{m['id']}/task", headers=me).status_code == 404                # 지운 글은 할일로 못 만듦
    assert len(client.get(f"/pjt-msgs/{m['id']}/replies", headers=me).json()["replies"]) == 1      # 답글은 남음
    client.delete(f"/pjt-msgs/{rp['id']}", headers=jh)
    assert ctx.repo.get("pjt_msgs", m["id"])["nre"] == 0


def test_pin_and_search(client, auth):
    me, jh = auth("u_me"), auth("u_jh")
    m = _send(client, me, "스테이징 주소는 stg.example.kr 입니다")
    x = client.post(f"/pjt-msgs/{m['id']}/pin", json={"on": True}, headers=jh).json()
    assert x["pin"]["by"] == "u_jh"
    d = _detail(client, me)
    assert any(s["kind"] == "system" and "고정" in s["text"] for s in d["msgs"])
    x = client.post(f"/pjt-msgs/{m['id']}/pin", json={"on": False}, headers=me).json()
    assert x["pin"] is None
    rp = client.post(f"/pjt-msgs/{m['id']}/replies", json={"text": "스테이징 계정은 따로 드릴게요"}, headers=jh).json()
    assert client.post(f"/pjt-msgs/{rp['id']}/pin", json={"on": True}, headers=me).status_code == 400
    r = client.get(f"/projects/{P1}/search", params={"q": "스테이징"}, headers=me).json()
    assert [h["id"] for h in r["hits"]][:2] == [rp["id"], m["id"]] and r["hits"][0]["re"] == m["id"]
    assert client.get(f"/projects/{P1}/search", params={"q": "박지훈"}, headers=me).json()["hits"]           # 보낸 사람 이름으로도
    assert client.get(f"/projects/{P1}/search", params={"q": " "}, headers=me).status_code == 400
    assert client.get(f"/projects/{P1}/search", params={"q": "x"}, headers={}).status_code == 401


def test_thread_rename_topic_archive(client, auth):
    me, jh = auth("u_me"), auth("u_jh")
    _send(client, jh, "/스레드 QA 일정")
    t = next(x for x in _detail(client, me)["project"]["threads"] if x["name"] == "QA 일정")
    assert t["by"] == "u_jh"
    x = client.patch(f"/projects/{P1}/threads/{t['id']}", json={"name": "QA·릴리스", "topic": "12월 릴리스 QA"}, headers=jh).json()   # 만든 사람
    assert x["name"] == "QA·릴리스" and x["topic"] == "12월 릴리스 QA"
    assert client.patch(f"/projects/{P1}/threads/t1", json={"name": "인프라"}, headers=jh).status_code == 403   # PL 은 남이 만든 스레드 못 바꿈
    assert client.patch(f"/projects/{P1}/threads/t1", json={"name": "QA·릴리스"}, headers=me).status_code == 409  # 같은 이름
    assert client.patch(f"/projects/{P1}/threads/main", json={"name": "공지"}, headers=me).status_code == 400
    assert client.patch(f"/projects/{P1}/threads/main", json={"topic": "공지는 여기"}, headers=me).json()["topic"] == "공지는 여기"
    assert client.patch(f"/projects/{P1}/threads/{t['id']}", json={"archived": True}, headers=me).json()["archived"]   # PM
    r = client.post(f"/projects/{P1}/messages", json={"th": t["id"], "text": "보관 뒤 글"}, headers=jh)
    assert r.status_code == 409 and "보관된 스레드" in r.json()["error"]["message"]
    msgs = _detail(client, me)["msgs"]
    assert any("이름을 바꿨습니다: QA 일정 → QA·릴리스" in m["text"] for m in msgs) and any("보관했습니다" in m["text"] for m in msgs)
    client.patch(f"/projects/{P1}/threads/{t['id']}", json={"archived": False}, headers=jh)
    assert client.post(f"/projects/{P1}/messages", json={"th": t["id"], "text": "다시 열림"}, headers=jh).status_code == 200
