"""my AI 봇 API: POST /bot/stream (스트리밍 SSE), POST /bot/message (한 번에 받는 형태), GET /bot/usage (오늘 사용량).
구현 시점: Phase 6
"""
import json

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.auth.roles import active_user, get_ctx
from app.services import bot_service, dm_summary

router = APIRouter(prefix="/bot")


class BotIn(BaseModel):
    text: str
    history: list[dict] = []
    force_search: bool = False
    dashboard: bool = False     # 본인 대시보드 요청(화면이 문장을 보고 켠다)
    local: dict = {}            # v4.76: 이 기기에만 있는 내 일정·투두·경비 요약(조회 질문에 쓰임)


class DmLine(BaseModel):
    name: str = ""
    text: str = ""


class DmSumIn(BaseModel):
    lines: list[DmLine] = []


@router.post("/message")
def message(b: BotIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return bot_service.handle(ctx, user, b.text, b.history, b.force_search, b.local)


@router.post("/stream")
def stream(b: BotIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    events = bot_service.stream(ctx, user, b.text, b.history, b.force_search, b.local, b.dashboard)         # 입력 오류는 여기서 400 (스트림 시작 전)

    def gen():
        for ev in events:
            yield "data: " + json.dumps(ev, ensure_ascii=False) + "\n\n"

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.post("/dm-summary")
def dm_summary_route(b: DmSumIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return dm_summary.summarize(ctx, user, [x.model_dump() for x in b.lines])


@router.get("/usage")
def usage(ctx=Depends(get_ctx), user=Depends(active_user)):
    return bot_service.usage_view(ctx, user)


# ---------- my AI: 파일 업로드(OCR → md → 300자 요약) · 범위 지정 텍스트 요약 ----------
from urllib.parse import unquote  # noqa: E402

from fastapi import BackgroundTasks, Request  # noqa: E402
from fastapi.responses import FileResponse  # noqa: E402

from app.errors import AppError  # noqa: E402
from app.services import pjt_docs  # noqa: E402


class SumIn(BaseModel):
    text: str


@router.post("/summarize")
def summarize(b: SumIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    """대화에서 범위를 지정한 텍스트를 300자로 요약(하이쿠 5.5, 하루 한도 1회 차감)."""
    return pjt_docs.summarize_text(ctx, user, b.text)


@router.post("/files")
async def my_upload(request: Request, bg: BackgroundTasks, ctx=Depends(get_ctx), user=Depends(active_user)):
    """개인 문서 업로드(원본 바이트). 헤더: X-Filename·X-Title(퍼센트 인코딩), X-Ai(1/0)."""
    if int(request.headers.get("content-length") or 0) > pjt_docs.MAX_BYTES + 1024:
        raise AppError(413, "doc_too_large", f"파일은 {pjt_docs.MAX_BYTES // 1024 // 1024}MB 이하여야 합니다.")
    f = pjt_docs.my_upload(ctx, user, unquote(request.headers.get("x-filename", "")), unquote(request.headers.get("x-title", "")),
                           await request.body(), request.headers.get("x-ai", "1") != "0")
    if f["status"] == "대기":
        bg.add_task(pjt_docs.process, ctx, f["id"])
    return f


@router.get("/files")
def my_files(ctx=Depends(get_ctx), user=Depends(active_user)):
    """내 문서 목록(본인 것만, 최신순)."""
    return {"files": pjt_docs.my_list(ctx, user)}


@router.get("/files/{fid}")
def my_file(fid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return pjt_docs.my_get(ctx, fid, user)


@router.get("/files/{fid}/file")
def my_original(fid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    path, name, mime = pjt_docs.original(ctx, fid, user)
    return FileResponse(path, media_type=mime, filename=name)


@router.get("/files/{fid}/md")
def my_md(fid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return pjt_docs.markdown(ctx, fid, user)


@router.delete("/files/{fid}")
def my_delete(fid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return pjt_docs.my_delete(ctx, fid, user)


@router.post("/files/{fid}/reprocess")
def my_reprocess(fid: str, bg: BackgroundTasks, ctx=Depends(get_ctx), user=Depends(active_user)):
    f = pjt_docs.reprocess(ctx, fid, user)
    bg.add_task(pjt_docs.process, ctx, fid)
    return f
