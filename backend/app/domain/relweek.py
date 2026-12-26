"""상대 날짜(v5.2): 이번 주·다음 주(담주·차주)·지난주(저번 주·전주)·다다음 주와 그 요일을 서버가 계산한다.
주는 월요일 시작이다. "다음 주 X요일" = 다음 주 월요일 + 요일 순서(월 0 … 일 6). 다가오는 요일에 7일을 더하지 않는다
(토요일에 다가오는 수요일은 이미 다음 주라 한 주가 밀리던 문제).
"""
import re

from app.domain.dates import add_days, dow_of, monday_of

WD = "월화수목금토일"
DOW_KO = ["일", "월", "화", "수", "목", "금", "토"]
# 긴 말부터(지지난 ⊃ 지난, 다다음 ⊃ 다음)
_WEEK = [(-2, r"지지난\s*주"), (2, r"다다음\s*주"), (-1, r"지난\s*주|저번\s*주|전주(?!\s*대비)"), (1, r"다음\s*주|담주|차주|오는\s*주"), (0, r"이번\s*주|금주")]
_DAY = re.compile(r"([월화수목금토일])\s*요일")


def week_offset(text: str):
    t = text or ""
    for off, rx in _WEEK:
        if re.search(rx, t):
            return off
    return None


def week_range(today: str, off: int) -> tuple:
    mon = add_days(monday_of(today), 7 * off)
    return mon, add_days(mon, 6)


def week_day(today: str, off: int, wd: str) -> str:
    """off 주의 wd 요일(월~일)."""
    return add_days(week_range(today, off)[0], WD.index(wd))


def rel_day(text: str, today: str):
    """'다음 주 수요일'·'담주 화요일'·'지난주 금요일'·'이번 주 목요일' → 날짜. 주 표현과 요일이 함께 있을 때만."""
    off, m = week_offset(text), _DAY.search(text or "")
    if off is None or not m:
        return None
    return week_day(today, off, m.group(1))


def _month(today: str, off: int) -> tuple:
    y, mo = int(today[:4]), int(today[5:7]) + off
    while mo < 1:
        y, mo = y - 1, mo + 12
    while mo > 12:
        y, mo = y + 1, mo - 12
    first = f"{y:04d}-{mo:02d}-01"
    return first, add_days(add_days(first, 32)[:8] + "01", -1)


def text_range(text: str, today: str):
    """문장에 적힌 상대 기간 → (from, to). 없으면 None. 주+요일이면 그 하루."""
    t = text or ""
    off = week_offset(t)
    if off is not None:
        d = rel_day(t, today)
        return (d, d) if d else week_range(today, off)
    for rx, m in ((r"지난\s*달|저번\s*달|전월|지난달", -1), (r"다음\s*달|담달", 1), (r"이번\s*달|이달|금월", 0)):
        if re.search(rx, t):
            return _month(today, m)
    for rx, n in ((r"그저께|그제", -2), (r"어제", -1), (r"오늘|금일", 0), (r"내일", 1), (r"모레", 2)):
        if re.search(rx, t):
            d = add_days(today, n)
            return d, d
    return None


def label(d: str) -> str:
    return f"{d}({DOW_KO[dow_of(d)]})"


def table(today: str) -> str:
    """프롬프트에 넣는 상대 기간 표(지난 날짜 포함)."""
    rows = [f"오늘 {label(today)}"]
    for off, name in ((0, "이번 주"), (1, "다음 주(담주·차주)"), (-1, "지난주(저번 주·전주)"), (2, "다다음 주"), (-2, "지지난주")):
        a, b = week_range(today, off)
        days = " ".join(f"{WD[i]} {add_days(a, i)}" for i in range(7)) if off in (0, 1, -1) else ""
        rows.append(f"{name} {a}~{b}" + (f" ({days})" if days else ""))
    for m, name in ((0, "이번 달"), (-1, "지난달"), (1, "다음 달")):
        a, b = _month(today, m)
        rows.append(f"{name} {a}~{b}")
    return " / ".join(rows)
