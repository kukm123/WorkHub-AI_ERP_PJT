"""날짜·시각 보조 함수. 업무 판정은 Asia/Seoul(고정 +09:00) 기준 로컬 날짜로 통일한다.
(프로토타입 ymd/atT/addDays/mondayOf/dowOf/tmin 1020~1027행 이식. toISOString 사용 금지)
구현 시점: Phase 2
"""
import calendar
from datetime import date, datetime, timedelta, timezone

KST = timezone(timedelta(hours=9))


def at_t(day: str, time: str) -> datetime:
    return datetime.fromisoformat(f"{day}T{time}:00").replace(tzinfo=KST)


def parse_dt(s) -> datetime:
    if isinstance(s, datetime):
        dt = s
    else:
        dt = datetime.fromisoformat(s)
    return dt.replace(tzinfo=KST) if dt.tzinfo is None else dt.astimezone(KST)


def ymd(dt: datetime) -> str:
    return dt.astimezone(KST).strftime("%Y-%m-%d")


def is_date(s) -> bool:
    try:
        date.fromisoformat(s)
        return isinstance(s, str) and len(s) == 10
    except (TypeError, ValueError):
        return False


def is_time(s) -> bool:
    try:
        h, m = s.split(":")
        return 0 <= int(h) <= 24 and 0 <= int(m) < 60 and len(s) == 5
    except (AttributeError, ValueError):
        return False


def add_days(day: str, n: int) -> str:
    return (date.fromisoformat(day) + timedelta(days=n)).isoformat()


def dow_of(day: str) -> int:
    """일=0 … 토=6 (JS getDay 와 동일)"""
    return (date.fromisoformat(day).weekday() + 1) % 7


def monday_of(day: str) -> str:
    return add_days(day, -((dow_of(day) + 6) % 7))


def tmin(t: str) -> int:
    h, m = t.split(":")[:2]
    return int(h) * 60 + int(m)


def add_months(day: str, n: int) -> str:
    d = date.fromisoformat(day)
    y, m = divmod(d.month - 1 + n, 12)
    y, m = d.year + y, m + 1
    last = calendar.monthrange(y, m)[1]
    return date(y, m, min(d.day, last)).isoformat()


def add_years(day: str, n: int) -> str:
    return add_months(day, 12 * n)


def safe_date(y: int, m: int, d: int) -> str:
    """해당 월에 없는 날(2/29 등)은 말일로 맞춘 'YYYY-MM-DD'."""
    return date(y, m, min(d, calendar.monthrange(y, m)[1])).isoformat()


NEAR_BACK = 31          # 연도 없는 날짜가 이만큼 안쪽으로 지났으면 지난 날짜로 본다(그보다 오래됐으면 다음 해)


def near_date(mo: int, d: int, today: str) -> str | None:
    """연도 없이 말한 '11/25' → 가장 그럴듯한 해의 날짜. 없는 날이면 None. (화면의 parseDate 와 같은 규칙)"""
    y = int(today[:4])
    for yy in (y - 1, y, y + 1):
        try:
            day = date(yy, mo, d).isoformat()
        except ValueError:
            continue
        if day >= add_days(today, -NEAR_BACK):
            return day
    return None


def is_workday(day: str, holidays) -> bool:
    """월~금이면서 공휴일이 아닌 날(소정근로일)."""
    return 1 <= dow_of(day) <= 5 and day not in holidays
