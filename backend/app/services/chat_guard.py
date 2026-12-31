"""my AI 답 정리(v5.2): 모델이 남긴 계획 문구·도구 이름·프롬프트 구역 이름·영어 문장을 거르고,
날짜는 서버가 계산한 상대 기간(app.domain.relweek)으로 바로잡고, 조회 결과로 짧은 한국어 답을 만든다.
저장은 하지 않는다(조회와 제안만). bot_service._system_rounds 가 쓴다.
"""
import re

from app.domain import relweek as RW
from app.domain.dates import add_days, is_date

# ---------- 계획 문구 ----------
# 예: [schedule 조회 필요: 2026-12-27 ~ 2026-12-27] · [lookup_stock 호출 필요 — 전체 재고 현황 조회] · [todo 조회 필요]
PLAN = re.compile(r"\[[^\[\]\n]{0,200}?(?:조회|호출)\s*(?:이\s*)?필요[^\[\]\n]{0,200}\]")
TOOL_NAMES = ("lookup_my_info", "lookup_stock", "lookup_pjt", "lookup_pjt_thread", "propose_entry", "propose_command", "make_dashboard", "route_general", "tool_choice", "tool_use", "tool_result")
SECTIONS = ("현재 정보", "확인 카드로 처리하는 일", "의도 판단", "할 수 있는 일", "할 수 없는 일", "일정·투두 등록", "my AI 에서 아직 처리하지 않는 일", "이번 턴", "이번 턴: 웹 검색 없음", "상대 날짜", "날짜표", "날짜 표", "상대 기간", "규칙", "답변 규칙", "답 규칙", "제안 규칙", "출력", "말투", "주의")
_SECTION = re.compile(r"\[(?:" + "|".join(map(re.escape, SECTIONS)) + r")\]\s*(?:에\s*따르면|을\s*보면|를\s*보면|기준으로|에는|에 있는|에서|으로|의|에|을|를|로)?\s*,?\s*")
_TOOL = re.compile(r"`?\b(?:" + "|".join(TOOL_NAMES) + r")\b`?(?:\s*\([^)\n]{0,80}\))?(?:\s*(?:도구|tool))?\s*(?:을|를|로|으로|에서|이|가|은|는)?\s*(?:호출|사용|조회)?(?:해서|하여|하고|해|합니다|했습니다|할게요|하겠습니다)?", re.I)
TOPICS = ("punches", "week", "leave", "ot", "schedule", "todo", "expense")
_TOPIC_KO = {"출퇴근": "punches", "출근": "punches", "퇴근": "punches", "근태": "punches", "주간": "week", "근무": "week", "지각": "week",
             "휴가": "leave", "연차": "leave", "연장": "ot", "일정": "schedule", "캘린더": "schedule", "투두": "todo", "할 ?일": "todo", "경비": "expense"}
# 조회를 미루는 말("조회해 드릴게요", "근태 탭을 보세요") — 조회 뒤에 이렇게 답하면 서버가 결과로 답을 만든다.
BLOCKED = re.compile(r"조회해\s*드릴(?:게요|까요)|조회하겠습니다|확인해\s*드릴(?:게요|까요)|확인하겠습니다|찾아\s*드릴게요|살펴보겠습니다|잠시만\s*기다려|기다려\s*주세요|"
                     r"(?:아직\s*)?(?:조회|확인)\s*중(?:이니|입니다|이에요|이에요|예요|이라)|"
                     r"(?:근태|캘린더|투두|경비|재고|PJT|일정)\s*(?:탭|화면|메뉴)(?:을|를|에서)?\s*(?:확인|보|열어)")


def plans(text: str) -> list:
    return PLAN.findall(text or "")


def _english(line: str) -> bool:
    letters = [c for c in line if c.isalpha()]
    if len(letters) < 8:
        return False
    latin = sum(1 for c in letters if c.isascii())
    return latin / len(letters) > 0.6 and len(re.findall(r"[A-Za-z]{2,}", line)) >= 3


def scrub(text: str) -> str:
    """계획 문구·도구 이름·구역 이름·영어 계획 문장을 지운 답."""
    t = PLAN.sub("", text or "")
    t = _SECTION.sub("", t)
    t = _TOOL.sub("", t)
    lines = [ln for ln in t.split("\n") if not _english(ln)]
    t = "\n".join(re.sub(r"[ \t]{2,}", " ", ln).rstrip() for ln in lines)
    t = re.sub(r"\n{3,}", "\n\n", t).strip()
    return "" if re.fullmatch(r"[\s.,:;·—\-()\[\]]*", t) else t


def blocked(text: str) -> bool:
    t = (text or "").strip()
    return not t or bool(BLOCKED.search(t)) or bool(PLAN.search(t))


# ---------- 날짜 ----------
_REL_RX = [rx for _, rx in RW._WEEK] + [r"지난\s*달|저번\s*달|전월", r"다음\s*달|담달", r"이번\s*달|이달|금월",
                                       r"그저께|그제", r"어제", r"오늘|금일", r"내일", r"모레"]
_NUMERIC = re.compile(r"\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\s*월\s*\d{1,2}\s*일?|(?<![\d:])\d{1,2}\s*/\s*\d{1,2}(?![\d:])|"
                      r"(?:^|(?<=\s))(?<!연차 )(?<!휴가 )(?<!반차 )\d{1,2}\s*일(?=\s|$|[에은는이부까,])(?!\s*(?:간|치|차|동안|만|씩))")


def numeric_date(text: str) -> bool:
    return bool(_NUMERIC.search(text or ""))


def rel_count(text: str) -> int:
    return sum(1 for rx in _REL_RX if re.search(rx, text or ""))


_MD = r"(?<![\d/])(\d{1,2})\s*(?:/|월\s*)(\d{1,2})(?![\d/])\s*일?"


def num_range(text: str, today: str):
    """v5.5b 문장에 적은 숫자 날짜: '12/15' · '12월 15일' · '12/14~12/20' → (from, to). 없거나 잘못된 날짜면 None."""
    import datetime as _dt
    got = []
    for m in re.finditer(_MD, text or ""):
        mo, d = int(m.group(1)), int(m.group(2))
        base = _dt.date.fromisoformat(today)
        try:                                              # 오늘과 가장 가까운 해(12월에 '1/3'은 다음 해)
            got.append(min((_dt.date(y, mo, d) for y in (base.year - 1, base.year, base.year + 1)), key=lambda x: abs((x - base).days)).isoformat())
        except ValueError:
            return None
    if not got:
        return None
    return (got[0], got[0]) if len(got) == 1 else (min(got[:2]), max(got[:2]))


