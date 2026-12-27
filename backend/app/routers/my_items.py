"""일정·투두 서버 저장 API + my AI 서버 조회 허용(v4.82).
일정은 남의 캘린더도 볼 수 있지만(공개 범위로 거름), 추가·삭제·투두는 본인 것만.
"""
from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.audit import record
from app.auth.roles import active_user, get_ctx
from app.services import briefing, my_dash
from app.services import my_items as svc

router = APIRouter()


class EventsBody(BaseModel):
    events: list[dict]


class TodoBody(BaseModel):
    title: str | None = None
    due: str | None = None
    detail: str | None = None
    date: str | None = None
    span: str | None = None
    to: str | None = None
    toName: str | None = None
    wbs: float | None = None
    wbsFrom: str | None = None


class ImportBody(BaseModel):
    cal: list[dict] = []
    todo: list[dict] = []


class ShareBody(BaseModel):
    on: bool


@router.get("/calendar/events")
def list_events(start: str, end: str, uid: str = "", ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.events(ctx, user, uid or user["id"], start, end)


@router.post("/calendar/events")
def add_events(b: EventsBody, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.add_events(ctx, user, b.events)


@router.delete("/calendar/events/{eid}")
def remove_event(eid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.remove_event(ctx, user, eid)


@router.patch("/calendar/events/{eid}")
def patch_event(eid: str, b: dict, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.patch_event(ctx, user, eid, b or {})


@router.get("/todos")
def list_todos(ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.todos(ctx, user)


@router.post("/todos")
def add_todo(b: TodoBody, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.add_todo(ctx, user, b.model_dump(exclude_none=True))


@router.patch("/todos/{tid}")
def patch_todo(tid: str, b: TodoBody, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.patch_todo(ctx, user, tid, b.model_dump(exclude_unset=True))


@router.post("/todos/{tid}/toggle")
def toggle_todo(tid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.toggle_todo(ctx, user, tid)


@router.delete("/todos/{tid}")
def remove_todo(tid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.remove_todo(ctx, user, tid)


@router.post("/calendar/import-local")
def import_local(b: ImportBody, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.import_local(ctx, user, b.cal, b.todo)


@router.post("/me/ai-share")
def ai_share(b: ShareBody, ctx=Depends(get_ctx), user=Depends(active_user)):
    """my AI 서버 조회 허용(개인 설정). 켜면 내 서버 기록을 AI 가 조회하고, 같은 팀·대표가 my AI 로 나를 조회할 수 있다."""
    val = ctx.clock.now().isoformat() if b.on else None
    ctx.repo.update("users", user["id"], {"ai_share": val})
    record(ctx, user, "my AI 서버 조회 허용" if b.on else "my AI 서버 조회 허용 해제", user, "")
    return {"ai_share": val}


@router.post("/me/dashboard")
def my_dashboard(b: dict, ctx=Depends(get_ctx), user=Depends(active_user)):
    """my AI 맞춤 대시보드 데이터. 본인 것만(body = {topics, period, from?, to?, title?})."""
    return my_dash.build(ctx, user, b)


@router.post("/me/dashboard/insight")
def my_dashboard_insight(b: dict, ctx=Depends(get_ctx), user=Depends(active_user)):
    """대시보드 숫자의 AI 해설(서버 조회 허용을 켠 사람만)."""
    return my_dash.insight(ctx, user, b)


@router.get("/me/briefing")
def my_briefing(ctx=Depends(get_ctx), user=Depends(active_user)):
    """my AI 오늘 안내(v4.83): 오늘 휴가·일정·투두·진행 중 PJT. 본인 것만."""
    return briefing.build(ctx, user)
