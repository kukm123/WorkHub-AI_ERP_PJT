"""
프로젝트(PJT): 목록·상세, 메시지(명령·@에이전트), 스레드, 단계 게이트, 권한표, 완료 점검·완료 보고 상신, 투입 후보 목록.
구현 시점: Phase 5
"""
from urllib.parse import unquote

from fastapi import APIRouter, BackgroundTasks, Depends, Request
from fastapi.responses import FileResponse

from app.errors import AppError
from pydantic import BaseModel

from app.auth.roles import active_user, get_ctx
from app.domain.regime import org_path
from app.services import approval_service, close_service, pjt_agent, pjt_chat, pjt_docs
from app.services import project_service as svc
from app.services.settings_service import load_cfg

router = APIRouter()


class MsgIn(BaseModel):
    th: str = "main"
    text: str


class NameIn(BaseModel):
    name: str


class ThIn(BaseModel):
    th: str = "main"


class ReplyIn(BaseModel):
    text: str
    also: bool = False


class TextIn(BaseModel):
    text: str


class ReactIn(BaseModel):
    e: str


class PinIn(BaseModel):
    on: bool = True


class ThreadUpd(BaseModel):
    name: str | None = None
    topic: str | None = None
    archived: bool | None = None


class DecideIn(BaseModel):
    ok: bool


class PermIn(BaseModel):
    role: str
    srv: str
    level: str


class ProgressIn(BaseModel):
    value: float
    note: str = ""


class CloseIn(BaseModel):
    deliv: list[bool] = []
    force: str = ""
    line: dict | None = None