def want(text: str, today: str):
    """문장이 상대 기간 하나만 말했고 숫자 날짜는 없을 때 그 기간(from, to). 아니면 None(모델 값을 존중)."""
    if not text or numeric_date(text) or rel_count(text) != 1:
        return None
    return RW.text_range(text, today)


def md(d: str) -> str:
    return f"{int(d[5:7])}월 {int(d[8:10])}일"


def _day_rx(d: str) -> str:
    m, dd = int(d[5:7]), int(d[8:10])
    return (rf"{d}(?:\([월화수목금토일]\))?|(?<!\d){m}\s*월\s*{dd}\s*일(?:\s*\([월화수목금토일]\))?|"
            rf"(?<![\d/]){m}/{dd}(?![\d/])(?:\s*\([월화수목금토일]\))?")


def _like(s: str, right: str) -> str:
    """s 와 같은 표기로 right 를 적는다."""
    suf = f"({RW.DOW_KO[RW.dow_of(right)]})" if "(" in s else ""
    gap = " " if suf and " (" in s else ""
    if re.match(r"\d{4}-", s):
        return right + suf
    if "월" in s:
        return f"{int(right[5:7])}월 {int(right[8:10])}일" + gap + suf
    return f"{int(right[5:7])}/{int(right[8:10])}" + gap + suf


def swap_dates(text: str, swaps) -> str:
    """잘못 말한 날짜 → 서버 계산 날짜(같은 표기로). 한 번에 치환해 서로 바뀌는 경우에도 꼬이지 않게 한다."""
    t = text or ""
    seen = {}
    for w, r in swaps or []:
        if is_date(w or "") and is_date(r or "") and w != r and w not in seen:
            seen[w] = r
    if not seen:
        return t
    by_md = {(int(w[5:7]), int(w[8:10])): w for w in seen}

    def rep(mt):
        s = mt.group(0)
        if re.match(r"\d{4}-", s):
            w = s[:10]
        else:
            n = re.findall(r"\d+", s)
            w = by_md.get((int(n[0]), int(n[1])))
        r = seen.get(w)
        return _like(s, r) if r else s
    return re.sub("|".join(f"(?:{_day_rx(w)})" for w in seen), rep, t)


_PAIR = re.compile(r"(\d{4}-\d{2}-\d{2})(?:\([월화수목금토일]\))?\s*~\s*(\d{4}-\d{2}-\d{2})(?:\([월화수목금토일]\))?|"
                   r"(\d{1,2})\s*월\s*(\d{1,2})\s*일(?:\s*\([월화수목금토일]\))?\s*~\s*(?:(\d{1,2})\s*월\s*)?(\d{1,2})\s*일(?:\s*\([월화수목금토일]\))?|"
                   r"(?<![\d/])(\d{1,2})/(\d{1,2})(?:\s*\([월화수목금토일]\))?\s*~\s*(\d{1,2})/(\d{1,2})(?![\d/])(?:\s*\([월화수목금토일]\))?")


def _near(today: str, m: int, d: int):
    y = int(today[:4])
    best = None
    for yy in (y - 1, y, y + 1):
        s = f"{yy:04d}-{m:02d}-{d:02d}"
        if is_date(s):
            gap = abs((int(s[:4]) * 372 + int(s[5:7]) * 31 + int(s[8:10])) - (y * 372 + int(today[5:7]) * 31 + int(today[8:10])))
            if best is None or gap < best[0]:
                best = (gap, s)
    return best[1] if best else None


def fix_ranges(text: str, rng, today: str) -> str:
    """답 속 날짜 범위가 문장의 상대 기간(여러 날)과 다르면 서버 계산으로 고친다."""
    if not rng or rng[0] == rng[1]:
        return text
    a, b = rng

    def rep(mt):
        g = mt.groups()
        if g[0]:
            return mt.group(0) if (g[0], g[1]) == (a, b) else f"{a}~{b}"
        if g[2]:
            x = _near(today, int(g[2]), int(g[3]))
            y = _near(today, int(g[4] or g[2]), int(g[5]))
            if (x, y) == (a, b):
                return mt.group(0)
            return f"{md(a)} ~ {md(b)}"
        x, y = _near(today, int(g[6]), int(g[7])), _near(today, int(g[8]), int(g[9]))
        if (x, y) == (a, b):
            return mt.group(0)
        return f"{int(a[5:7])}/{int(a[8:10])}~{int(b[5:7])}/{int(b[8:10])}"
    return _PAIR.sub(rep, text)


# ---------- 도구 인자 보정 ----------
def fix_lookup(inp: dict, said: str, today: str):
    """lookup_my_info from/to 를 문장의 상대 기간으로. (새 입력, [(틀린, 맞는)])"""
    inp = dict(inp or {})
    rng = want(said, today)
    if not rng or inp.get("topic") == "todo":
        return inp, []
    a, b = str(inp.get("from") or ""), str(inp.get("to") or inp.get("from") or "")
    if (a, b) == rng:
        return inp, []
    inp["from"], inp["to"] = rng
    return inp, [(a, rng[0]), (b, rng[1])] if is_date(a) and is_date(b) else []


def fix_entry(inp: dict, said: str, today: str):
    inp = dict(inp or {})
    rng = want(said, today)
    if not rng or rng[0] != rng[1]:
        return inp, []
    d, old = rng[0], str(inp.get("date") or "")
    if old == d:
        return inp, []
    inp["date"] = d
    if inp.get("end_date") and str(inp["end_date"]) < d:
        inp.pop("end_date")
    return inp, [(old, d)] if is_date(old) else []


LEAVE_CMDS = ("/연차", "/오전반차", "/오후반차", "/보상휴가")
HALF_CMDS = ("/오전반차", "/오후반차")
_ARG_DATE = re.compile(r"\d{4}-\d{2}-\d{2}|(?<![\d:])\d{1,2}/\d{1,2}(?![\d:])|오늘|내일|모레|어제")


def _arg_day(tok: str, today: str):
    if is_date(tok):
        return tok
    if "/" in tok:
        m, d = tok.split("/")
        return _near(today, int(m), int(d))
    return add_days(today, {"오늘": 0, "내일": 1, "모레": 2, "어제": -1}[tok])


