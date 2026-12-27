"""직전 휴가 되묻기에 대한 짧은 답을 이어서 처리한다.

'/연차 금요일' 다음에 '12월 18일'만 오면 모델이 새 질문으로 보고 '무엇을 도와드릴까요'로 되묻는다.
날짜·연차/반차만 온 경우는 규칙을 먼저 적용하고, 날을 다시 물을 때는 그달 달력을 붙인다.
"""
import calendar
import re

from app.domain.dates import add_days, dow_of, is_workday, near_date
from app.domain.nlparse import parse_due
from app.domain.relweek import week_day

_DOW = "일월화수목금토"
_LEAVE = re.compile(r"연차|반차|휴가|/연차|/오전반차|/오후반차|/반차|/보상휴가")
# 되묻기. '날짜로 무엇을' 같은 새 메뉴는 여기 안 걸린다.
_ASKED = re.compile(r"알려\s*주|어느\s*날|어떤\s*날|며칠인지|날짜를|날을\s*(?:알려|고르|선택)|요일인지|오전반차인가요|오후반차인가요|반차인지|종일\s*연차")
_DATE_ASK = re.compile(r"어느\s*날|어떤\s*날|며칠인지|날짜를\s*(?:알려|정|고르|선택)|날을\s*(?:알려|고르|선택)|요일인지|언제(?:를|가)?\s*알려")
_NOT_SLOT = re.compile(r"[?？]|뭐|무엇|어떻게|왜|보여|조회|찍어")
_FILLER = re.compile(r"(?:으로|로요|요|입니다|이에요|예요|할게요|할께|할게|쓸게요|쓸게|쓸래|신청|부탁(?:해(?:요|주세요)?)?|해\s*주세요|해주세요|해줘|좀|그냥|[은는이가을를에의]|[.!,~\s])+")
_WORDS = ("오전반차", "오후반차", "보상휴가", "반차", "연차", "휴가", "종일", "보상", "오전", "오후")


def _ymd(y: int, mo: int, d: int, today: str) -> str | None:
    if not (1 <= mo <= 12 and 1 <= d <= 31):
        return None
    if d > calendar.monthrange(y, mo)[1]:
        return None
    day = f"{y:04d}-{mo:02d}-{d:02d}"
    if day < today:
        y += 1
        if d > calendar.monthrange(y, mo)[1]:
            return None
        day = f"{y:04d}-{mo:02d}-{d:02d}"
    return day


def mentioned(text: str, today: str) -> list[str]:
    """문장에 적힌 날짜를 나온 순서대로. '1/1(공휴일)'처럼 지난 달은 다음 해로 넘긴다."""
    out, seen = [], set()
    for m in re.finditer(r"(\d{4})-(\d{2})-(\d{2})|(\d{1,2})\s*월\s*(\d{1,2})\s*일?|(\d{1,2})\s*[/.]\s*(\d{1,2})", text or ""):
        if m.group(1):
            day = _ymd(int(m.group(1)), int(m.group(2)), int(m.group(3)), "0000-01-01")
            if day and day < today:
                day = None
        else:
            mo = int(m.group(4) or m.group(6))
            d = int(m.group(5) or m.group(7))
            day = _ymd(int(today[:4]), mo, d, today)
        if not day or day in seen:
            continue
        if re.search(r"오늘\s*[\(（]?\s*$", (text or "")[max(0, m.start() - 6):m.start()]):
            continue
        seen.add(day)
        out.append(day)
    return out


def text_holidays(text: str, today: str) -> list[str]:
    """모델이 '1/1(공휴일)'처럼 적어 준 날. 저장소 공휴일과 합쳐 달력에서 고르지 않게 한다."""
    out = []
    for m in re.finditer(r"(\d{1,2})\s*[/월]\s*(\d{1,2})\s*일?\s*(?:\(|\[)?\s*공휴일", text or ""):
        day = _ymd(int(today[:4]), int(m.group(1)), int(m.group(2)), today)
        if day:
            out.append(day)
    return out


