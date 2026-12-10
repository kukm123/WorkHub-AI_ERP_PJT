"""Idempotency-Key 처리: 같은 사용자·메서드·경로·키의 재요청에는 저장된 이전 응답(2xx)을 돌려준다.
구현 시점: Phase 0
"""
import hashlib

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import Response

WRITE = {"POST", "PUT", "PATCH", "DELETE"}


class IdempotencyMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        key = request.headers.get("idempotency-key")
        if not key or request.method not in WRITE:
            return await call_next(request)
        ctx = request.app.state.ctx
        raw = "|".join([request.headers.get("authorization", ""), request.method, request.url.path, key])
        rid = hashlib.sha256(raw.encode()).hexdigest()[:40]
        hit = ctx.repo.get("idempotency", rid)
        if hit:
            return Response(content=hit["body"], status_code=hit["status"], media_type=hit["media"],
                            headers={"Idempotent-Replay": "true"})
        resp = await call_next(request)
        body = b"".join([chunk async for chunk in resp.body_iterator])
        if 200 <= resp.status_code < 300:
            ctx.repo.put("idempotency", rid, {"body": body.decode(), "status": resp.status_code,
                                              "media": resp.media_type or "application/json"})
        headers = {k: v for k, v in resp.headers.items() if k.lower() not in ("content-length",)}
        return Response(content=body, status_code=resp.status_code, headers=headers, media_type=resp.media_type)
