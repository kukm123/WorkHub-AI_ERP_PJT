"""RAG 자료 업로드·관리(본인 자료만). 파일은 본문(raw body)으로 올리고 파일명은 X-Filename 헤더(퍼센트 인코딩)로 보낸다.
구현 시점: Phase 6(RAG)
"""
from urllib.parse import unquote

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel

from app.auth.roles import active_user, get_ctx
from app.errors import AppError
from app.services import rag_service as svc

router = APIRouter(prefix="/rag")


class SetBody(BaseModel):
    title: str = ""
    summary: str = ""


@router.get("")
def list_sets(ctx=Depends(get_ctx), user=Depends(active_user)):
    return {"sets": svc.list_sets(ctx, user), "limits": {"files": svc.MAX_FILES, "bytes": svc.MAX_BYTES, "exts": list(svc.EXTS)}}


@router.post("")
def create(b: SetBody, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.create_set(ctx, user, b.title, b.summary)


@router.patch("/{sid}")
def update(sid: str, b: SetBody, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.update_set(ctx, user, sid, b.title, b.summary)


@router.delete("/{sid}")
def delete(sid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    svc.delete_set(ctx, user, sid)
    return {"ok": True}


@router.post("/{sid}/files")
async def upload(sid: str, request: Request, ctx=Depends(get_ctx), user=Depends(active_user)):
    if int(request.headers.get("content-length") or 0) > svc.MAX_BYTES + 1024:      # 본문을 읽기 전에 크기 확인
        raise AppError(413, "rag_too_large", f"파일은 {svc.MAX_BYTES // 1024 // 1024}MB 이하여야 합니다.")
    name = unquote(request.headers.get("x-filename", ""))
    return svc.add_file(ctx, user, sid, name, await request.body())


@router.delete("/{sid}/files/{fid}")
def delete_file(sid: str, fid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    svc.delete_file(ctx, user, sid, fid)
    return {"ok": True}