@router.get("/projects")
def list_projects(ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.list_mine(ctx, user)


@router.get("/projects/people")
def people(ctx=Depends(get_ctx), user=Depends(active_user)):
    """투입 인력 후보(재직 중인 직원): 이름·직급·조직 + 인건비 등급·기준 월 투입금(설정 기준)."""
    from app.domain.labor import grade_of
    from app.services.settings_service import labor_cfg
    cfg, lab = load_cfg(ctx.repo), labor_cfg(ctx.repo)
    out = []
    for u in ctx.repo.find("users", order_by="name"):
        if u["status"] != "active":
            continue
        rank = (u.get("hr") or {}).get("rank", "")
        g = grade_of(rank, lab)
        out.append({"id": u["id"], "name": u["name"], "rank": rank, "org": org_path(cfg, (u.get("hr") or {}).get("org")), "org_id": (u.get("hr") or {}).get("org"),
                    "grade": g["name"], "monthly": g["monthly"], "unknown": g["unknown"]})
    return out


@router.get("/projects/orgs")
def orgs(ctx=Depends(get_ctx), user=Depends(active_user)):
    """조직도 선택용 조직 트리(이름·구분·상위·깊이·경로)."""
    from app.domain.regime import org_tree_order
    cfg = load_cfg(ctx.repo)
    return [{"id": o["id"], "name": o["name"], "kind": o.get("kind", ""), "parent": o.get("parent"), "depth": d, "path": org_path(cfg, o["id"]),
             "head": o.get("head")} for o, d in org_tree_order(cfg["orgs"])]


@router.get("/projects/clients")
def clients(ctx=Depends(get_ctx), user=Depends(active_user)):
    """고객사 고르기용 거래처 이름(사용 중인 것만)."""
    return [{"id": c["id"], "name": c["name"]} for c in ctx.repo.find("clients", order_by="name") if c.get("active", True)]


@router.get("/projects/kinds")
def kinds(ctx=Depends(get_ctx), user=Depends(active_user)):
    """프로젝트 등록의 [구분] 목록(관리자가 설정 > 관리 > PJT 에서 정함)."""
    from app.services.settings_service import pjt_kinds
    return pjt_kinds(ctx.repo)


@router.get("/projects/{pid}")
def get_project(pid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.detail(ctx, pid, user)


@router.get("/projects/{pid}/budget-ledger")
def budget_ledger(pid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    """v5.7c 예산 원장 줄(읽기 전용, 권한은 프로젝트 상세와 같다): 예산 흐름 워터폴용."""
    from app.services import cost_flow
    return cost_flow.ledger(ctx, pid, user)


@router.get("/projects/{pid}/messages")
def older(pid: str, before: str, before_id: str = "", limit: int = 400, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.older_msgs(ctx, pid, user, before, before_id, limit)


@router.post("/projects/{pid}/messages")
def send(pid: str, b: MsgIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    with ctx.repo.atomic():
        return svc.send(ctx, pid, user, b.th, b.text)


@router.post("/projects/{pid}/threads")
def add_thread(pid: str, b: NameIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.add_thread(ctx, pid, user, b.name)


# ---------- v5.7 답글·반응·수정·삭제·고정·검색·스레드 관리 ----------
@router.patch("/projects/{pid}/threads/{tid}")
def update_thread(pid: str, tid: str, b: ThreadUpd, ctx=Depends(get_ctx), user=Depends(active_user)):
    with ctx.repo.atomic():
        return pjt_chat.update_thread(ctx, pid, tid, user, b.model_dump())


@router.get("/projects/{pid}/search")
def search(pid: str, q: str = "", ctx=Depends(get_ctx), user=Depends(active_user)):
    return pjt_chat.search(ctx, pid, user, q)


@router.get("/pjt-msgs/{mid}/replies")
def replies(mid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return pjt_chat.replies(ctx, mid, user)


@router.post("/pjt-msgs/{mid}/replies")
def reply(mid: str, b: ReplyIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    with ctx.repo.atomic():
        return pjt_chat.reply(ctx, mid, user, b.text, b.also)


@router.patch("/pjt-msgs/{mid}")
def edit_msg(mid: str, b: TextIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    with ctx.repo.atomic():
        return pjt_chat.edit(ctx, mid, user, b.text)


@router.delete("/pjt-msgs/{mid}")
def delete_msg(mid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    with ctx.repo.atomic():
        return pjt_chat.delete(ctx, mid, user)


@router.post("/pjt-msgs/{mid}/react")
def react(mid: str, b: ReactIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    with ctx.repo.atomic():
        return pjt_chat.react(ctx, mid, user, b.e)


@router.post("/pjt-msgs/{mid}/pin")
def pin(mid: str, b: PinIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    with ctx.repo.atomic():
        return pjt_chat.pin(ctx, mid, user, b.on)


@router.post("/projects/{pid}/gate")
def propose_gate(pid: str, b: ThIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.propose_gate(ctx, pid, user, b.th)


@router.post("/gates/{gid}/decide")
def decide_gate(gid: str, b: DecideIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    with ctx.repo.atomic():
        return svc.decide_gate(ctx, gid, user, b.ok)


@router.post("/proposals/{prid}/decide")
def decide_proposal(prid: str, b: DecideIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return pjt_agent.decide(ctx, prid, user, b.ok)


@router.put("/projects/{pid}/perms")
def set_perm(pid: str, b: PermIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.set_perm(ctx, pid, user, b.role, b.srv, b.level)


@router.post("/projects/{pid}/progress")
def set_progress(pid: str, b: ProgressIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.set_progress(ctx, pid, user, b.value, b.note)


@router.post("/projects/{pid}/files")
async def upload_file(pid: str, request: Request, bg: BackgroundTasks, ctx=Depends(get_ctx), user=Depends(active_user)):
    """증빙 문서 업로드(원본 바이트 본문). 헤더: X-Filename·X-Title(퍼센트 인코딩), X-Thread, X-Ai(1/0). 이어서 서버가 md 변환·요약."""
    if int(request.headers.get("content-length") or 0) > pjt_docs.MAX_BYTES + 1024:
        raise AppError(413, "doc_too_large", f"파일은 {pjt_docs.MAX_BYTES // 1024 // 1024}MB 이하여야 합니다.")
    f = pjt_docs.upload(ctx, pid, user, unquote(request.headers.get("x-filename", "")), unquote(request.headers.get("x-title", "")),
                        await request.body(), request.headers.get("x-thread") or "main", request.headers.get("x-ai", "1") != "0")
    if f["status"] == "대기":
        bg.add_task(pjt_docs.process, ctx, f["id"])
    return f


@router.get("/pjt-files/{fid}/file")
def file_original(fid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    path, name, mime = pjt_docs.original(ctx, fid, user)
    return FileResponse(path, media_type=mime, filename=name)


@router.get("/pjt-files/{fid}/md")
def file_md(fid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return pjt_docs.markdown(ctx, fid, user)


@router.post("/pjt-files/{fid}/reprocess")
def file_reprocess(fid: str, bg: BackgroundTasks, ctx=Depends(get_ctx), user=Depends(active_user)):
    f = pjt_docs.reprocess(ctx, fid, user)
    bg.add_task(pjt_docs.process, ctx, fid)
    return f


@router.get("/projects/{pid}/close-check")
def close_check(pid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return close_service.checklist(ctx, pid, user)


@router.post("/projects/{pid}/close")
def submit_close(pid: str, b: CloseIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return approval_service.submit_close(ctx, pid, user, b.deliv, b.force, b.line)


# ---------- v5.7d 상주·비상주 인원 모집 ----------
class WorkIn(BaseModel):
    mode: str = "미지정"
    site: str = ""
    remote: bool | None = None


class NeedIn(BaseModel):
    id: str | None = None
    role: str
    count: int
    rate: float
    start: str | None = None
    end: str | None = None


class NeedsIn(BaseModel):
    rows: list[NeedIn] = []


class AssignIn(BaseModel):
    uid: str
    confirm: bool = False      # False 면 확인 카드 내용만 돌려준다(저장 안 함)


class RecruitIn(BaseModel):
    need_id: str
    count: int | None = None


class StatusIn(BaseModel):
    status: str


class CandIn(BaseModel):
    name: str | None = None
    role: str | None = None
    avail_from: str | None = None
    avail_to: str | None = None
    onsite_ok: bool | None = None
    memo: str | None = None
    status: str | None = None


class LinkIn(BaseModel):
    url: str
    src: str = ""
    checked: str | None = None


def _st():
    from app.services import staffing_service
    return staffing_service


@router.get("/projects/{pid}/staffing")
def staffing(pid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    """근무 형태·필요 인원(부족 인원)·모집 건. 외부 후보 이름·메모는 PM·소유자·전사 관리자에게만."""
    return _st().staffing(ctx, pid, user)


@router.put("/projects/{pid}/work")
def set_work(pid: str, b: WorkIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return _st().set_work(ctx, pid, user, b.model_dump())


@router.put("/projects/{pid}/needs")
def set_needs(pid: str, b: NeedsIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    rows = [{"id": x.id, "role": x.role, "count": x.count, "rate": x.rate, "from": x.start, "to": x.end} for x in b.rows]
    return _st().set_needs(ctx, pid, user, rows)


@router.get("/projects/{pid}/needs/{nid}/candidates")
def need_candidates(pid: str, nid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return _st().candidates(ctx, pid, nid, user)


@router.post("/projects/{pid}/needs/{nid}/assign")
def need_assign(pid: str, nid: str, b: AssignIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return _st().assign(ctx, pid, nid, user, b.uid, b.confirm)


@router.post("/projects/{pid}/recruits")
def add_recruit(pid: str, b: RecruitIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return _st().create_recruit(ctx, pid, user, b.need_id, b.count)


@router.get("/recruits")
def open_recruits(ctx=Depends(get_ctx), user=Depends(active_user)):
    """모집 중·후보 검토 건 모아 보기(PM 은 자기 프로젝트, 소유자·전사 관리자는 전부)."""
    return _st().open_recruits(ctx, user)


@router.patch("/recruits/{rid}")
def recruit_status(rid: str, b: StatusIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return _st().set_recruit_status(ctx, rid, user, b.status)


@router.post("/recruits/{rid}/cands")
def add_cand(rid: str, b: CandIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return _st().add_cand(ctx, rid, user, b.model_dump(exclude_none=True))


@router.patch("/recruits/{rid}/cands/{cid}")
def upd_cand(rid: str, cid: str, b: CandIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return _st().update_cand(ctx, rid, cid, user, b.model_dump(exclude_unset=True))


@router.post("/recruits/{rid}/links")
def add_link(rid: str, b: LinkIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return _st().add_link(ctx, rid, user, b.model_dump())


@router.delete("/recruits/{rid}/links/{lid}")
def del_link(rid: str, lid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return _st().del_link(ctx, rid, lid, user)