def _ot_reason(args: str) -> str:
    """/연장 인자: 날짜·시간 뒤에 남은 글이 있는데 '사유'가 없으면 앞에 '사유'를 붙인다."""
    if not args or "사유" in args:
        return args
    m = re.match(r"^\s*((?:\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}|오늘|어제|내일|그제)\s+)?"
                 r"(\d{1,2}:\d{2}\s*~\s*\d{1,2}:\d{2}|\d+(?:\.\d+)?\s*시간(?:\s*\d+\s*분)?|\d+\s*분|\d+(?:\.\d+)?)(?=\s|$)\s*(.*)$", args)
    if not m or not m.group(3).strip():
        return args
    return f"{(m.group(1) or '')}{m.group(2)} 사유 {m.group(3).strip()}".strip()


def _half_text(t: str) -> str:
    """반차 문구의 일수를 0.5일로."""
    t = re.sub(r"(반차[^\n.]{0,12}?)(?<![\d.월/])1\s*일(?!\s*\()", r"\g<1>0.5일", t or "")
    t = re.sub(r"(?<![\d.월/\s])\s?1\s*일\s*(차감|사용|신청)", r" 0.5일 \1", t)
    return t


def fix_command(inp: dict, said: str, today: str):
    """propose_command 인자: 휴가·연장 날짜를 문장의 상대 날짜로, 반차 일수 0.5일, 연장 사유 형식. (새 입력, swaps)"""
    inp = dict(inp or {})
    cmd = str(inp.get("command") or "").strip()
    args, summary, swaps = str(inp.get("args") or "").strip(), str(inp.get("summary") or ""), []
    if cmd in LEAVE_CMDS + ("/연장",):
        rng = want(said, today)
        toks = _ARG_DATE.findall(args)
        if rng and rng[0] == rng[1] and len(toks) <= 1:
            d = rng[0]
            if not toks:
                args = f"{d} {args}".strip()
            else:
                old = _arg_day(toks[0], today)
                if old != d:
                    args = args.replace(toks[0], d, 1)
                    if old:
                        swaps.append((old, d))
            if swaps:
                summary = swap_dates(summary, swaps)
            if d not in summary and md(d) not in summary and not re.search(r"\d", summary.split(" ")[0] if summary else ""):
                summary = f"{md(d)} {summary}".strip()
    if cmd == "/연장":
        args = _ot_reason(args)
    if cmd in HALF_CMDS:
        summary = _half_text(summary)
        if "0.5일" not in summary:
            summary = (summary + " (0.5일)").strip()
    inp["args"], inp["summary"] = args, summary
    return inp, swaps


def fix_reply(text: str, said: str, today: str, swaps=(), half: bool = False) -> str:
    t = swap_dates(text, swaps)
    t = fix_ranges(t, want(said, today), today)
    if half:
        t = _half_text(t)
    return t


# ---------- 계획 문구 → 조회 ----------
def _range_of(s: str, said: str, today: str):
    iso = re.findall(r"\d{4}-\d{2}-\d{2}", s)
    if iso:
        return iso[0], iso[-1]
    r = RW.text_range(s, today)
    if r:
        return r
    return want(said, today) or RW.text_range(said, today)


def _q(s: str) -> str:
    m = re.search(r"q\s*[=:]\s*([^\]\n,;—]+)", s)
    return m.group(1).strip() if m else ""


def plan_call(found: list, said: str, today: str):
    """읽을 수 있는 계획 문구 → 도구 호출({name, input}). 등록·제안 계획은 None(모델에 다시 맡긴다)."""
    for s in found:
        body = s.strip("[]")
        head = re.split(r"[\s:—\-(]", body.strip(), maxsplit=1)[0].strip()
        if head in ("propose_entry", "propose_command", "make_dashboard", "route_general"):
            continue                                   # 등록·제안 계획은 서버가 대신하지 않는다(모델에 다시 맡김)
        if head == "lookup_stock" or (head not in TOOL_NAMES and re.search(r"재고|품목", body)):
            return {"name": "lookup_stock", "input": {"q": _q(body)}}
        if head == "lookup_pjt_thread" or (head not in TOOL_NAMES and THREAD.search(body)):
            return thread_call(said)
        if head == "lookup_pjt" or (head not in TOOL_NAMES and re.search(r"PJT|프로젝트", body, re.I)):
            return {"name": "lookup_pjt", "input": {"q": _q(body)}}
        topic = head if head in TOPICS else None
        if head == "lookup_my_info" or topic is None:
            for k, v in _TOPIC_KO.items():
                if re.search(k, body):
                    topic = v
                    break
            m = re.search(r"topic\s*[=:]\s*(\w+)", body)
            if m and m.group(1) in TOPICS:
                topic = m.group(1)
            if topic is None and head == "lookup_my_info":
                topic = guess_topic(said)
        if topic:
            inp = {"topic": topic}
            if topic != "todo":
                r = _range_of(body, said, today)
                if r:
                    inp["from"], inp["to"] = r
            return {"name": "lookup_my_info", "input": inp}
    return None


REGISTER = re.compile(r"등록|잡아|추가|넣어|만들어|신청|올려|예약|기록해|입력해|찍어")
# v5.7b PJT 대화 스레드 조회(할 일과 다르다). '연결해 줘'·'정리해 줘'도 먼저 그 스레드를 읽는다(저장은 확인 카드로만)
THREAD = re.compile(r"스레드|쓰레드|대화방|답글")
_MY_REPLY = re.compile(r"답글\s*스레드|내\s*답글|참여한\s*답글|답글\s*(단|달았)|내가\s*(쓴|단)\s*답글")


def _named_register(s: str) -> str:
    """'테스트 등록 프로젝트'처럼 이름에 든 '등록'은 등록 요청이 아니다."""
    return re.sub(r"등록\s*(?=프로젝트|PJT)", "", s or "", flags=re.I)


def thread_call(said: str) -> dict:
    return {"name": "lookup_pjt_thread", "input": {"q": (said or "")[:80], "mine": bool(_MY_REPLY.search(said or ""))}}


def guess_topic(said: str):
    s = said or ""
    for rx, topic in ((r"경비|지출|영수증", "expense"), (r"할\s*일|투두|todo", "todo"), (r"일정|캘린더|스케줄|미팅|회의", "schedule"),
                      (r"연장", "ot"), (r"지각|조퇴|근무\s*(시간|현황|내역|요약|상황)|주간|몇\s*시간\s*일했", "week"), (r"휴가|연차|반차|보상", "leave"),
                      (r"출근|퇴근|외근|근태|기록", "punches")):
        if re.search(rx, s, re.I):
            return topic
    return None


