"""직원 근태: 출퇴근 기록(5종), 일·주 조회, 위치정보 수집 동의.
GPS 기록 규칙(운영): 휴대폰에 설치한 앱(PWA, 홈 화면에 추가)에서만. PC·iPad·태블릿·휴대폰 브라우저는 시간만 기록(위치 없음).
위치정보 수집 동의가 없으면 GPS 기록을 받지 않는다(GEO_CONSENT_REQUIRED, 개발 모드 제외).
구현 시점: Phase 2(근태) · T0(PWA·동의)
"""
import re

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel

from app.audit import record
from app.auth.roles import active_user, get_ctx
from app.domain.dates import is_date, monday_of
from app.errors import bad_request, forbidden
from app.services import attendance_service as svc

router = APIRouter(prefix="/attendance")


class PunchBody(BaseModel):
    kind: str
    samples: list[dict] = []


PHONE_UA = re.compile(r"iPhone|iPod|Android.*Mobile|Mobile.*Android", re.I)     # 휴대폰(안드로이드 태블릿은 'Mobile' 이 없다)
TABLET_UA = re.compile(r"iPad|Tablet", re.I)
GEO_CONSENT_VER = "v1"
GEO_CONSENT_TEXT = ("[위치정보 수집·이용 동의] 워크 허브는 출근·퇴근·외근 기록 시점에만 휴대폰 위치(위도·경도·정확도, 3회 측정)를 수집합니다. "
                    "목적: 근무 장소 확인(사업장·거래처 반경)과 근태 기록. 보관: 근태 기록과 같이 보관하며 법정 보존 기간 이후 파기. "
                    "열람: 본인과 근태 관리 권한자(관리자). 동의하지 않으면 GPS 기록은 할 수 없고, PC 등에서 시간만 기록할 수 있습니다. "
                    "동의는 언제든 철회할 수 있습니다.")


def _gps_mobile_only(ctx, request: Request, user: dict):
    """위치가 담긴 기록: 휴대폰 + 설치한 앱(PWA) + 위치정보 동의. 개발 모드(시연 위치)는 검사하지 않는다. 샘플 없는 시간 기록은 어디서나 허용."""
    if ctx.settings.dev_mode:
        return
    ua = request.headers.get("user-agent", "")
    if TABLET_UA.search(ua) or not PHONE_UA.search(ua):
        raise forbidden("GPS 기록은 휴대폰 앱에서만 가능합니다. PC·태블릿에서는 시간만 기록됩니다(위치 없이 보내 주세요).", "mobile_only")
    if request.headers.get("x-app-mode", "") != "pwa":
        raise forbidden("GPS 출퇴근은 휴대폰에 설치한 워크 허브 앱(홈 화면에 추가)에서만 가능합니다. 브라우저에서는 시간만 기록됩니다.", "pwa_only")
    if ctx.settings.geo_consent_required and not (user.get("geo_consent") or {}).get("at"):
        raise forbidden("위치정보 수집·이용에 동의해야 GPS 기록을 할 수 있습니다.", "geo_consent")


class ConsentBody(BaseModel):
    agree: bool


@router.get("/geo-consent")
def geo_consent_info(ctx=Depends(get_ctx), user=Depends(active_user)):
    return {"version": GEO_CONSENT_VER, "text": GEO_CONSENT_TEXT, "required": bool(ctx.settings.geo_consent_required and not ctx.settings.dev_mode),
            "consent": user.get("geo_consent")}


@router.post("/geo-consent")
def geo_consent(b: ConsentBody, ctx=Depends(get_ctx), user=Depends(active_user)):
    """동의(또는 철회)를 기록한다. 감사 로그에 남는다."""
    val = {"at": ctx.clock.now().isoformat(), "ver": GEO_CONSENT_VER} if b.agree else None
    ctx.repo.update("users", user["id"], {"geo_consent": val})
    record(ctx, user, "위치정보 수집 동의" if b.agree else "위치정보 수집 동의 철회", user, GEO_CONSENT_VER)
    return {"consent": val}


class LocateBody(BaseModel):
    samples: list[dict]


@router.post("/locate")
def locate(b: LocateBody, request: Request, ctx=Depends(get_ctx), user=Depends(active_user)):
    _gps_mobile_only(ctx, request, user)
    return svc.locate(ctx, user, b.samples)


@router.post("/punch")
def punch(b: PunchBody, request: Request, ctx=Depends(get_ctx), user=Depends(active_user)):
    if b.samples:
        _gps_mobile_only(ctx, request, user)
    return svc.punch(ctx, user, b.kind, b.samples)


@router.get("/day")
def day(date: str | None = None, ctx=Depends(get_ctx), user=Depends(active_user)):
    date = date or ctx.clock.today()
    if not is_date(date):
        raise bad_request("날짜 형식이 올바르지 않습니다.")
    return svc.day_view(ctx, user, date)


@router.get("/week")
def week(mon: str | None = None, ctx=Depends(get_ctx), user=Depends(active_user)):
    mon = mon or monday_of(ctx.clock.today())
    if not is_date(mon):
        raise bad_request("날짜 형식이 올바르지 않습니다.")
    return svc.week_view(ctx, user, mon)


@router.get("/report")
def report(scope: str = "today", off: str = "0", month: str = "", nth: str = "", weeks: str = "", since: str = "",
           ctx=Depends(get_ctx), user=Depends(active_user)):
    """my AI 근무 기록 카드(v4.91): today · week · month · short(v4.94 소정 미달 주). 본인 것만.
    off=-1 지난주/지난달, month=N(+nth=N|last 주), weeks=최근 N주, since=N월부터."""
    from app.services import attendance_report
    return attendance_report.report(ctx, user, scope, off=off, month=month or None, nth=nth or None,
                                    weeks=weeks or None, since=since or None)


class FixBody(BaseModel):
    in_id: str
    date: str
    time: str


@router.get("/fix-out")
def fix_target(ctx=Depends(get_ctx), user=Depends(active_user)):
    """퇴근 정정 대상(지난 날 퇴근 누락·다음 날로 넘어간 퇴근). 없으면 null."""
    return {"target": svc.fix_view(ctx, user)}


@router.post("/fix-out")
def fix_out(b: FixBody, ctx=Depends(get_ctx), user=Depends(active_user)):
    """퇴근 정정 요청(본인) → 관리자 확인 대기. 확정 전에는 근무시간에 넣지 않는다."""
    return svc.fix_out(ctx, user, b.in_id, b.date, b.time)
