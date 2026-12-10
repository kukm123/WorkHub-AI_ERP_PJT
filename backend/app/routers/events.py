"""실시간 알림(롱 폴링) · 1:1 대화(서버 메시징).
- GET /me/events?v=번호&t=초 : 내 변경 번호가 v 와 달라질 때까지(최대 20초) 기다렸다가 {"v": 현재 번호}. 내용은 싣지 않는다.
  화면은 번호가 바뀌면 my AI 대화(/me/chat)와 1:1(/dm/...)을 새로 받는다.
- /dm/... : 대화 당사자 두 사람만(관리자·소유자 API 없음). 자세한 규칙은 services/dm_service.py.
구현 시점: v4.40 (처음 뼈대: "GET /events (SSE): 새 메시지·승인 대기 수 이벤트, Phase 2")
"""
from fastapi import APIRouter, Depends

from app import realtime
from app.auth.roles import active_user, get_ctx
from app.services import dm_service as dm

router = APIRouter()
WAIT_MAX = 20.0


@router.get("/me/events")
async def events(v: int | None = None, t: float = WAIT_MAX, me=Depends(active_user)):
    return {"v": await realtime.wait(me["id"], v, max(0.0, min(float(t), WAIT_MAX)))}


@router.get("/dm/rooms")
def rooms(ctx=Depends(get_ctx), me=Depends(active_user)):
    return dm.rooms(ctx, me)


@router.post("/dm/rooms")
def open_room(b: dict, ctx=Depends(get_ctx), me=Depends(active_user)):
    return dm.open_room(ctx, me, str(b.get("peer") or ""))


@router.get("/dm/{peer}")
def messages(peer: str, ctx=Depends(get_ctx), me=Depends(active_user)):
    return dm.messages(ctx, me, peer)


@router.post("/dm/{peer}/msgs")
def send(peer: str, b: dict, ctx=Depends(get_ctx), me=Depends(active_user)):
    return dm.send(ctx, me, peer, b)


@router.post("/dm/{peer}/summary")
def summarize(peer: str, ctx=Depends(get_ctx), me=Depends(active_user)):
    return dm.summarize(ctx, me, peer)