def guess(said: str, today: str):
    """마지막 수단: 사용자 문장에 맞는 조회(등록·신청 문장은 조회로 바꾸지 않는다)."""
    s = said or ""
    if THREAD.search(s) and not re.search(r"올려|남겨|공유해|게시해", s):
        return thread_call(s)
    if REGISTER.search(_named_register(s)):
        return None
    if re.search(r"재고|품목|몇\s*개\s*남", s):
        m = re.search(r"(.+?)\s*(?:재고|몇\s*개|남았|남은)", s)
        q = (m.group(1).strip() if m else "")
        q = "" if re.fullmatch(r"(전체|모든|우리|회사)?\s*", q) else q
        return {"name": "lookup_stock", "input": {"q": q[:40]}}
    if re.search(r"PJT|프로젝트", s, re.I) or (PJT_ASK.search(s) and not re.search(r"경비|연차|휴가|재고|투두", s)):
        return {"name": "lookup_pjt", "input": {"q": s[:60]}}        # v5.7c 문장째: 이름·코드가 있으면 그 프로젝트, 없으면 전체(진행 중이 하나면 그 프로젝트)
    topic = guess_topic(s)
    if not topic:
        return None
    return topic_call(s, topic, today)


PJT_ASK = re.compile(r"예산\s*(잔액|잔여|소진|얼마|현황|은|는)|잔액|소진율|투입\s*인력|발주\s*현황")
# v5.7c 한 문장에 구분이 둘 이상이면('이번주 내 투두와 캘린더 일정은?') 구분마다 조회해 머리글을 나눠 답한다
_MULTI = (("todo", r"할\s*일|투두|todo"), ("schedule", r"일정|캘린더|스케줄"), ("expense", r"경비"), ("leave", r"휴가|연차|반차"), ("ot", r"연장\s*(근무|신청)|야근"))


def guess_all(said: str, today: str) -> list:
    s = said or ""
    first = guess(s, today)
    if not first or first["name"] != "lookup_my_info":
        return [first] if first else []
    tops = [t for t, rx in _MULTI if re.search(rx, s, re.I)]
    if len(tops) < 2:
        return [first]
    return [topic_call(s, t, today) for t in sorted(tops, key=lambda t: re.search(dict(_MULTI)[t], s, re.I).start())]


def topic_call(s: str, topic: str, today: str) -> dict:
    inp = {"topic": topic}
    if topic != "todo":
        r = want(s, today) or num_range(s, today) or RW.text_range(s, today)   # v5.5b '12/15 출근 기록'은 그날(오늘로 바꾸지 않는다)
        if not r and topic in ("week", "schedule"):
            r = RW.week_range(today, 0)
        if not r and topic in ("expense", "ot", "leave"):
            r = RW._month(today, 0)
        if r:
            inp["from"], inp["to"] = r
    return {"name": "lookup_my_info", "input": inp}


# ---------- 조회 결과 → 답 ----------
def _short(d: str) -> str:
    s = str(d or "")
    return f"{int(s[5:7])}/{int(s[8:10])}{s[10:]}" if len(s) >= 10 and s[4] == "-" else s


def _span(out: dict) -> str:
    a, b = out.get("from"), out.get("to")
    if not a:
        return ""
    return _short(a) if a == b else f"{_short(a)}~{_short(b)}"


def _lines(rows, n=8) -> str:
    """v5.7c 번호 목록(한 줄에 하나). 다음 말 '1번'·이름으로 고르면 그 항목으로 이어 묻는다(list_pick)."""
    rows = [r for r in rows if r]
    more = f"\n외 {len(rows) - n}건" if len(rows) > n else ""
    return "\n".join(f"{i}. {r}" for i, r in enumerate(rows[:n], 1)) + more


def _lines_from(rows, start: int, n=12) -> tuple[str, int]:
    """v5.7e 한 답 안에서 프로젝트를 넘어 번호를 이어 매긴다(start 부터). (글, 다음 번호)"""
    rows = [r for r in rows if r]
    more = f"\n외 {len(rows) - n}건" if len(rows) > n else ""
    shown = rows[:n]
    return "\n".join(f"{start + i}. {r}" for i, r in enumerate(shown)) + more, start + len(shown)


# v5.7c 구분 머리글(답 맨 앞, 구분이 둘 이상이면 구분마다)
HEAD = {"todo": "✅ **투두**", "schedule": "📅 **캘린더**", "expense": "💰 **경비**", "leave": "🏖️ **휴가**", "ot": "🏖️ **휴가**", "pjt": "📁 **PJT**",
        "stock": "📦 **재고**"}


def _head(key, body: str) -> str:
    h = HEAD.get(key)
    return f"{h}\n{body}" if h and body else body


def _hm(m) -> str:
    m = int(m or 0)
    return f"{m // 60}시간 {m % 60}분" if m % 60 else f"{m // 60}시간"


def answer(reads: list, said: str = "") -> str:
    """조회 결과로 짧게 답한다. 비었으면 '없습니다'."""
    parts = []
    for name, out in reads:
        if not isinstance(out, dict):
            continue
        if out.get("error"):
            parts.append(str(out["error"]))
            continue
        if name == "lookup_stock":
            parts.append(_head("stock", _stock(out)))
        elif name == "lookup_pjt":
            parts.append(_head("pjt", _pjt(out, said)))
        elif name == "lookup_pjt_thread":
            parts.append(_head("pjt", _threads(out, said)))
        elif name == "lookup_my_info":
            parts.append(_mine(out, said))
    parts = [p for p in parts if p]
    return "\n\n".join(dict.fromkeys(parts)) or "조회 결과가 없습니다."


def _stock(o):
    if o.get("q"):
        it = o.get("item")
        if it:
            return f"{it['name']} 재고 {it['qty']}{it.get('unit') or ''}입니다." + (" (안전 재고 미만)" if it.get("low") else "")
        sim = o.get("similar") or []
        if sim:
            return f"'{o['q']}'와 같은 품목은 없고 비슷한 품목이 있습니다.\n" + _lines([f"{s['name']} {s['qty']}{s.get('unit') or ''}" for s in sim])
        return o.get("note") or f"'{o['q']}' 품목이 없습니다."
    if not o.get("count"):
        return o.get("note") or "등록된 재고가 없습니다."
    head = f"재고 품목 {o['count']}개" + (f"(부족 {o['low']}개)" if o.get("low") else "") + "입니다."
    return head + "\n" + _lines([f"{r['name']} {r['qty']}{r.get('unit') or ''}" + (" ⚠부족" if r.get("low") else "") for r in o.get("items") or []], 10)


