"""업무 기록 · 일일 업무보고(v5.3) + my AI 확인 카드 미리 보기(슬래시 /업무 /일보 와 화면 규칙용).
- GET /worklogs?start=&end= : 내 기록 · POST /worklogs : 저장(확인 카드의 [저장] 뒤에만 화면이 부른다)
- POST /me/actions/preview : 확인 카드만 만든다(저장 없음). 본문은 propose_action 도구 입력과 같다 + text(사용자 문장)
"""
from fastapi import APIRouter, Depends

from app.auth.roles import active_user, get_ctx
from app.services import chat_actions, worklog_service as svc

router = APIRouter()


@router.get("/worklogs")
def list_logs(start: str = "", end: str = "", ctx=Depends(get_ctx), me=Depends(active_user)):
    today = ctx.clock.today()
    return svc.mine(ctx, me, start or today[:8] + "01", end or today)


@router.post("/worklogs")
def add_log(b: dict, ctx=Depends(get_ctx), me=Depends(active_user)):
    return svc.add(ctx, me, b or {})


@router.patch("/worklogs/{wid}")
def patch_log(wid: str, b: dict, ctx=Depends(get_ctx), me=Depends(active_user)):
    return svc.patch(ctx, me, wid, b or {})


@router.delete("/worklogs/{wid}")
def remove_log(wid: str, ctx=Depends(get_ctx), me=Depends(active_user)):
    return svc.remove(ctx, me, wid)


@router.post("/me/actions/preview")
def preview_action(b: dict, ctx=Depends(get_ctx), me=Depends(active_user)):
    b = b or {}
    return chat_actions.resolve(ctx, me, b, ctx.clock.today(), str(b.get("said") or "")[:300])
