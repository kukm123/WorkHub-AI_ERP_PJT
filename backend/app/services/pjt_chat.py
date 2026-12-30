"""
v5.7 PJT 대화방 메시지 기능(슬랙·디스코드 방식): 답글 스레드, 이모지 반응, 내 글 수정·삭제, 고정(핀), 방 검색, 스레드 이름·주제·보관.
- 답글은 한 단계만(답글의 답글은 원글에 붙는다). 답글은 대화 흐름에 나오지 않고 원글 아래 '답글 n개'로 모인다.
  [채널에도 보내기]를 켠 답글만 흐름에도 보인다(also).
- 원글에는 답글 수(nre)·마지막 답글 시각(re_t)·답글 쓴 사람(re_who, 최근 5명)을 적어 둬, 최근 400개 창 밖의 답글도 셀 수 있다.
- 수정·삭제는 쓴 사람만, 사람이 쓴 일반 글만. 삭제는 자리만 남긴다('삭제된 메시지입니다', 답글은 유지).
- 반응·고정·답글은 대화에 참여할 수 있는 사람(can_chat)만. 완료된 프로젝트는 읽기 전용.
- 스레드 이름·보관은 PM(PJT 승인 권한) 또는 그 스레드를 만든 사람. '전체'는 주제만 바꿀 수 있다. 보관된 스레드는 읽기만.
"""
from app.errors import bad_request, conflict, forbidden, not_found
from app.services import project_service as P

REACTS = ["👍", "✅", "👀", "🙏", "🎉", "❤️", "😂"]
TEXT_MAX = 2000
SEARCH_MAX = 50


def _get(ctx, mid) -> dict:
    m = ctx.repo.get("pjt_msgs", mid)
    if not m:
        raise not_found("메시지를 찾을 수 없습니다.")
    return m


def _touch(ctx, m, upd: dict) -> dict:
    upd["u"] = P.now(ctx)               # 화면 새로고침 서명(수정·반응·고정·답글 수가 바뀌면 다시 그림)
    return ctx.repo.update("pjt_msgs", m["id"], upd)


def _thread_of(p, tid) -> dict:
    return next((t for t in p["threads"] if t["id"] == tid), {"id": "main", "name": "전체"})


def guard_open_thread(p, tid):
    if _thread_of(p, tid).get("archived"):
        raise conflict("보관된 스레드입니다. 읽기만 할 수 있습니다(PM 이나 만든 사람이 보관을 풀면 다시 쓸 수 있어요).", "thread_archived")


def _text(text: str) -> str:
    text = (text or "").strip()
    if not text:
        raise bad_request("내용을 입력하세요.")
    if len(text) > TEXT_MAX:
        raise bad_request(f"메시지는 {TEXT_MAX:,}자까지 보낼 수 있습니다.")
    return text


def _chat_guard(ctx, m, user) -> dict:
    p = P.guard_write(ctx, m["pid"], user, chat=True)
    if not P.can_chat(p, user):
        raise forbidden("이 프로젝트 대화에 참여할 수 있는 사람만 할 수 있습니다.", "not_member")
    return p


def flow(msgs: list) -> list:
    """대화 흐름에 보이는 글: 답글은 빼고, [채널에도 보내기] 한 답글만 남긴다."""
    return [m for m in msgs if not m.get("re") or m.get("also")]


# ---------- 답글 스레드 ----------
def reply(ctx, mid, user, text: str, also: bool = False) -> dict:
    root = _get(ctx, mid)
    if root.get("re"):                                  # 답글의 답글은 원글에
        root = _get(ctx, root["re"])
    if root.get("kind") not in ("text", "card"):
        raise bad_request("이 줄에는 답글을 달 수 없습니다.")
    p = _chat_guard(ctx, root, user)
    guard_open_thread(p, root["th"])
    text = _text(text)
    if text.startswith("/"):
        raise bad_request("명령(/할일·/발주 등)은 대화방 입력창에서 씁니다. 답글에는 일반 글만 남길 수 있어요.")
    if text.lower().startswith(("@에이전트", "@ai")):
        raise bad_request("@에이전트 질문은 대화방 입력창에서 해 주세요. 답글에는 사람끼리 나누는 글만 남깁니다.")
    m = P.post(ctx, root["pid"], root["th"], user["id"], "text", text)
    upd = {"re": root["id"]}
    if also:
        upd["also"] = True
    m = ctx.repo.update("pjt_msgs", m["id"], upd)
    who = [w for w in (root.get("re_who") or []) if w != user["id"]] + [user["id"]]
    _touch(ctx, root, {"nre": int(root.get("nre") or 0) + 1, "re_t": m["t"], "re_who": who[-5:]})
    return m


def replies(ctx, mid, user) -> dict:
    root = _get(ctx, mid)
    if root.get("re"):
        root = _get(ctx, root["re"])
    P.guard_view(ctx, root["pid"], user)
    rs = sorted(ctx.repo.find("pjt_msgs", where={"re": root["id"]}), key=lambda x: x["t"])         # 같은 시각이면 저장 순서(안정 정렬)
    return {"parent": root, "replies": rs}


# ---------- 수정·삭제 ----------
def _own_text(ctx, mid, user):
    m = _get(ctx, mid)
    if m.get("who") != user["id"] or m.get("kind") != "text":
        raise forbidden("내가 쓴 일반 글만 고치거나 지울 수 있습니다.", "not_author")
    if m.get("deleted"):
        raise conflict("이미 삭제된 메시지입니다.")
    if (m.get("text") or "").startswith("/") or (m.get("text") or "").lower().startswith(("@에이전트", "@ai")):
        raise bad_request("명령문·@에이전트 호출은 고치거나 지울 수 없습니다(이미 처리된 기록입니다).")
    p = _chat_guard(ctx, m, user)
    guard_open_thread(p, m["th"])
    return m