_MONEY_Q = re.compile(r"예산|잔액|잔여|소진|집행|비용|얼마")


def _bul(rows) -> str:
    """고르는 목록이 아닌 상세 줄('- '): 다음 '1번'은 앞의 번호 목록(프로젝트)을 고른다."""
    return "\n".join(f"- {r}" for r in rows if r)


def _pjt_one(p, said) -> str:
    """한 프로젝트 상세(v5.7c): 예산을 물으면 항목별 배정·사용·잔여, 아니면 단계·인력·발주·예산 요약."""
    head = f"{p['code']} {p['name']} · {'완료' if p.get('closed') else '진행'} · {p.get('phase') or ''} · 예산 소진 {p.get('budget_used_pct', 0)}%"
    items = p.get("budget_items") or []
    if _MONEY_Q.search(said or "") and items:
        return head + "\n" + _bul([f"{b['name']} 배정 {b['alloc']} · 사용 {b['spent']} · 잔여 {b['left']}" for b in items])
    out = [head]
    if items:
        out.append("예산 항목\n" + _bul([f"{b['name']} 잔여 {b['left']} (사용 {b['used_pct']}%)" for b in items]))
    if p.get("people"):
        out.append("투입 인력 " + ", ".join(f"{x['name']}({x['role']} {x['rate']})" for x in p["people"][:8]))
    if p.get("orders", {}).get("count"):
        out.append(f"발주 {p['orders']['count']}건 · " + ", ".join(f"{k} {v}" for k, v in p["orders"]["by_status"].items()))
    if p.get("my_open_tasks"):
        out.append(f"내 할일 {p['my_open_tasks']}개")
    return "\n".join(out)


def _pjt(o, said=""):
    if not o.get("count"):
        return o.get("note") or "참여 중인 프로젝트가 없습니다."
    ps = o.get("projects") or []
    one = [p for p in ps if p.get("budget_items") is not None and (o.get("only") or len(ps) == 1)]
    if len(ps) == 1:
        return _pjt_one(ps[0], said)
    if one and o.get("only") and not re.search(r"목록|리스트|전체|모든|모두", said or ""):
        return "진행 중인 프로젝트가 하나라 그 프로젝트로 답합니다.\n" + _pjt_one(one[0], said)
    head = f"볼 수 있는 프로젝트 {o['count']}개(진행 {o.get('open', 0)}, 종료 {o.get('closed', 0)})입니다."
    rows = [f"{p['code']} {p['name']} · {'완료' if p.get('closed') else '진행'} · {p.get('phase') or ''} · 예산 {p.get('budget_used_pct', 0)}%"
            + (f" · 내 할일 {p['my_open_tasks']}" if p.get("my_open_tasks") else "") for p in ps]
    tail = "\n몇 번 프로젝트를 볼까요? 번호나 이름으로 답해 주세요." if _MONEY_Q.search(said or "") or re.search(r"인력|발주|단계", said or "") else \
        "\n번호나 이름으로 고르면 그 프로젝트를 자세히 알려 드려요."
    return head + "\n" + _lines(rows, 12) + tail


def _threads(o, said=""):
    """프로젝트 대화 스레드 조회 결과 → 답(할 일 건수가 아니라 스레드 이름·주제·글)."""
    if not o.get("projects"):
        return o.get("note") or "볼 수 있는 프로젝트가 없습니다."
    out, no = [], 1                     # v5.7e 번호는 프로젝트를 넘어 이어진다('2번' = 목록의 두 번째 줄)
    for p in o["projects"]:
        head = f"{p['code']} {p['name']}" + (" (완료·읽기 전용)" if p.get("closed") else "")
        tag = f"{p['code']} {p['name']}"
        th = p.get("thread")
        if "my_reply_threads" in p:
            rs = p["my_reply_threads"]
            body, no = _lines_from([f"{r['thread']} · {tag} · {r['who']} \"{r['text'][:40]}\" · 답글 {r['replies']}개 · 마지막 {r['last_reply']}" for r in rs], no, 8)
            out.append(f"{head} · 내가 참여한 답글 스레드 {len(rs)}개" + ("" if rs else "가 없습니다.") + ("\n" + body if rs else ""))
            continue
        if th:
            lines = [f"{head} {th['name']}" + (f" ({th['topic']})" if th.get("topic") else "") + (" · 보관됨" if th.get("archived") else "") +
                     (f" 최근 글 {len(th['messages'])}개" + (f"(이전 글 {th['more']}개 더 있음)" if th.get("more") else "") + "입니다." if th["messages"] else " 스레드에 글이 없습니다.")]
            for m in th["messages"]:
                lines.append(f"- {m['t'][5:]} {m['who']}: {m['text'][:80]}")
                for r in m.get("replies") or []:
                    lines.append(f"   ↳ {r['who']}: {r['text'][:60]}")
                if m.get("more_replies"):
                    lines.append(f"   ↳ 답글 {m['more_replies']}개 더")
            if th.get("tasks"):
                lines.append("이 스레드의 할 일: " + ", ".join(f"{t['title']}({t['status']}, {t['who']})" for t in th["tasks"][:6]))
            out.append("\n".join(lines))
            continue
        ts = p.get("threads") or []
        body, no = _lines_from([f"{t['name']} · {tag}" + (f" — {t['topic']}" if t.get("topic") else "") +
                                (" · 보관됨" if t.get("archived") else "") + f" · 글 {t['posts']}" +
                                (f" · 마지막 {t['last'][5:]}" if t.get("last") else "") + (" · 내가 씀" if t.get("i_wrote") else "") for t in ts], no, 12)
        out.append(f"{head} 스레드 {len(ts)}개입니다.\n" + body)
    if o.get("note"):
        out.append(o["note"])
    if re.search(r"연결|정리|해야", said or ""):
        out.append("스레드에 글을 올리려면 '○○ 스레드에 \"올릴 내용\" 올려 줘'처럼 말해 주세요. 확인 카드에서 [올리기]를 눌러야 올라갑니다.")
    return "\n\n".join(out)