def _span_date(text: str, today: str, hints: list[str]) -> tuple[str | None, tuple[int, int] | None]:
    """슬롯 문장 안의 날짜 하나와 그 위치. 날짜가 둘 이상이면 (None, None) — 기간은 모델에 맡긴다."""
    patterns = [
        r"\d{4}-\d{2}-\d{2}",
        r"\d{1,2}\s*월\s*\d{1,2}\s*일?",
        r"\d{1,2}\s*[/.]\s*\d{1,2}",
        r"(?:이번\s*주|금주|다음\s*주|담주|차주|다다음\s*주)?\s*[월화수목금토일]요일",
        r"오늘|내일|모레",
        r"(?<![월\d])(\d{1,2})\s*일(?!차)",
    ]
    m = None
    for p in patterns:
        hits = list(re.finditer(p, text))
        if len(hits) > 1:
            return None, None
        if hits:
            m = hits[0]
            break
    if m is None:
        return None, None
    raw = re.sub(r"\s+", "", m.group(0))
    day = None
    bare = re.fullmatch(r"(\d{1,2})일", raw)
    if bare:
        dd = int(bare.group(1))
        for h in hints:
            if int(h[8:10]) == dd:
                day = h
                break
        if not day and hints:
            day = _ymd(int(hints[0][:4]), int(hints[0][5:7]), dd, today)
        elif not day:
            day = _ymd(int(today[:4]), int(today[5:7]), dd, today)
    else:
        wk = re.fullmatch(r"(이번주|금주|다음주|담주|차주|다다음주)?([월화수목금토일])요일", raw)
        if wk:                                          # v5.2 주 표현이 있으면 월요일 시작 주로 계산(다가오는 요일 + 7 은 토요일에 한 주 밀림)
            off = {"이번주": 0, "금주": 0, "다음주": 1, "담주": 1, "차주": 1, "다다음주": 2}.get(wk.group(1) or "")
            day = week_day(today, off, wk.group(2)) if off is not None else parse_due(wk.group(2) + "요일", today)
        else:
            md = re.fullmatch(r"(\d{1,2})(?:월|[/.])(\d{1,2})일?", raw)
            day = near_date(int(md[1]), int(md[2]), today) if md else parse_due(raw, today)
    if not day:
        return None, None
    return day, m.span()


def _kind(text: str) -> tuple[str | None, bool, bool]:
    """(day|am|pm|half|None, 연차에 보상 표식, 보상휴가 자체)."""
    t = text or ""
    comp_leave = "보상휴가" in t or "/보상휴가" in t
    body = t.replace("보상휴가", "").replace("/보상휴가", "")
    comp = (not comp_leave) and ("보상" in body)
    if "오전반차" in t or "/오전반차" in t or ("오전" in t and "반차" in t):
        return "am", comp, comp_leave
    if "오후반차" in t or "/오후반차" in t or ("오후" in t and "반차" in t):
        return "pm", comp, comp_leave
    if "반차" in t or "/반차" in t:
        return "half", comp, comp_leave
    if "/연차" in t or "연차" in body or "휴가" in body or "종일" in t:
        return "day", comp, comp_leave
    if comp_leave:
        return "day", False, True
    return None, False, False


def _slot(text: str, today: str, hints: list[str], half: bool = False) -> dict | None:
    """half: 직전 답이 오전·오후를 물었으면 '오후' 한마디도 반차 답으로 읽는다."""
    raw = (text or "").strip()
    if not raw or len(raw) > 40 or raw.startswith("/") or _NOT_SLOT.search(raw):
        return None
    day, span = _span_date(raw, today, hints)
    if re.search(r"\d{1,2}\s*월\s*\d{1,2}|\d{1,2}\s*[/.]\s*\d{1,2}|\d{4}-\d{2}-\d{2}", raw) and not day and span is None:
        return None
    kind, comp, comp_leave = _kind(raw)
    if half and kind is None and ("오전" in raw) != ("오후" in raw):
        kind = "am" if "오전" in raw else "pm"
    rest = raw
    if span:
        rest = rest[:span[0]] + " " + rest[span[1]:]
    for w in _WORDS:
        rest = rest.replace(w, " ")
    rest = _FILLER.sub("", rest)
    if rest:
        return None
    if kind is None and not day and not comp_leave:
        return None
    return {"kind": kind, "date": day, "comp": comp, "comp_leave": comp_leave}


def _last_assistant(history) -> str:
    for h in reversed(history or []):
        if h.get("role") == "assistant" and str(h.get("text") or "").strip():
            return str(h.get("text"))
    return ""