def edit(ctx, mid, user, text: str) -> dict:
    m = _own_text(ctx, mid, user)
    text = _text(text)
    if text.startswith("/") or text.lower().startswith(("@에이전트", "@ai")):
        raise bad_request("고친 글을 명령이나 @에이전트 호출로 바꿀 수는 없습니다. 새로 보내 주세요.")
    if text == m["text"]:
        return m
    return _touch(ctx, m, {"text": text, "edited": P.now(ctx)})


def delete(ctx, mid, user) -> dict:
    m = _own_text(ctx, mid, user)
    out = _touch(ctx, m, {"text": "", "deleted": True, "rx": {}, "pin": None})
    if m.get("re"):
        root = ctx.repo.get("pjt_msgs", m["re"])
        if root:
            _touch(ctx, root, {"nre": max(0, int(root.get("nre") or 0) - 1)})
    return out


# ---------- 반응·고정 ----------
def react(ctx, mid, user, e: str) -> dict:
    if e not in REACTS:
        raise bad_request("쓸 수 있는 반응이 아닙니다: " + " ".join(REACTS))
    m = _get(ctx, mid)
    if m.get("kind") not in ("text", "card") or m.get("deleted"):
        raise bad_request("이 줄에는 반응을 남길 수 없습니다.")
    _chat_guard(ctx, m, user)
    rx = {k: list(v) for k, v in (m.get("rx") or {}).items()}
    who = rx.get(e, [])
    who = [w for w in who if w != user["id"]] if user["id"] in who else who + [user["id"]]
    if who:
        rx[e] = who
    else:
        rx.pop(e, None)
    return _touch(ctx, m, {"rx": rx})


def pin(ctx, mid, user, on: bool) -> dict:
    m = _get(ctx, mid)
    if m.get("kind") not in ("text", "card") or m.get("deleted"):
        raise bad_request("이 줄은 고정할 수 없습니다.")
    if m.get("re") and not m.get("also"):
        raise bad_request("답글은 고정할 수 없습니다. 원글을 고정해 주세요.")
    p = _chat_guard(ctx, m, user)
    guard_open_thread(p, m["th"])
    if on and not m.get("pin"):
        P.sys(ctx, m["pid"], f"{P.names(ctx).get(user['id'], user['id'])} 님이 메시지를 고정했습니다", m["th"])
    return _touch(ctx, m, {"pin": {"by": user["id"], "t": P.now(ctx)} if on else None})


# ---------- 검색 ----------
def search(ctx, pid, user, q: str) -> dict:
    P.guard_view(ctx, pid, user)
    q = (q or "").strip()
    if not q:
        raise bad_request("찾을 말을 입력하세요.")
    q = q[:50]
    nm = P.names(ctx)
    key = q.lower()
    hits = []
    for m in reversed(ctx.repo.find("pjt_msgs", where={"pid": pid}, order_by="t")):     # 최근 글부터(같은 시각이면 나중에 쓴 글 먼저)
        if m.get("kind") != "text" or m.get("deleted"):
            continue
        if key in (m.get("text") or "").lower() or key == nm.get(m.get("who"), "").lower():
            hits.append({"id": m["id"], "th": m["th"], "who": m["who"], "t": m["t"], "text": m["text"][:200], "re": m.get("re") or "", "also": bool(m.get("also"))})
            if len(hits) >= SEARCH_MAX:
                break
    return {"q": q, "hits": hits, "more": len(hits) >= SEARCH_MAX}


# ---------- 스레드 관리 ----------
def update_thread(ctx, pid, tid, user, f: dict) -> dict:
    p = P.guard_write(ctx, pid, user)
    ths = [dict(t) for t in p["threads"]]
    t = next((x for x in ths if x["id"] == tid), None)
    if not t:
        raise not_found("스레드를 찾을 수 없습니다.")
    pm = P.lv_user(p, user, "pjt") >= P.LV["approve"]
    if not pm and t.get("by") != user["id"]:
        raise forbidden("스레드 이름·주제·보관은 PM 이나 그 스레드를 만든 사람만 바꿀 수 있습니다.", "pjt_perm")
    nm = P.names(ctx).get(user["id"], user["id"])
    notes = []
    if f.get("name") is not None:
        name = (f["name"] or "").strip()[:30]
        if tid == "main":
            raise bad_request("'전체' 스레드 이름은 바꿀 수 없습니다.")
        if not name:
            raise bad_request("스레드 이름을 입력하세요.")
        if any(x["name"] == name and x["id"] != tid for x in ths):
            raise conflict("같은 이름의 스레드가 있습니다.")
        if name != t["name"]:
            notes.append(f"{nm} 님이 스레드 이름을 바꿨습니다: {t['name']} → {name}")
            t["name"] = name
    if f.get("topic") is not None:
        topic = (f["topic"] or "").strip()[:120]
        if topic != (t.get("topic") or ""):
            notes.append(f"{nm} 님이 주제를 정했습니다: {topic}" if topic else f"{nm} 님이 주제를 지웠습니다")
            t["topic"] = topic
    if f.get("archived") is not None:
        if tid == "main":
            raise bad_request("'전체' 스레드는 보관할 수 없습니다.")
        a = bool(f["archived"])
        if a != bool(t.get("archived")):
            notes.append(f"{nm} 님이 스레드를 {'보관했습니다(읽기 전용)' if a else '보관에서 꺼냈습니다'}")
            t["archived"] = a
    if notes:
        ctx.repo.update("projects", pid, {"threads": ths})
        for n in notes:
            P.sys(ctx, pid, n, tid)
    return t
