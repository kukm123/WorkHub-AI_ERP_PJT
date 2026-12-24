"""환경설정 로드·검증 (환경변수 / workhub/.env).

- 배포 형태(DEPLOY_PROFILE): dev(로컬 개발) · baas(Firebase: Firestore + Firebase 인증, 기본 운영형) ·
  vps(자체 클라우드) · onprem(로컬 자체 서버). 형태마다 어댑터 기본값이 정해지고, 개별 환경변수로 덮어쓸 수 있다.
- 선택 가능한 어댑터: DATA_BACKEND(memory/json/firestore), AUTH_BACKEND(dev/firebase)
- 운영 보호: DEV_MODE가 아니면 개발용 로그인(AUTH_BACKEND=dev)으로 기동하지 않는다.
구현 시점: Phase 0
"""
import os
import re
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # workhub/
ALLOWED_MODEL = "claude-haiku-5-5"           # 환경변수 키(ANTHROPIC_API_KEY)의 기본 모델. 다른 연결·모델은 설정 > AI·MCP 연결 > AI 연결
# 배포 형태별 어댑터 기본값. vps·onprem 의 저장소는 우선 JSON 파일(Phase 9 에서 PostgreSQL), 로그인은 Firebase 인증(구글 계정)을 함께 쓴다.
PROFILES = {
    "dev": {"DATA_BACKEND": "json", "AUTH_BACKEND": "dev"},
    "baas": {"DATA_BACKEND": "firestore", "AUTH_BACKEND": "firebase"},
    "vps": {"DATA_BACKEND": "json", "AUTH_BACKEND": "firebase"},
    "onprem": {"DATA_BACKEND": "json", "AUTH_BACKEND": "firebase"},
}


def _load_dotenv(path: Path) -> dict:
    out = {}
    if path.is_file():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            v = v.split(" #")[0] if not v.strip().startswith(("\"", "'")) else v
            out[k.strip()] = v.strip().strip('"').strip("'")
    return out


@dataclass(frozen=True)
class Settings:
    owner_emails: tuple
    data_backend: str
    auth_backend: str
    dev_mode: bool
    dev_clock: str
    data_file: str
    auth_secret: str
    frontend_dir: str
    upload_dir: str
    anthropic_api_key: str = field(default="", repr=False)   # 로그·repr 에 노출하지 않는다
    kakao_rest_key: str = field(default="", repr=False)       # 카카오 로컬 API(주소 검색). 없으면 OpenStreetMap
    anthropic_model: str = ALLOWED_MODEL
    ai_daily_in_tokens: int = 2_000_000    # 사용자 1인당 하루(KST) 입력 토큰. 모든 연결 합산
    ai_daily_out_tokens: int = 1_000_000   # 사용자 1인당 하루(KST) 출력 토큰. 입력·출력 중 하나라도 채우면 일반 챗봇으로 전환
    auto_jobs: bool = False        # 서버 안에서 자동 실행(기동 시 1회 + 24시간마다): 연차 부여, 직출·직퇴 자동 승인
    ai_history: int = 10           # Claude 에 보내는 최근 대화 수
    ai_max_chars: int = 1000       # 대화 이력 한 건을 보낼 때 자르는 길이
    ai_paste_chars: int = 20000    # 이번 메시지(붙여 넣은 표 포함) 최대 글자 수
    ocr_url: str = ""              # 별도 사내 OCR 서버 주소(있으면 스캔 PDF 텍스트화를 여기로 보냄, 없으면 글자를 뽑지 않음 · AI OCR 없음 v4.48 · 사진은 보내지 않음 v4.65)
    ocr_timeout: int = 180         # OCR 한 건 제한 시간(초)
    deploy_profile: str = "dev"    # dev | baas | vps | onprem
    firebase_project_id: str = ""  # Firebase 프로젝트 ID(인증 토큰 검증 대상 · Firestore 프로젝트)
    firebase_api_key: str = ""     # 웹 로그인용 공개 설정값(비밀 아님)
    firebase_auth_domain: str = "" # 예: <project>.firebaseapp.com
    firestore_database: str = "(default)"
    geo_consent_required: bool = True   # GPS 기록 전 위치정보 수집 동의(운영 필수). 개발·테스트에서는 끌 수 있다
    session_days: int = 90                               # 로그인 유지 기간(일). 지나면 다시 로그인(v4.47, SESSION_DAYS)
    stream_base: str = ""                                # 스트리밍(my AI 답) 전용 API 주소(v4.52, STREAM_BASE). Firebase Hosting 이 SSE 를 모아 보내서 Cloud Run 주소로 직접
    cors_origins: tuple = ()                             # 그 주소로 직접 부를 수 있는 화면 출처(CORS_ORIGINS, 공백·쉼표 구분). 운영 전용
    push_subject: str = "mailto:workhub@example.com"   # 웹 푸시 VAPID 연락처(https 주소 또는 mailto). 운영은 서비스 주소
    jobs_invoker: str = ""          # 예약 작업(/jobs/*)을 부를 수 있는 서비스 계정 이메일(Cloud Scheduler OIDC). 비우면 운영에서 예약 작업 API 끔
    popbill_auth_url: str = ""      # 점검용 가짜 팝빌 서버 주소(개발 모드에서만 읽는다)
    popbill_api_url: str = ""
    jobs_audience: str = ""         # OIDC 토큰 audience(Cloud Run 서비스 주소)


