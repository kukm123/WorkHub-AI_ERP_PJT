"""
한국어 마감일 해석(규칙 기반). PJT 명령 `/할일 ... ~12/20` 의 마감일에 쓴다.
일정 문장 해석(parseSched)은 my AI 쪽에서 Claude 가 맡고, 여기서는 마감일만 다룬다(parseDue 328~366행).
구현 시점: Phase 5
"""
import re

from app.domain.dates import add_days, dow_of, is_date, safe_date

_DOW = "월화수목금토일"


def parse_due(s: str, today: str) -> str | None:
    """'12/20', '12월 18일', '2026-12-20', '오늘', '내일', '모레', '금요일'(다가오는) → YYYY-MM-DD. 못 읽으면 None."""
    s = (s or "").strip()
    if not s:
        return None
    if is_date(s):
        return s
    if s in ("오늘",):
        return today
    if s == "내일":
        return add_days(today, 1)
    if s == "모레":
        return add_days(today, 2)
    m = re.fullmatch(r"(\d{1,2})(?:[/.\-]|월\s*)(\d{1,2})일?", s)
    if m:
        mo, d = int(m.group(1)), int(m.group(2))
        if not (1 <= mo <= 12 and 1 <= d <= 31):
            return None
        y = int(today[:4])
        day = safe_date(y, mo, d)
        if day < today:
            day = safe_date(y + 1, mo, d)
        return day
    m = re.fullmatch(r"([월화수목금토일])(요일)?", s)
    if m:
        target = _DOW.index(m.group(1))          # 0=월
        cur = (dow_of(today) + 6) % 7            # dow_of: 0=일 → 월=0 기준으로 변환
        return add_days(today, (target - cur) % 7 or 7)
    return None