def _mine(o, said):
    return _head(o.get("topic"), _mine_body(o, said))


MISSING_NAME = {"todo": "투두(할 일)", "schedule": "일정", "week": "근무 기록", "punches": "출퇴근 기록", "leave": "휴가 신청", "ot": "연장근무 신청"}


def _missing(topic, pre="") -> str:
    """v5.7e 화면 자료가 오지 않음(서버 조회 허용 꺼짐 + 캘린더근태 탭을 아직 안 엶): 있다·없다를 말하지 않는다."""
    name = MISSING_NAME.get(topic, "그")
    return (f"{pre}이 기기 화면에 아직 {name} 자료를 불러오지 않아 지금은 확인할 수 없습니다.\n"
            "- 캘린더근태 탭을 한 번 열면 그 자료로 답할 수 있습니다.\n"
            "- 설정 › 내 계정 › 'my AI 서버 조회 허용'을 켜면 탭을 열지 않아도 서버 기록으로 답합니다.")


def _mine_body(o, said):
    topic, span = o.get("topic"), _span(o)
    pre = f"{span} " if span else ""
    if o.get("missing") and not (topic == "leave" and o.get("balance")):
        return _missing(topic, pre)
    items = o.get("items")
    local = isinstance(items, list) and topic in ("week", "punches", "leave", "ot")
    if topic == "punches" and not local:
        rec = o.get("records") or []
        if not rec:
            return f"{pre}출퇴근 기록이 없습니다."
        return f"{pre}출퇴근 기록 {len(rec)}건입니다.\n" + _lines([f"{_short(r['date'])} {r['time']} {r['kind']}" + (f" · {r['place']}" if r.get("place") else "") for r in rec])
    if topic in ("week", "punches") and local:
        if not items:
            return f"{pre}근무 기록이 없습니다."
        if re.search(r"지각", said or ""):
            late = [x for x in items if x.get("late_min")]
            return (f"{pre}지각 {len(late)}일(합계 {sum(int(x['late_min']) for x in late)}분)입니다." if late else f"{pre}지각이 없습니다.") + \
                ("\n" + _lines([f"{_short(x['date'])} {x['late_min']}분" for x in late]) if late else "")
        total = sum(int(x.get("work_min") or 0) for x in items)
        return f"{pre}실근무 {_hm(total)}입니다.\n" + _lines([f"{_short(x['date'])} {x.get('in') or '-'}~{x.get('out') or '-'}" for x in items if x.get("in") or x.get("out")])
    if topic == "week":
        weeks = o.get("weeks") or []
        if not weeks:
            return f"{pre}근무 기록이 없습니다."
        out = []
        late_q = bool(re.search(r"지각", said or ""))
        for w in weeks:
            if w.get("no_record"):
                out.append(f"{w['week']} 근무 기록이 없습니다(앱 사용 전).")
                continue
            days = w.get("days") or []
            if late_q:
                late = [d for d in days if d.get("late_min")]
                if late:
                    out.append(f"{pre}지각 {len(late)}일(합계 {sum(int(d['late_min']) for d in late)}분)입니다.\n" + _lines([f"{_short(d['day'])} {d['late_min']}분" for d in late]))
                else:
                    out.append(f"{pre}지각이 없습니다.")
                continue
            line = f"{pre}실근무 {w['worked']} / 소정 {w['scheduled']}" + (f", 초과 {w['overtime']}" if not str(w.get("overtime", "")).startswith("0.0h") else "")
            line += f", 지각 {w.get('late_days', 0)}일" if w.get("late_days") else ""
            out.append(line + "입니다.")
        return "\n".join(out)
    if topic == "leave":
        bal = o.get("balance") or {}
        left = o.get("annual_left_days", bal.get("annual_left"))
        comp = o.get("comp_left_hours", bal.get("comp_balance"))
        head = "연차 잔여 " + (f"{left}일" if left is not None else "확인 불가") + (f", 보상휴가 {comp}시간" if comp is not None else "") + "입니다."
        rows = o.get("leaves") if not local else items
        if rows:
            head += f"\n{pre}휴가 {len(rows)}건\n" + _lines([f"{_short(r['date'])} {r.get('type') or ''}{(' ' + r['half']) if r.get('half') else ''} · {r.get('status') or ''}" for r in rows])
        elif span:
            head += f"\n{pre}휴가 신청 내역은 없습니다."
        return head
    if topic == "ot":
        rows = o.get("requests") if not local else items
        if not rows:
            return f"{pre}연장근무 신청 내역이 없습니다."
        return f"{pre}연장근무 신청 {len(rows)}건입니다.\n" + _lines([f"{_short(r['date'])} {r.get('time') or ''} · {r.get('status') or ''}" + (f" · {r['reason']}" if r.get("reason") else "") for r in rows])
    if topic == "schedule":
        rows = items or []
        wait = o.get("pending_requests") or []
        tail = ("\n\n" + HEAD["leave"] + "\n신청 대기\n" + _lines(wait)) if wait else ""        # v5.7c 승인 대기는 휴가 구분 아래
        if not rows:
            return f"{pre}일정이 없습니다." + tail
        return f"{pre}일정 {len(rows)}건입니다.\n" + _lines([f"{_short(r.get('date'))} " + ("종일" if r.get("all_day") or r.get("allDay") else (r.get("time") or "")) + f" {r.get('title') or ''}" for r in rows]) + tail
    if topic == "todo":
        rows = [t for t in items or [] if not t.get("done")]
        if o.get("src") == "brief":                       # v5.7e 오늘 안내 카드 기준(카드와 같은 수·제목)
            n = max(int(o.get("count") or 0), len(rows))
            if not n:
                return "오늘 안내 기준 남은 할 일이 없습니다."
            more = f"\n외 {n - len(rows)}개는 캘린더근태 탭에서 볼 수 있습니다." if n > len(rows) else ""
            return f"오늘 안내 기준 남은 할 일 {n}개입니다.\n" + _lines([f"{t.get('title') or ''}" + (f" (기한 {_short(t['due'])})" if t.get("due") else "") for t in rows], 20) + more
        if not rows:
            return "남은 할 일이 없습니다."
        return f"남은 할 일 {len(rows)}개입니다.\n" + _lines([f"{t.get('title') or ''}" + (f" (기한 {_short(t['due'])})" if t.get("due") else "") for t in rows])
    if topic == "expense":
        rows = items or []
        if not rows:
            return f"{pre}경비 내역이 없습니다."
        tot = sum(int(float(r.get("amount") or r.get("amt") or 0)) for r in rows)
        return f"{pre}경비 {len(rows)}건, 합계 {tot:,}원입니다.\n" + _lines([f"{_short(r.get('date'))} {r.get('label') or ''} {int(float(r.get('amount') or r.get('amt') or 0)):,}원" for r in rows])
    return ""