def _int(v, default):
    try:
        return int(v) if v not in (None, "") else default
    except ValueError:
        raise RuntimeError(f"숫자 설정 값이 올바르지 않습니다: {v}")


def load_settings(env: dict | None = None, dotenv: bool = True) -> Settings:
    e = {}
    if dotenv:
        e.update(_load_dotenv(ROOT / ".env"))
    e.update(os.environ if env is None else env)
    profile = (e.get("DEPLOY_PROFILE") or "dev").strip().lower()
    if profile not in PROFILES:
        raise RuntimeError(f"지원하지 않는 DEPLOY_PROFILE: {profile} (dev | baas | vps | onprem)")
    pdef = PROFILES[profile]
    s = Settings(
        owner_emails=tuple(x.strip().lower() for x in e.get("OWNER_EMAILS", "owner@company.kr").split(",") if x.strip()),
        data_backend=e.get("DATA_BACKEND") or pdef["DATA_BACKEND"],
        auth_backend=e.get("AUTH_BACKEND") or pdef["AUTH_BACKEND"],
        dev_mode=e.get("DEV_MODE", "0") in ("1", "true", "True"),
        dev_clock=e.get("DEV_CLOCK", ""),
        data_file=e.get("DATA_FILE") or str(ROOT / "data" / "dev.json"),
        auth_secret=e.get("AUTH_SECRET") or "dev-only-secret-change-me",
        frontend_dir=e.get("FRONTEND_DIR") or str(ROOT / "frontend"),
        upload_dir=e.get("UPLOAD_DIR") or str(ROOT / "data" / "uploads"),
        anthropic_api_key=(e.get("ANTHROPIC_API_KEY") or "").strip(),     # Secret Manager 에 줄바꿈이 섞여 들어와도 안전하게
        kakao_rest_key=e.get("KAKAO_REST_API_KEY") or "",
        anthropic_model=e.get("ANTHROPIC_MODEL") or ALLOWED_MODEL,
        ai_daily_in_tokens=max(0, _int(e.get("AI_DAILY_IN_TOKENS"), 2_000_000)),
        ai_daily_out_tokens=max(0, _int(e.get("AI_DAILY_OUT_TOKENS"), 1_000_000)),
        auto_jobs=e.get("AUTO_JOBS", "1") in ("1", "true", "True"),
        ai_history=_int(e.get("AI_HISTORY"), 10),
        ai_max_chars=_int(e.get("AI_MAX_CHARS"), 1000),
        ai_paste_chars=_int(e.get("AI_PASTE_CHARS"), 20000),
        ocr_url=(e.get("OCR_URL") or "").strip(),
        ocr_timeout=_int(e.get("OCR_TIMEOUT"), 180),
        deploy_profile=profile,
        firebase_project_id=(e.get("FIREBASE_PROJECT_ID") or e.get("GOOGLE_CLOUD_PROJECT") or "").strip(),
        firebase_api_key=(e.get("FIREBASE_API_KEY") or "").strip(),
        firebase_auth_domain=(e.get("FIREBASE_AUTH_DOMAIN") or "").strip(),
        firestore_database=(e.get("FIRESTORE_DATABASE") or "(default)").strip(),
        geo_consent_required=e.get("GEO_CONSENT_REQUIRED", "1") in ("1", "true", "True"),
        session_days=max(1, min(365, int(e.get("SESSION_DAYS") or 90))),
        stream_base=(e.get("STREAM_BASE") or "").strip().rstrip("/"),
        cors_origins=tuple(x for x in re.split(r"[\s,]+", e.get("CORS_ORIGINS") or "") if x.startswith("https://")),
        push_subject=(e.get("PUSH_SUBJECT") or "mailto:workhub@example.com").strip(),
        jobs_invoker=(e.get("JOBS_INVOKER") or "").strip(),
        jobs_audience=(e.get("JOBS_AUDIENCE") or "").strip(),
        popbill_auth_url=(e.get("POPBILL_AUTH_URL") or "").strip() if e.get("DEV_MODE", "0") in ("1", "true", "True") else "",
        popbill_api_url=(e.get("POPBILL_API_URL") or "").strip() if e.get("DEV_MODE", "0") in ("1", "true", "True") else "",
    )
    if s.data_backend not in ("memory", "json", "firestore"):
        raise RuntimeError(f"지원하지 않는 DATA_BACKEND: {s.data_backend} (memory | json | firestore)")
    if s.auth_backend not in ("dev", "firebase"):
        raise RuntimeError(f"지원하지 않는 AUTH_BACKEND: {s.auth_backend} (dev | firebase)")
    if (s.auth_backend == "firebase" or s.data_backend == "firestore") and not s.firebase_project_id:
        raise RuntimeError("Firebase 를 쓰려면 FIREBASE_PROJECT_ID 가 필요합니다.")
    if not s.dev_mode and s.auth_secret.startswith("dev-only"):
        raise RuntimeError("운영(DEV_MODE=0)에서는 AUTH_SECRET 을 직접 정한 긴 비밀값으로 바꿔야 합니다.")
    if not s.anthropic_model.strip() or any(ch.isspace() for ch in s.anthropic_model.strip()):
        raise RuntimeError(f"ANTHROPIC_MODEL 값이 올바르지 않습니다: {s.anthropic_model!r}")
    if not s.dev_mode and s.auth_backend == "dev":
        raise RuntimeError("개발용 로그인 어댑터는 DEV_MODE=1 에서만 사용할 수 있습니다. 운영은 AUTH_BACKEND=firebase(DEPLOY_PROFILE=baas 등).")
    return s
