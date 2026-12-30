"""v5.7b my AI 프로젝트 대화 스레드 조회(읽기 전용) + 확인 카드로 스레드에 글 올리기.
스레드('# 전체'·서브 스레드·답글 스레드)는 할 일과 다르다. 조회는 PJT 조회 권한(투입 인력·소유자·전사 관리자)을 따르고, 글은 [올리기]·'네' 뒤에만 올라간다."""
import pytest

from app.services import chat_actions as CA, chat_guard as CG, chat_lookup as CL

P1 = "p_demo1"          # 김서연(u_me) PM · 박지훈(u_jh) PL
TODAY = "2026-11-27"


@pytest.fixture
def room(client, auth, ctx):
    """'테스트 등록' 프로젝트: # 전체 · # 인프라 기술 · # 발주파트(주제) · # 옛 논의(보관) + 글·답글·삭제 글·할 일."""
    p = ctx.repo.get("projects", P1)
    ctx.repo.update("projects", P1, {"name": "테스트 등록", "threads": p["threads"] + [
        {"id": "t2", "name": "발주파트", "topic": "서버·라이선스 발주", "by": "u_jh"},
        {"id": "t3", "name": "옛 논의", "archived": True}]})
    me, jh = auth("u_me"), auth("u_jh")

    def send(h, text, th="t2"):
        r = client.post(f"/projects/{P1}/messages", json={"th": th, "text": text}, headers=h)
        assert r.status_code == 200, r.text
        return r.json()
    root = send(jh, "R760 서버 견적 두 곳에서 받았습니다")
    client.post(f"/pjt-msgs/{root['id']}/replies", json={"text": "A사 견적이 더 싸네요"}, headers=me)
    gone = send(me, "잘못 올린 글")
    client.delete(f"/pjt-msgs/{gone['id']}", headers=me)
    send(me, "라이선스는 다음 주에 발주 올리겠습니다")
    ctx.repo.add("tasks", {"pid": P1, "th": "t2", "title": "서버 견적 비교표 작성", "asg": "u_me", "due": "2026-12-03", "status": "todo",
                           "by": "u_jh", "t": "2026-11-27T09:00:00+09:00"}, prefix="tk_")
    jroot = send(jh, "인프라 점검 일정 공유합니다", th="t1")
    client.post(f"/pjt-msgs/{jroot['id']}/replies", json={"text": "확인했습니다"}, headers=me)
    return {"me": me, "jh": jh, "root": root}


