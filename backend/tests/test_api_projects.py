"""PJT수행: 조회 권한, 명령(/할일 /발주 /스레드 /단계), 발주 승인·예산 차감·80% 경고, 단계 게이트, @에이전트 제안, 읽기 전용."""
P1, P2, P0 = "p_demo1", "p_demo2", "p_demo0"


def send(client, h, pid, text, th="main"):
    r = client.post(f"/projects/{pid}/messages", json={"th": th, "text": text}, headers=h)
    assert r.status_code == 200, r.text
    return client.get(f"/projects/{pid}", headers=h).json()


def last(d, n=1):
    return d["msgs"][-n:]


def test_list_and_view_scope(client, auth):
    me, tl, owner = auth("u_me"), auth("u_tl"), auth("u_owner")
    mine = {p["id"]: p for p in client.get("/projects", headers=me).json()}
    assert set(mine) == {P1, P2, P0}
    assert mine[P1]["my_role"] == "PM" and mine[P2]["my_role"] == "PL" and mine[P0]["closed"]
    assert mine[P1]["phase"] == "개발"
    assert P0 not in {p["id"] for p in client.get("/projects", headers=tl).json()}
    assert client.get(f"/projects/{P0}", headers=tl).status_code == 403          # 투입 인력이 아니면 못 봄
    d = client.get(f"/projects/{P1}", headers=owner).json()                      # v4.67 수퍼관리자(소유자): 투입되지 않아도 PM 권한(단독 점검)
    assert not d["readonly"] and d["my_role"] == "PM" and d["super"] and d["can_chat"]
    d = send(client, owner, P1, "진행 상황 공유 부탁드립니다")
    assert last(d)[0]["who"] == "u_owner"
    d = send(client, owner, P1, "/할일 보고서 정리")
    assert any(t["title"] == "보고서 정리" for t in d["tasks"])
    assert client.post(f"/projects/{P1}/tasks", json={"title": "x"}, headers=owner).status_code == 200    # v4.67 수퍼관리자 단독 처리
    assert client.post(f"/projects/{P0}/messages", json={"text": "안녕"}, headers=owner).status_code == 409   # 완료 PJT 는 불가
    assert not client.get(f"/projects/{P0}", headers=owner).json()["can_chat"]
    d = client.get(f"/projects/{P1}", headers=me).json()
    assert d["total"]["alloc"] == 480_000_000 and d["total"]["spent"] == 297_000_000
    assert d["mm"] > 0 and {r["name"] for r in d["roster"]} >= {"김서연", "박지훈"}


def test_task_command_and_status(client, auth):
    me, jh = auth("u_me"), auth("u_jh")
    d = send(client, me, P1, "/할일 @박지훈 배포 체크리스트 작성 ~12/20")
    t = next(x for x in d["tasks"] if x["title"] == "배포 체크리스트 작성")
    assert t["asg"] == "u_jh" and t["due"] == "2026-12-20" and t["status"] == "todo"
    assert last(d)[0]["card"] == {"type": "task", "id": t["id"], "from": ""}
    d = send(client, me, P1, "/할일 @홍길동 무언가")
    assert "투입 인력이 아닙니다" in last(d)[0]["text"]
    d = send(client, me, P1, "/할일 무언가 ~언젠가")
    assert "마감일 형식" in last(d)[0]["text"]
    r = client.patch(f"/tasks/{t['id']}", json={"status": "doing"}, headers=jh)          # 담당자 본인
    assert r.status_code == 200 and r.json()["status"] == "doing"
    assert client.patch(f"/tasks/{t['id']}", json={"status": "zzz"}, headers=jh).status_code == 400
    r = client.patch(f"/tasks/{t['id']}", json={"asg": "u_owner"}, headers=me)
    assert r.status_code == 400                                                           # 투입 인력 아님


def test_purchase_role_cannot_create_task(client, auth):
    fm = auth("u_fm")       # P1 '구매 담당' → 구매 그룹(pjt 읽기)
    d = send(client, fm, P1, "/할일 화면 시안")
    assert "제안 권한이 필요" in last(d)[0]["text"]
    assert not any(t["title"] == "화면 시안" for t in d["tasks"])


def test_msg_to_task(client, auth):
    me = auth("u_me")
    d = send(client, me, P1, "캐시 만료 정책 정리 필요")
    mid = last(d)[0]["id"]
    r = client.post(f"/pjt-msgs/{mid}/task", headers=me)
    assert r.status_code == 200 and r.json()["title"] == "캐시 만료 정책 정리 필요"
    assert client.post(f"/pjt-msgs/{mid}/task", headers=me).status_code == 400            # 두 번은 안 됨