def _pending(history, today: str) -> dict | None:
    a = _last_assistant(history)
    if not a or not _ASKED.search(a) or ("실행" in a and "눌러" in a):
        return None
    users = [str(h.get("text") or "") for h in (history or []) if h.get("role") == "user"]
    if not _LEAVE.search(a + "\n" + "\n".join(users[-4:])):
        return None
    if any(_LEAVE.search(u) and re.search(r"\d\s*(?:시간|분|시)", u) for u in users[-3:]):      # 시간 단위 보상휴가는 종일로 바꾸지 않게 모델에 맡긴다
        return None
    kind, comp, comp_leave = None, False, False
    for u in reversed(users):
        k, c, cl = _kind(u)
        if k or cl:
            kind, comp, comp_leave = k, c, cl
            break
    return {"kind": kind, "comp": comp, "comp_leave": comp_leave, "assistant": a, "hints": mentioned(a, today)}


def _context_date(history, today: str, hints: list[str]) -> str | None:
    for h in reversed(history or []):
        if h.get("role") != "user":
            continue
        day, _ = _span_date(str(h.get("text") or ""), today, hints)
        if day:
            return day
    return hints[0] if len(hints) == 1 else None


def label(day: str) -> str:
    return f"{int(day[5:7])}월 {int(day[8:10])}일({_DOW[dow_of(day)]})"


def asks_date(text: str) -> bool:
    """답이 날을 다시 묻고 있으면 달력을 붙인다. 실행 안내·잔여 조회에는 붙이지 않는다."""
    t = text or ""
    if not t or ("실행" in t and "눌러" in t):
        return False
    return bool(_DATE_ASK.search(t))


def picker_for(text: str, today: str, holidays, leave: bool | None = None, focus: str | None = None) -> dict:
    marks = [d for d in mentioned(text, today) if today <= d <= add_days(today, 62)]   # v5.4 예시 날짜로 1년 뒤 달을 열지 않는다
    named = text_holidays(text, today)
    if focus:
        y, m = int(focus[:4]), int(focus[5:7])
    elif marks:
        y, m = int(marks[0][:4]), int(marks[0][5:7])
    else:
        y, m = int(today[:4]), int(today[5:7])
    if leave is None:
        leave = bool(_LEAVE.search(text or ""))
    end = add_days(today, 70)
    hols = sorted({h for h in (set(holidays or []) | set(named)) if today <= h <= end})
    return {"year": y, "month": m, "marks": marks, "holidays": hols, "min": today, "max": add_days(today, 62), "off": bool(leave)}


def resolve(text: str, history, today: str, holidays) -> dict | None:
    """짧은 후속이 직전 휴가 되묻기의 답이면 {reply, proposal?, pick?}. 아니면 None."""
    pend = _pending(history, today)
    if not pend:
        return None
    slot = _slot(text, today, pend["hints"], half="오전반차인가요" in pend["assistant"])
    if not slot:
        return None
    kind = slot["kind"] or pend["kind"]
    comp = slot["comp"] or pend["comp"]
    comp_leave = slot["comp_leave"] or pend["comp_leave"]
    day = slot["date"] or _context_date(history, today, pend["hints"])
    if day and not is_workday(day, set(holidays or [])):
        return {"reply": f"{label(day)}은 휴일(주말·공휴일)이라 휴가를 쓸 수 없습니다. 다른 날을 골라 주세요.",
                "pick": picker_for(pend["assistant"], today, holidays, leave=True, focus=day)}
    if not day:
        return {"reply": "어느 날인지 알려 주세요. 아래 달력에서 고르셔도 됩니다.",
                "pick": picker_for(pend["assistant"] or text, today, holidays, leave=True)}
    if kind == "half":
        return {"reply": f"{label(day)}은 오전반차인가요, 오후반차인가요?"}
    if not comp_leave and kind is None:
        return {"reply": f"{label(day)}은 종일 연차인가요, 오전반차인가요, 오후반차인가요?"}
    cmd, name, extra = "/연차", "연차 1일", ""
    if comp_leave:
        cmd, name = "/보상휴가", "보상휴가"
        if kind == "am":
            extra, name = " 오전", "보상휴가 오전반차 0.5일"
        elif kind == "pm":
            extra, name = " 오후", "보상휴가 오후반차 0.5일"
    elif kind == "am":
        cmd, name = "/오전반차", "오전반차 0.5일"
    elif kind == "pm":
        cmd, name = "/오후반차", "오후반차 0.5일"
    elif comp:
        extra, name = " 보상", "보상휴가 1일"
        cmd = "/연차"
    args = day + extra
    summary = f"{label(day)} {name} 신청"
    return {"reply": f"{summary}을 제안드릴게요. 아래 [실행]을 눌러 주세요.",
            "proposal": {"command": cmd, "args": args, "summary": summary}}