# ---------- v5.3 서버 보완: 실패 답·이전 답 섞임·카드 없는 '아래 양식'/'제안드릴게요' ----------
# 조회 실패를 말하는 답('조회하지 못했습니다', '권한이 필요', '캘린더근태 탭에서 확인'). 실제 서버 오류는 조회 결과(error)로 따로 온다.
FAIL = re.compile(r"(조회|확인|불러오|가져오|찾)(하)?지\s*못했|확인할\s*수\s*없|조회할\s*수\s*없|불러올\s*수\s*없|권한이\s*필요|조회\s*권한|접근\s*권한|"
                  r"(근태|캘린더|투두|경비|재고|PJT|일정)\s*(탭|화면|메뉴|버튼)(을|를|에서)?\s*(확인|보|열어|이용)")
ASK = re.compile(r"\?|？|뭐|무엇|몇|얼마|있어|있나|있니|알려|보여|확인|현황|어때|했지|했어|찍혔|남았|남은|내역|목록|리스트|상태|요약")
ECHO_BAD = re.compile(r"잘못\s*잡|잘못\s*조회|날짜를\s*잘못|다시\s*(정확히\s*)?(조회|요청|말씀)|다시\s*요청해\s*주세요|죄송합니다|혼란을\s*드려")
CARD_CLAIM = re.compile(r"아래\s*(등록\s*)?양식|양식을\s*확인|\[입력\]")
PROP_CLAIM = re.compile(r"제안드릴|제안\s*드릴|\[실행\]|실행을\s*누르")
WORK_LINE = re.compile(r"실근무|소정\s*\d|근무\s*\d+(\.\d+)?h|근무시간")
_SENT = re.compile(r"(?<=[.!?다요])\s+|\n+")


def lookup_intent(said: str, today: str):
    """조회 질문이면 그 조회(guess). 등록·완료·취소 같은 요청이면 None."""
    from app.services import chat_actions
    s = said or ""
    if chat_actions.detect(s):
        return None
    if THREAD.search(s) and (ASK.search(s) or re.search(r"연결|정리|해야|할\s*거|대화|내용|스레드는", s) or len(s) <= 20):
        return thread_call(s)
    if REGISTER.search(_named_register(s)):
        return None
    if not (ASK.search(s) or len(s) <= 16):
        return None
    return guess(s, today)


def lookup_all(said: str, today: str) -> list:
    """v5.7c lookup_intent 와 같은 판정 + 구분이 둘 이상이면 구분마다."""
    c = lookup_intent(said, today)
    if not c:
        return []
    return guess_all(said, today) if c["name"] == "lookup_my_info" else [c]


def _norm(s: str) -> str:
    return re.sub(r"[\s.,!?·()\[\]'\"]", "", s or "")


def drop_echo(text: str, prior: list) -> str:
    """답 앞에 붙은 이전 답(같은 문장)·이전 질문의 사과 문장을 지운다. 이번 답 본문이 남을 때만."""
    parts = [p for p in _SENT.split(text or "") if p.strip()]
    if len(parts) < 2:
        return text
    old = [_norm(p) for p in prior or [] if p]
    keep, i = list(parts), 0
    while i < len(keep) - 1:
        n = _norm(keep[i])
        guide = CARD_CLAIM.search(keep[i]) or PROP_CLAIM.search(keep[i]) or re.search(r"\[(수정|예|저장|확정)\]|확인 카드", keep[i])
        dup = len(n) >= 10 and any(n in o for o in old) and not guide      # v5.4 카드 안내는 매번 같은 말이라 지우지 않는다
        if dup or ECHO_BAD.search(keep[i]):
            keep.pop(i)
            continue
        break
    if len(keep) == len(parts):
        return text
    out = text
    for p in parts[: len(parts) - len(keep)]:
        out = out.replace(p, "", 1)
    return re.sub(r"^\s+", "", re.sub(r"\n{3,}", "\n\n", out))


def schedule_only(said: str) -> bool:
    return guess_topic(said) == "schedule" and not re.search(r"근무|근태|일했|출퇴근|시간\s*일", said or "")


def strip_work(text: str) -> str:
    lines = [ln for ln in (text or "").split("\n") if not WORK_LINE.search(ln)]
    out = "\n".join(lines).strip()
    if not out or out == (text or "").strip():                      # 한 줄 안에 섞였으면 그 문장만
        out = " ".join(p for p in _SENT.split(text or "") if p.strip() and not WORK_LINE.search(p)).strip()
    return out or text


_TIME = re.compile(r"(오전|아침|오후|저녁|밤)?\s*(\d{1,2})\s*(?:시(?!\s*간)(?:\s*(\d{1,2})\s*분|\s*(반))?|:(\d{2}))")


def todo_from_text(said: str):
    """v5.5 AI 없이: '회의록 정리 투두 등록해 줘' → propose_entry 입력(제목은 비어도 된다: 빈칸 양식). 투두가 아니면 None."""
    s = said or ""
    if not re.search(r"투두|할\s*일|todo", s, re.I):
        return None
    t = re.sub(r"(투두|할\s*일|todo)\s*(에|으로|로|를|을)?|(등록|추가|넣어|만들어|입력|기록)\S*|(해\s*줘|해줘|주세요|부탁)\S*|(?<!\S)(줘|줘요|좀)(?!\S)", " ", s, flags=re.I)
    t = re.sub(r"\s+", " ", t).strip(" ,.을를에")
    return {"type": "todo", **({"title": t[:40]} if t else {})}