def _say(client, h, text):
    r = client.post("/bot/message", json={"text": text, "history": []}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def _u(ctx, uid):
    return ctx.repo.get("users", uid)


def test_lookup_thread_list_and_messages(ctx, room):
    me = _u(ctx, "u_me")
    o = CL.pjt_threads(ctx, me, {"q": "테스트 등록 프로젝트의 스레드 목록 보여줘"}, TODAY)
    p = o["projects"][0]
    assert len(o["projects"]) == 1 and p["name"] == "테스트 등록" and "thread" not in p
    ts = {t["name"]: t for t in p["threads"]}
    assert list(ts) == ["# 전체", "# 인프라 기술", "# 발주파트", "# 옛 논의"]
    assert ts["# 발주파트"]["topic"] == "서버·라이선스 발주" and ts["# 발주파트"]["made_by"] == "박지훈" and ts["# 발주파트"]["i_wrote"]
    assert ts["# 옛 논의"]["archived"] and ts["# 발주파트"]["posts"] == 3 and ts["# 발주파트"]["replies"] == 1
    assert "할 일" in o["meaning"] and "pjt_post" in o["write"]

    o = CL.pjt_threads(ctx, me, {"q": "발주파트 스레드에 무슨 대화가 있었어?"}, TODAY)          # 프로젝트 이름 없이 스레드 이름으로
    th = o["projects"][0]["thread"]
    assert th["name"] == "# 발주파트" and [m["who"] for m in th["messages"]] == ["박지훈", "김서연", "김서연"]
    assert th["messages"][0]["replies"][0]["text"] == "A사 견적이 더 싸네요"                     # 답글은 원글 아래
    assert th["messages"][1]["text"] == "삭제된 메시지입니다" and th["messages"][0]["t"].startswith("2026-")
    assert [t["title"] for t in th["tasks"]] == ["서버 견적 비교표 작성"]
    o = CL.pjt_threads(ctx, me, {"q": "테스트 등록", "thread": "발주파트", "n": 1}, TODAY)
    assert len(o["projects"][0]["thread"]["messages"]) == 1 and o["projects"][0]["thread"]["more"] == 2
    o = CL.pjt_threads(ctx, me, {"q": "테스트 등록", "thread": "옛 논의"}, TODAY)               # 보관 스레드도 읽기는 됨
    assert o["projects"][0]["thread"]["archived"] and o["projects"][0]["thread"]["note"] == "글이 없습니다."


def test_my_reply_threads_kept_apart(ctx, room):
    o = CL.pjt_threads(ctx, _u(ctx, "u_me"), {"q": "내가 참여한 답글 스레드 보여줘", "mine": True}, TODAY)
    p = next(x for x in o["projects"] if x["name"] == "테스트 등록")
    rs = p["my_reply_threads"]
    assert sorted(r["thread"] for r in rs) == ["# 발주파트", "# 인프라 기술"] and all(r["replies"] == 1 for r in rs)
    assert p["threads"]                                                                          # 서브 스레드 목록과 따로


def test_permission_non_member_and_admin(ctx, room):
    u = dict(_u(ctx, "u_me"))
    u.update(id="u_x", name="외부인", email="x@company.kr")
    ctx.repo.put("users", "u_x", {k: v for k, v in u.items() if k != "id"})
    o = CL.pjt_threads(ctx, _u(ctx, "u_x"), {"q": "테스트 등록 스레드 목록"}, TODAY)
    assert not o["projects"] and "볼 권한이 없습니다" in o["note"]
    r = CA.resolve(ctx, _u(ctx, "u_x"), {"kind": "pjt_post", "query": "테스트 등록", "text": "안녕"}, TODAY, "")
    assert "볼 권한이 없습니다" in r["none"]
    for uid in ("u_owner", "u_fm"):                                                              # 소유자·전사 관리자는 볼 수 있음
        o = CL.pjt_threads(ctx, _u(ctx, uid), {"q": "테스트 등록", "thread": "발주파트"}, TODAY)
        assert o["projects"][0]["thread"]["messages"], uid
    closed = CL.pjt_threads(ctx, _u(ctx, "u_me"), {"q": "사내 포털 개편 스레드"}, TODAY)            # 완료 프로젝트도 읽기
    assert closed["projects"][0]["closed"] and closed["projects"][0]["threads"]


def test_fallback_answers_threads_not_tasks(client, ctx, room):
    me = room["me"]
    assert ctx.ai is None
    j = _say(client, me, "현재 진행되는 프로젝트에 내 스레드는?")
    assert "# 발주파트" in j["reply"] and "# 인프라 기술" in j["reply"] and "할일" not in j["reply"].split("\n")[0]
    j = _say(client, me, "테스트 등록 프로젝트의 스레드 목록 보여줘")
    assert "서버·라이선스 발주" in j["reply"] and "보관됨" in j["reply"]
    j = _say(client, me, "발주파트 스레드에 무슨 대화가 있었어?")
    assert "박지훈: R760 서버 견적" in j["reply"] and "삭제된 메시지입니다" in j["reply"] and "↳ 김서연: A사 견적" in j["reply"]
    j = _say(client, me, "내가 참여한 답글 스레드 보여줘")
    assert "내가 참여한 답글 스레드 2개" in j["reply"]
    n0 = len(ctx.repo.find("pjt_msgs", where={"pid": P1}))
    j = _say(client, me, "내 스레드에 해야되는거 연결해줘")
    assert "# 발주파트" in j["reply"] and "PJT수행] 화면에서" not in j["reply"] and not j.get("actions")
    assert len(ctx.repo.find("pjt_msgs", where={"pid": P1})) == n0                               # 저장 없음
    j = _say(client, me, "테스트 등록 프로젝트 내 할 일 보여줘")                                   # 할 일은 그대로 PJT 조회
    assert "스레드" not in j["reply"] and "내 할일" in j["reply"]


def test_post_card_only_saves_after_confirm(client, ctx, room):
    me = room["me"]
    n0 = len(ctx.repo.find("pjt_msgs", where={"pid": P1}))
    j = _say(client, me, '발주파트 스레드에 "A사로 견적 확정했습니다" 올려 줘')
    a = j["actions"][0]
    assert a["kind"] == "pjt_post" and a["textBox"] and a["text"] == "A사로 견적 확정했습니다"
    it = a["items"][a["pick"]]
    assert it["pid"] == P1 and it["th"] == "t2" and "# 발주파트" in it["label"] and "[올리기]" in j["reply"]
    assert len(ctx.repo.find("pjt_msgs", where={"pid": P1})) == n0                               # 카드만, 저장 없음
    r = client.post(f"/projects/{P1}/messages", json={"th": it["th"], "text": a["text"]}, headers=me)   # 화면이 [올리기] 뒤 보내는 요청
    assert r.status_code == 200 and r.json()["th"] == "t2"
    j = _say(client, me, "발주파트 스레드에 글 올려줘")                                             # 내용이 없으면 카드 없이 조회 + 물음
    assert not j.get("actions") and "올릴 글 내용을 알려 주세요" in j["reply"] and "# 발주파트" in j["reply"]
    r = CA.resolve(ctx, _u(ctx, "u_me"), {"kind": "pjt_post", "query": "테스트 등록", "thread": "옛 논의", "text": "x"}, TODAY, "")
    assert r["action"]["items"][0]["blocked"] == "보관된 스레드라 글을 올릴 수 없습니다."
    r = CA.resolve(ctx, _u(ctx, "u_me"), {"kind": "pjt_post", "query": "테스트 등록", "text": "/할일 몰래"}, TODAY, "")
    assert "입력창" in r["none"]
    r = CA.resolve(ctx, _u(ctx, "u_me"), {"kind": "pjt_post", "query": "사내 포털 개편", "text": "완료 방에 글"}, TODAY, "")
    assert r["action"]["items"][0]["blocked"] == "완료된 프로젝트는 읽기 전용입니다."
    r = CA.resolve(ctx, _u(ctx, "u_me"), {"kind": "pjt_screen"}, TODAY, "내 스레드에 할 일 연결해줘")      # 할 일 화면 안내 대신 스레드 조회
    assert r.get("thread") and "스레드" in CA.tool_result(r)["note"]


def test_guard_routes_thread_words():
    assert CG.lookup_intent("현재 진행되는 프로젝트에 내 스레드는?", TODAY)["name"] == "lookup_pjt_thread"
    assert CG.lookup_intent("내가 참여한 답글 스레드 보여줘", TODAY)["input"]["mine"] is True
    assert CG.lookup_intent("테스트 등록 프로젝트 내 할 일 보여줘", TODAY)["name"] == "lookup_pjt"
    assert CA.detect("발주파트 스레드에 견적 받았다고 올려 줘") == "pjt_post"
    assert CA.post_text("인프라 기술 스레드에 DB 점검 끝났습니다 라고 남겨줘") == "DB 점검 끝났습니다"
    assert CG.plan_call(["[lookup_pjt_thread q=테스트 등록]"], "테스트 등록 스레드", TODAY)["name"] == "lookup_pjt_thread"