def test_order_flow_budget_and_warn(client, auth, ctx):
    me, jh = auth("u_me"), auth("u_jh")
    d = send(client, jh, P1, "/발주 스토리지 2 20,000,000")
    o = next(x for x in d["orders"] if x["item"] == "스토리지")
    assert o["amount"] == 40_000_000 and o["cat"] == "mat" and o["status"] == "요청"
    assert client.post(f"/orders/{o['id']}/approve", headers=jh).status_code == 403        # PL 은 승인 불가
    r = client.post(f"/orders/{o['id']}/approve", headers=me)
    assert r.status_code == 200 and r.json()["status"] == "승인완료"
    d = client.get(f"/projects/{P1}", headers=me).json()
    mat = next(b for b in d["budget"] if b["k"] == "mat")
    assert mat["spent"] == 71_000_000 and mat["left"] == 9_000_000
    texts = [m["text"] for m in d["msgs"] if m["kind"] == "system"]
    assert any("재료/장비비 소진율 89%" in t for t in texts)                                   # 80% 처음 넘을 때 경고
    led = ctx.repo.find("budget_ledger", where={"pid": P1, "ref": o["id"]})
    assert len(led) == 1 and led[0]["amount"] == 40_000_000
    assert client.post(f"/orders/{o['id']}/approve", headers=me).status_code == 409        # 중복 승인
    # 잔여 부족
    big = client.post(f"/projects/{P1}/orders", json={"item": "고가 장비", "qty": 1, "price": 10_000_000}, headers=jh).json()
    r = client.post(f"/orders/{big['id']}/approve", headers=me)
    assert r.status_code == 422 and r.json()["error"]["code"] == "budget_short"
    assert client.get(f"/projects/{P1}", headers=me).json()["orders"][-1]["status"] == "요청"
    assert client.post(f"/orders/{big['id']}/reject", headers=me).json()["status"] == "반려"
    assert client.post(f"/orders/{o['id']}/receive", headers=jh).json()["status"] == "입고완료"
    assert any(a["what"] == "발주 승인·예산 차감" for a in ctx.repo.find("audit"))
    # v4.81 마일스톤: 승인·경고·입고 줄은 그 발주 카드를 가리킨다(화면은 카드 안 진행 기록으로)
    d = client.get(f"/projects/{P1}", headers=me).json()
    refs = [(m["text"].split(" · ")[0], m.get("ref")) for m in d["msgs"] if m["kind"] == "system" and m.get("ref", {}).get("id") == o["id"]]
    assert [r[0] for r in refs] == ["발주 승인", "예산 경고", "입고 완료"] and all(r[1]["type"] == "order" for r in refs)
    assert any(m.get("ref") == {"type": "order", "id": big["id"]} and m["text"].startswith("발주 반려") for m in d["msgs"])
    tk = client.post(f"/projects/{P1}/tasks", json={"title": "마일스톤 확인"}, headers=me).json()
    client.patch(f"/tasks/{tk['id']}", json={"status": "doing"}, headers=me)
    d = client.get(f"/projects/{P1}", headers=me).json()
    assert d["msgs"][-1]["ref"] == {"type": "task", "id": tk["id"]} and "진행중" in d["msgs"][-1]["text"]


def test_thread_and_gate(client, auth, ctx):
    me, jh = auth("u_me"), auth("u_jh")
    d = send(client, jh, P1, "/스레드 QA 논의")
    th = next(t for t in d["project"]["threads"] if t["name"] == "QA 논의")
    d = send(client, jh, P1, "/단계", th["id"])
    g = d["gates"][-1]
    assert g["status"] == "대기" and g["from"] == "개발" and g["to"] == "테스트" and g["th"] == th["id"]
    assert any(not i["ok"] for i in g["items"])
    assert client.post(f"/projects/{P1}/gate", json={}, headers=jh).status_code == 409         # 대기 중 중복
    assert client.post(f"/gates/{g['id']}/decide", json={"ok": True}, headers=jh).status_code == 403
    r = client.post(f"/gates/{g['id']}/decide", json={"ok": True}, headers=me)
    assert r.status_code == 200 and r.json()["status"] == "승인" and r.json()["carry"]
    d = client.get(f"/projects/{P1}", headers=me).json()
    assert [p["status"] for p in d["project"]["phases"]] == ["완료", "완료", "완료", "진행", "예정"]
    assert any(a["what"] == "PJT 단계 전환" for a in ctx.repo.find("audit"))


