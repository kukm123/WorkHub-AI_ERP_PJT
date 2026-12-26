"""자동 출퇴근 A안(개발 계획서 4.9) · 웹 푸시 구독 · 예약 작업(tick).
- GET/PUT /attendance/auto : 내 설정 보기·바꾸기(PUT 은 /자동출퇴근 명령 인자, my AI 제안 카드 [실행] 또는 직접 입력)
- POST /attendance/auto/preview : 저장하지 않고 바뀔 내용(전 → 후). v5.2 /자동출퇴근 인자를 바로 저장하지 않고 제안 카드로 보여 줄 때
- POST /attendance/auto-punch : 확인 구간 + 사업장/거래처 판정 후 자동 기록(GPS 기록 조건은 수동과 같음: 휴대폰 설치 앱·위치 동의)
- POST /attendance/punches/{id}/cancel-auto : 본인 자동 기록 취소
- GET /push/key · POST/DELETE /push/subscribe : 웹 푸시(VAPID 공개키, 기기 구독)
- POST /jobs/auto-punch-tick : 5분마다 알림 시점 계산. 운영은 Cloud Scheduler 의 OIDC 토큰(JOBS_INVOKER 서비스 계정)만, 개발 모드는 열림
구현 시점: v4.43 (Phase 10)
"""
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel

from app import push
from app.auth.roles import active_user, get_ctx
from app.errors import bad_request, forbidden
from app.routers.attendance import _gps_mobile_only
from app.services import auto_punch_service as svc

router = APIRouter()


class ArgsIn(BaseModel):
    args: str = ""


class AutoIn(BaseModel):
    kind: str
    samples: list


@router.get("/attendance/auto")
def view(ctx=Depends(get_ctx), me=Depends(active_user)):
    return svc.view(ctx, me)


@router.put("/attendance/auto")
def set_auto(b: ArgsIn, ctx=Depends(get_ctx), me=Depends(active_user)):
    return svc.apply_settings(ctx, me, b.args[:200])


@router.post("/attendance/auto/preview")
def preview_auto(b: ArgsIn, ctx=Depends(get_ctx), me=Depends(active_user)):
    try:
        pv = svc.preview(ctx, me, b.args[:200])
    except ValueError as e:
        raise bad_request(str(e), "auto_args")
    return {"scope": pv["scope"], "before": pv["before"], "after": pv["after"], "changed": pv["changed"]}


@router.post("/attendance/auto-punch")
def auto_punch(b: AutoIn, request: Request, ctx=Depends(get_ctx), me=Depends(active_user)):
    _gps_mobile_only(ctx, request, me)
    return svc.auto_punch(ctx, me, b.kind, b.samples)


@router.post("/attendance/punches/{pid}/cancel-auto")
def cancel_auto(pid: str, ctx=Depends(get_ctx), me=Depends(active_user)):
    return svc.cancel(ctx, me, pid)


@router.get("/push/key")
def push_key(ctx=Depends(get_ctx), me=Depends(active_user)):
    return {"key": push.vapid(ctx)[1]}


@router.post("/push/subscribe")
def push_sub(b: dict, ctx=Depends(get_ctx), me=Depends(active_user)):
    try:
        return push.subscribe(ctx, me, b)
    except ValueError as e:
        raise bad_request(str(e), "push_sub")


@router.delete("/push/subscribe")
def push_unsub(endpoint: str | None = None, ctx=Depends(get_ctx), me=Depends(active_user)):
    return {"removed": push.unsubscribe(ctx, me, endpoint)}


def _jobs_auth(ctx, request: Request):
    if ctx.settings.dev_mode:
        return
    inv, aud = ctx.settings.jobs_invoker, ctx.settings.jobs_audience
    h = request.headers.get("authorization", "")
    if not inv or not aud or not h.lower().startswith("bearer "):
        raise forbidden("예약 작업 호출 권한이 없습니다.", "jobs_auth")
    try:
        from google.auth.transport import requests as greq
        from google.oauth2 import id_token
        info = id_token.verify_oauth2_token(h[7:], greq.Request(), audience=aud)
    except Exception:
        raise forbidden("예약 작업 토큰을 확인하지 못했습니다.", "jobs_auth")
    if info.get("email") != inv or not info.get("email_verified", False):
        raise forbidden("예약 작업 호출 권한이 없습니다.", "jobs_auth")


@router.post("/jobs/auto-punch-tick")
def tick(request: Request, ctx=Depends(get_ctx)):
    _jobs_auth(ctx, request)
    return svc.tick(ctx)
