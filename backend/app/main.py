"""FastAPI 앱 조립: 라우터 등록, 오류 핸들러, 멱등키 미들웨어, 프런트 정적 서빙, 시드 적재, 헬스체크.
실행: uvicorn app.main:create_app --factory  (backend/ 에서)   /  make dev
구현 시점: Phase 0
"""
import mimetypes
import os
from pathlib import Path

mimetypes.add_type("application/manifest+json", ".webmanifest")   # PWA 매니페스트

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from app.auth.dev_auth import DevAuth
from app.clock import Clock
from app.config import Settings, load_settings
from app.deps import AppContext
from app.errors import AppError
from app.idempotency import IdempotencyMiddleware
from app.repos import doc_id
from app.repos.jsonfile import JsonFileRepository
from app.repos.memory import MemoryRepository
from app import monitor
from app.routers import admin_settings, admin_users, agent, attendance, attendance_admin, audit, auth, calendar, leave_admin, leave_ot, my_items, todo, weeks
from app.routers import monitor as monitor_router
from app.routers import rag
from app.routers import geo
from app.routers import approvals, projects, tasks_orders
from app.routers import dashboard, expenses, stock
from app.routers import ai_admin, auto_punch, events, my_chat, tax, worklogs
from app.routers import contracts
from app.seed import demo_seed


def build_context(settings: Settings, repo=None, clock=None) -> AppContext:
    if repo is None:
        if settings.data_backend == "firestore":
            from google.cloud import firestore
            from app.repos.firestore import FirestoreRepository
            client = firestore.Client(project=settings.firebase_project_id, database=settings.firestore_database)
            repo = FirestoreRepository(client, prefix=os.environ.get("FIRESTORE_PREFIX", ""))
        else:
            repo = JsonFileRepository(settings.data_file) if settings.data_backend == "json" else MemoryRepository()
    clock = clock or Clock(settings.dev_clock or None)
    repo.clock = clock          # 문서 번호의 날짜(YYMMDD)도 앱 시계를 따른다(v4.84)
    ai = None      # AI 연결은 agent/hub.py 가 작업마다 고른다(환경변수 키 + 설정 화면에서 등록한 연결). ctx.ai 는 테스트용 대체 클라이언트
    verify = None
    if settings.auth_backend == "firebase":
        from app.auth.firebase_auth import make_verifier
        verify = make_verifier(settings.firebase_project_id)
    # 세션 토큰은 모든 배포 형태에서 같은 HMAC 토큰(토큰 버전으로 즉시 폐기). Firebase 는 로그인 확인에만 쓴다.
    return AppContext(settings=settings, repo=repo, clock=clock, auth=DevAuth(settings.auth_secret, settings.session_days * 86400), ai=ai, verify_firebase=verify)


def _quiet(fn):
    try:
        fn()
    except Exception:          # 미리 불러오기 실패는 무시(처음 변환할 때 다시 시도)
        pass