def test_agent_read_and_proposal(client, auth):
    me, jh = auth("u_me"), auth("u_jh")
    d = send(client, me, P1, "@에이전트 예산 소진 현황 알려줘")
    c = last(d)[0]
    assert c["who"] == "ai" and c["card"]["type"] == "agent" and c["card"]["results"][0]["title"] == "예산 소진 현황"
    assert "62%" in c["card"]["results"][0]["lines"][0]
    d = send(client, jh, P1, "@에이전트 로그 수집기 점검 할일 등록해줘 ~12/10")
    pr = d["proposals"][-1]
    assert pr["status"] == "대기" and pr["payload"]["title"] == "로그 수집기 점검" and pr["payload"]["due"] == "2026-12-10"
    n = len(d["tasks"])
    assert client.post(f"/proposals/{pr['id']}/decide", json={"ok": True}, headers=jh).status_code == 403
    r = client.post(f"/proposals/{pr['id']}/decide", json={"ok": True}, headers=me)
    assert r.status_code == 200 and r.json()["status"] == "실행됨"
    assert len(client.get(f"/projects/{P1}", headers=me).json()["tasks"]) == n + 1
    tl = auth("u_tl")                                              # P2 'UX 디자인' → 구성원 그룹: 전자결재 차단
    d = send(client, tl, P2, "@에이전트 결재 현황 알려줘")
    assert "권한 차단" in last(d)[0]["text"]


def test_closed_project_is_readonly(client, auth):
    me = auth("u_me")
    r = client.post(f"/projects/{P0}/messages", json={"text": "hello"}, headers=me)
    assert r.status_code == 409 and r.json()["error"]["code"] == "project_closed"
    d = client.get(f"/projects/{P0}", headers=me).json()
    assert d["readonly"] and d["project"]["settle"]["returned"] == 20_000_000


def test_perm_change_by_pm(client, auth, ctx):
    me, jh = auth("u_me"), auth("u_jh")
    assert client.put(f"/projects/{P1}/perms", json={"role": "PL", "srv": "budget", "level": "read"}, headers=jh).status_code == 403
    assert client.put(f"/projects/{P1}/perms", json={"role": "엔지니어", "srv": "budget", "level": "read"}, headers=me).status_code == 400   # 그룹만
    r = client.put(f"/projects/{P1}/perms", json={"role": "PL", "srv": "budget", "level": "read"}, headers=me)
    assert r.status_code == 200 and r.json()["PL"]["budget"] == "read"
    d = send(client, jh, P1, "/발주 모니터 1 300000")
    assert "제안 권한이 필요" in last(d)[0]["text"]
    assert any(a["what"] == "PJT 권한 변경" for a in ctx.repo.find("audit"))


def test_roles_groups_and_budget_share(client, auth):
    me = auth("u_me")
    d = client.get(f"/projects/{P1}", headers=me).json()
    roles = {r["name"]: r["role"] for r in d["roster"]}
    assert roles["이한솔"] == "백엔드 개발" and roles["오지원"] == "구매 담당"
    assert d["groups"] == ["PM", "PL", "구매", "구성원"] and set(d["perms"]) == {"PM", "PL", "구매", "구성원"}
    share = {b["k"]: b["share"] for b in d["budget"]}
    assert share == {"labor": 54.2, "out": 18.8, "mat": 16.7, "ovh": 10.4}       # 결의 비율(%)
    tl = auth("u_tl")                                                          # 구성원: 할일은 제안 가능
    d = send(client, tl, P1, "/할일 API 응답 시간 측정")
    assert any(t["title"] == "API 응답 시간 측정" for t in d["tasks"])


def test_purchase_plan_links_orders(client, auth):
    me, fm = auth("u_me"), auth("u_fm")
    d = client.get(f"/projects/{P1}", headers=me).json()
    pu = {r["id"]: r for r in d["purchases"]["rows"]}
    assert pu["pp1"]["status"] == "발주 요청" and pu["pp2"]["status"] == "미발주" and d["purchases"]["plan_total"] == 34_000_000
    o = client.post(f"/projects/{P1}/orders", json={"plan": "pp2"}, headers=fm).json()          # 계획에서 바로 발주(값 자동)
    assert (o["item"], o["qty"], o["price"], o["plan"]) == ("스토리지 확장", 1, 12_000_000, "pp2")
    d = send(client, fm, P1, "/발주 APM 모니터링 라이선스 1 8500000")                           # 품목명이 같으면 자동 연결
    o3 = next(x for x in d["orders"] if x["item"] == "APM 모니터링 라이선스")
    assert o3["plan"] == "pp3" and o3["cat"] == "ovh"                                        # 계획의 예산 항목(제경비)을 따름
    d = send(client, fm, P1, "/발주 케이블 10 20000")                                           # 계획 외
    o4 = next(x for x in d["orders"] if x["item"] == "케이블")
    for oid in (o["id"], o3["id"], o4["id"]):
        assert client.post(f"/orders/{oid}/approve", headers=me).status_code == 200
    pu = client.get(f"/projects/{P1}", headers=me).json()["purchases"]
    r = {x["id"]: x for x in pu["rows"]}
    assert r["pp2"]["status"] == "승인" and r["pp2"]["actual"] == 12_000_000 and r["pp3"]["diff"] == 500_000
    assert pu["extra_total"] == 200_000 and pu["extra"][0]["item"] == "케이블"
    assert client.post(f"/projects/{P1}/orders", json={"plan": "zz"}, headers=fm).status_code == 400
