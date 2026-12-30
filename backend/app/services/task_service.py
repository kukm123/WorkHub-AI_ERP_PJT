"""
PJT 할일: 생성(명령·말풍선·제안 승인), 상태 변경(할일→진행중→완료), 담당자 지정.
- 생성: pjt 제안 이상(엔지니어·PL·PM). 담당자는 투입 인력만.
- 상태 변경: 담당자 본인 또는 pjt 제안 이상.
구현 시점: Phase 5
"""
from app.domain.dates import is_date
from app.errors import bad_request, forbidden, not_found
from app.services import project_service as P

ST = {"todo": "할일", "doing": "진행중", "done": "완료"}


def create(ctx, pid, user, f: dict, by_proposal=False) -> dict:
    p = P.guard_write(ctx, pid, user, "pjt", "approve" if by_proposal else "propose", "할일 등록")
    title = (f.get("title") or "").strip()[:80]
    if not title:
        raise bad_request("할일 내용을 입력하세요.")
    asg = f.get("asg") or None
    if asg and not P.member(p, asg):
        raise bad_request("담당자는 이 프로젝트의 투입 인력만 지정할 수 있습니다.")
    due = f.get("due") or None
    if due and not is_date(due):
        raise bad_request("마감일 형식이 올바르지 않습니다.")
    th = P._thread(p, f.get("th") or "main")
    t = ctx.repo.add("tasks", {"pid": pid, "th": th, "title": title, "asg": asg, "due": due, "status": "todo",
                               "by": user["id"], "t": P.now(ctx), "from_msg": f.get("from_msg")}, prefix="tk_")
    P.post(ctx, pid, th, "bot", "card", card={"type": "task", "id": t["id"], "from": "msg" if f.get("from_msg") else ""})
    return t


def from_message(ctx, mid, user) -> dict:
    m = ctx.repo.get("pjt_msgs", mid)
    if not m or m.get("kind") != "text" or m.get("deleted"):
        raise not_found("메시지를 찾을 수 없습니다.")
    text = (m.get("text") or "").strip()
    if m.get("who") in ("bot", "ai", "sys", "system") or text.startswith(("/", "@")):    # v5.6b 화면 버튼과 같은 기준
        raise bad_request("명령문·@에이전트 호출과 봇·에이전트 안내는 할일로 만들 수 없습니다. 사람이 쓴 일반 말풍선만 할일로 등록합니다.")
    if any(t.get("from_msg") == mid for t in ctx.repo.find("tasks", where={"pid": m["pid"]})):
        raise bad_request("이미 할일로 등록된 메시지입니다.")
    return create(ctx, m["pid"], user, {"title": m["text"][:80], "th": m["th"], "from_msg": mid})


def update(ctx, tid, user, f: dict) -> dict:
    t = ctx.repo.get("tasks", tid)
    if not t:
        raise not_found("할일을 찾을 수 없습니다.")
    p = P.guard_write(ctx, t["pid"], user)
    mine = t.get("asg") == user["id"]
    if not mine and P.lv_user(p, user, "pjt") < P.LV["propose"]:
        raise forbidden("담당자 또는 PL·PM·엔지니어만 바꿀 수 있습니다.", "pjt_perm")
    upd = {}
    if "asg" in f:
        asg = f["asg"] or None
        if asg and not P.member(p, asg):
            raise bad_request("담당자는 이 프로젝트의 투입 인력만 지정할 수 있습니다.")
        upd["asg"] = asg
    if "status" in f:
        if f["status"] not in ST:
            raise bad_request("상태가 올바르지 않습니다.")
        if f["status"] != t["status"]:
            upd["status"] = f["status"]
            P.sys(ctx, t["pid"], f"상태 변경 · {t['title']} : {ST[t['status']]} → {ST[f['status']]}", t["th"], ref={"type": "task", "id": tid})
    if not upd:
        return t
    if "asg" in upd and upd["asg"] != t.get("asg"):
        P.sys(ctx, t["pid"], f"담당 지정 · {t['title']} → {P.names(ctx).get(upd['asg'], '미지정')}", t["th"], ref={"type": "task", "id": tid})
    return ctx.repo.update("tasks", tid, upd)