def entry_from_text(said: str, today: str, names=()):
    """'오늘 오후 4시에 점검 일정 잡아줘' → propose_entry 입력. 일정이 아니면 None.
    v5.5b 회의실('그린룸에서')·함께할 사람(names 에 있는 이름 '김서연과')은 room·people 로 넣고 제목에서 뺀다."""
    from app.services.entry_service import ROOMS, room_in
    s = said or ""
    if not re.search(r"일정|미팅|회의|스케줄|약속|잡아|예약|매주|매일|평일마다", s) or re.search(r"투두|할\s*일", s):
        return None
    inp = {"type": "schedule"}
    r = want(s, today) or RW.text_range(s, today)
    if r and r[0] == r[1]:
        inp["date"] = r[0]
    else:
        m = re.search(r"(\d{1,2})\s*(?:월|/)\s*(\d{1,2})", s)
        if m:
            inp["date"] = f"{m[1]}/{m[2]}"
    t = _TIME.search(s)
    if t:
        h = int(t[2]) + (12 if t[1] in ("오후", "저녁", "밤") and int(t[2]) < 12 else 0)
        mi = int(t[3] or t[5] or (30 if t[4] else 0))
        if h < 24 and mi in (0, 30):
            inp["start_time"] = f"{h:02d}:{mi:02d}"
    title = s
    for rx in [r for _, r in RW._WEEK] + [r"오늘|내일|모레|글피", r"[월화수목금토일]\s*요일", r"\d{1,2}\s*(?:월|/)\s*\d{1,2}\s*일?", _TIME.pattern,
               r"(?:에|부터)\s", r"(일정|스케줄)?\s*(으로|로)?\s*(잡아|등록|넣어|추가|만들어|예약)\S*", r"(해\s*줘|해줘|주세요|부탁)\S*",
               r"(?<!\S)(줘|줘요|좀|주세요)(?!\S)"]:                      # v5.5 '등록해 줘'의 남은 '줘'가 제목이 되지 않게
        title = re.sub(rx, " ", title)
    room = room_in(s)
    if room:
        inp["room"] = room
        for w in {room, room.split()[-1]}:
            title = re.sub(re.escape(w) + r"\s*(회의실)?\s*(에서|에|으로|로)?", " ", title)
    if names:
        inp["people"] = ", ".join(names)
        for n in names:
            title = re.sub(re.escape(n) + r"\S*\s*(님)?(과|와|이랑|랑|하고)?", " ", title)
    title = re.sub(r"\s+", " ", title).strip(" ,.에을를")
    title = re.sub(r"\s*(일정|스케줄)$", "", title).strip()
    if title:
        inp["title"] = title[:40]
    if "내부" in s:
        inp["scope"] = "내부"
        if "회의" in s:
            inp["event_kind"] = "사내미팅"
    elif "외부" in s:
        inp["scope"] = "외부"
    rep = re.search(r"매주\s*([월화수목금토일](?:\s*[,·/]?\s*[월화수목금토일])*)\s*요일?|매일|평일마다|날마다", s)
    if rep:                                               # v5.4 반복 일정: '매주 월요일 회의' · '매일 9시 스탠드업'
        inp["repeat"] = "weekly" if rep.group(0).startswith("매주") else "daily"
        if inp["repeat"] == "weekly":
            inp["repeat_weekdays"] = re.sub(r"[^월화수목금토일]", "", rep.group(1))
            if not re.search(r"\d{1,2}\s*(?:월|/)\s*\d{1,2}|부터", s.split("까지")[0] if "까지" in s else s):
                inp.pop("date", None)                     # '월요일'은 반복 요일이지 이번 주 월요일이 아니다
        u = re.search(r"(\d{1,2})\s*(?:월|/)\s*(\d{1,2})\s*일?\s*까지|(\d{1,2})\s*월\s*(말|까지)", s)
        if u:
            inp["repeat_until"] = f"{u[1]}/{u[2]}" if u[1] else f"{u[3]}/{ {2: 28}.get(int(u[3]), 30 if int(u[3]) in (4, 6, 9, 11) else 31)}"
            if u[1] and inp.get("date") == f"{u[1]}/{u[2]}":
                inp.pop("date", None)
        t2 = re.sub(r"매주\s*[월화수목금토일](?:\s*[,·/]?\s*[월화수목금토일])*\s*요일?|매일|평일마다|날마다|\d{1,2}\s*(?:월|/)\s*\d{1,2}\s*일?\s*까지|\d{1,2}\s*월\s*(말|까지)\s*(까지)?", " ", inp.get("title", ""))
        t2 = re.sub(r"매주|매일|평일마다|날마다|(?<!\S)(말|까지)(?!\S)|(?<!\S)\d{1,2}\s*월(?!\S)", " ", t2)
        t2 = re.sub(r"\s+", " ", t2).strip(" ,.")
        if t2:
            inp["title"] = t2
    return inp


def proposal_from_text(said: str, today: str):
    """카드 없이 '제안드릴게요'라고만 한 휴가·연장 요청 → 화면 규칙(fallback)과 같은 해석으로 제안. 못 읽으면 None."""
    from app.agent import fallback
    s = said or ""
    if not re.search(r"연차|반차|휴가|연장|야근", s) or re.search(r"취소|남았|남은|며칠|내역", s):
        return None
    rng = want(s, today)
    t = s
    if rng and rng[0] == rng[1]:
        for rx in [r for _, r in RW._WEEK] + [r"[월화수목금토일]\s*요일", r"오늘|내일|모레"]:
            t = re.sub(rx, " ", t)
        t = rng[0] + " " + t
    if re.search(r"연장|야근", t) and not re.search(r"사유|이유", t):       # '사유' 없이 시간 뒤에 적은 말도 사유
        rest = re.sub(r"\d{4}-\d{2}-\d{2}|\d+(\.\d+)?\s*시간(\s*\d+\s*분)?|\d+\s*분|\d{1,2}:\d{2}\s*~\s*\d{1,2}:\d{2}|연장\s*근무|연장|야근|신청|해\s*줘|해줘|할게요?|좀|부탁|[.,!]", " ", t)
        rest = re.sub(r"\s+", " ", rest).strip()
        if len(rest) >= 2:
            t = t.replace(rest, " ").strip() + " 사유 " + rest
    r = fallback.reply(t, today)
    p = r.get("proposal")
    return p if p and p.get("command") in LEAVE_CMDS + ("/연장",) else None


def punch_text(text: str) -> str:
    """출근·퇴근·외근은 제안 카드가 아니라 위치 확인 카드([예][아니오])로 이어진다."""
    t = re.sub(r"\[실행\](을|이)", lambda m: "[예]" + ("를" if m.group(1) == "을" else "가"), text or "")
    return t.replace("[실행]", "[예]")