def create_app(settings: Settings | None = None, repo=None, clock=None, seed: bool = True) -> FastAPI:
    settings = settings or load_settings()
    ctx = build_context(settings, repo, clock)
    if seed and not ctx.repo.find("users", limit=1) and not ctx.repo.find("regimes", limit=1):
        with ctx.repo.atomic():     # 시드는 한 번에 저장. 데모(사람·근태·PJT)는 개발 모드에서만, 운영은 규칙·근로제도·공휴일만
            if settings.dev_mode:
                demo_seed.seed(ctx)
            else:
                demo_seed.base_seed(ctx)

    from app.services.settings_service import ensure_org_kinds
    ensure_org_kinds(ctx.repo)      # 조직 구분(kind)이 없는 예전 데이터 보정
    if seed and settings.dev_mode:
        demo_seed.ensure_projects(ctx)   # 예전 개발 데이터에 PJT 데모가 없으면 한 번 채운다

    app = FastAPI(title="workhub", version="0.3.0")
    if settings.auto_jobs:                          # 서버 안 자동 처리(연차 부여·자동 승인): 기동 시 1회 + 24시간마다
        from app.jobs import scheduler
        scheduler.start(ctx)
        scheduler.start_tick(ctx)                   # 자동 출퇴근 알림(5분마다, 서버가 떠 있는 동안). 운영은 Cloud Scheduler 도 함께
    app.state.ctx = ctx
    import threading
    from app.services import doc_convert
    def _warm_later():
        import time
        time.sleep(0 if settings.dev_mode else 45)          # 운영: 콜드 스타트 직후 첫 요청들과 CPU 를 다투지 않게 조금 뒤에(v4.52)
        _quiet(doc_convert.warm)
    threading.Thread(target=_warm_later, daemon=True).start()   # 문서 변환기 미리 불러 두기(기동은 막지 않음)
    app.add_middleware(IdempotencyMiddleware)

    @app.middleware("http")
    async def _access_log(request, call_next):      # 인증된 요청이면 오늘의 최초·마지막 접속 시각을 갱신
        try:
            monitor.record_access(ctx, request)
        except Exception:
            pass
        doc_id.actor_uid.set(monitor.uid_of(ctx, request))   # 문서 번호의 이메일(기록 주인이 없는 문서는 요청한 사람)
        res = await call_next(request)
        # 캐시 정책: API 응답(근태·위치·인사정보 등)은 브라우저·중간 캐시 어디에도 남기지 않는다(no-store).
        # 화면 파일(StaticFiles: ETag 가 붙음)은 매번 서버에 확인(no-cache → 바뀌지 않았으면 304). 이미 정한 값(스트리밍 등)은 그대로.
        if "cache-control" not in res.headers:
            res.headers["Cache-Control"] = "no-cache" if "etag" in res.headers else "no-store"
        return res
    if settings.cors_origins and not settings.dev_mode:   # 운영: my AI 스트림을 Cloud Run 주소로 직접 받을 우리 화면 출처만(v4.52). 쿠키 없음(Bearer 토큰)
        app.add_middleware(CORSMiddleware, allow_origins=list(settings.cors_origins), allow_methods=["GET", "POST"],
                           allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "X-App-Mode"], max_age=86400)
    if settings.dev_mode:   # 개발 편의: 다른 포트(예: VS Code Live Server :5500)에서 연 프런트도 허용. 운영(DEV_MODE=0)은 동일 출처만
        app.add_middleware(CORSMiddleware, allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
                           allow_methods=["*"], allow_headers=["*"], expose_headers=["Idempotent-Replay"])

    @app.exception_handler(AppError)
    async def _app_error(request, e: AppError):
        monitor.record_error(ctx, request, e.status, e.code, e.message)
        return JSONResponse({"error": {"code": e.code, "message": e.message}}, status_code=e.status)

    @app.exception_handler(RequestValidationError)
    async def _invalid(request, e: RequestValidationError):
        monitor.record_error(ctx, request, 400, "bad_request", "요청 형식이 올바르지 않습니다.")
        return JSONResponse({"error": {"code": "bad_request", "message": "요청 형식이 올바르지 않습니다."}}, status_code=400)

    @app.exception_handler(Exception)
    async def _unhandled(request, e: Exception):      # 예상하지 못한 서버 오류: 기록하고 일반 오류 응답
        monitor.record_error(ctx, request, 500, "internal_error", f"{type(e).__name__}: {e}")
        return JSONResponse({"error": {"code": "internal_error", "message": "서버 오류가 발생했습니다. 잠시 후 다시 시도하세요."}}, status_code=500)

    # Cloud Run 은 'z' 로 끝나는 경로(/healthz)를 예약해 404 를 돌려준다 → 화면은 /health 를 쓴다(/healthz 는 로컬·기존 호환)
    @app.get("/health")
    @app.get("/healthz")
    def healthz():
        return {"ok": True, "now": ctx.clock.now().isoformat()}

    @app.get("/health/stream")
    def health_stream():
        """스트리밍 진단: 0.5초 간격 4개 이벤트. 경로(Firebase Hosting / Cloud Run 직접)에 따라 한 번에 오는지 확인용."""
        import time
        from fastapi.responses import StreamingResponse

        def gen():
            for i in range(4):
                yield f"data: {i}\n\n"
                time.sleep(0.5)
        return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    for r in (auth, admin_users, admin_settings, ai_admin, my_chat, events, auto_punch, attendance, attendance_admin, leave_ot, leave_admin, weeks, audit, agent, monitor_router, rag, geo, todo, calendar, my_items, projects, tasks_orders, approvals, dashboard, stock, expenses, tax, worklogs, contracts):
        app.include_router(r.router)

    fe = Path(settings.frontend_dir)
    if fe.is_dir():
        app.mount("/", StaticFiles(directory=str(fe), html=True), name="frontend")
    return app
