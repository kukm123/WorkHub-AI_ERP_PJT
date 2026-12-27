"""일반 챗봇(규칙 기반) 답변: Claude 를 쓸 수 없을 때(하루 한도 초과·키 없음·호출 실패) 사용한다.
키워드로 의도를 찾아 안내하고, 분명하면 같은 형식의 '명령 제안'을 함께 돌려준다.
구현 시점: Phase 6
"""
import re

from app.domain.dates import add_days, near_date
from app.domain.josa import josa

HELP = ("사용할 수 있는 명령: /출근 /퇴근 /직출근 /직퇴근 /외근 /퇴근정정 · /연차 12/24 · /반차 내일 · /연장 2 · /도움말. "
        "/업무 내용 · /일보 는 초안 확인 카드로 저장합니다. 경비는 경비 버튼에서 서버에 담습니다.")
PLANNED = ("업무 기록", "일보", "업무보고")
# v4.76: 일정·투두·경비 조회는 AI 답(lookup_my_info)으로 한다. 기본 응답에서는 화면을 안내한다.
LOOKUP_WORDS = ("일정", "캘린더", "투두", "할 일", "할일", "경비")
EXAMPLES = ("이렇게 말해 보세요: '출근했어'(오늘 기록 확인) · '내일 연차'(휴가) · '연장 2시간' · "
            "'위치가 틀렸어'(정정 안내) · '도움말'.")
KIND_OF_WORD = {"출근": ("in", "dirIn"), "퇴근": ("out", "dirOut")}
KIND_LABEL = {"in": "출근", "out": "퇴근", "field": "외근", "dirIn": "직출근", "dirOut": "직퇴근"}
LOC_WORD = re.compile(r"위치|GPS|지피에스|장소|등록되지")
PAST_PUNCH = re.compile(r"(출근|퇴근)\s*(?:을|를)?\s*(?:했|했어|했습니다|했음|했다|했는데|완료|함)")
# v4.61: AI 를 못 쓸 때의 안전장치. 기록 명령은 '나 출근', '출근할게', '퇴근 처리해줘'처럼 명령 형태일 때만 제안한다.
# 조회('출근 기록 확인해줘')·변경('퇴근 시간 바꿔줘')·질문('출근 1시간 전에 찍어도 돼?')에는 제안하지 않는다.
# v4.65: '나 현재 위치 외근 등록', '여기서 출근 등록해줘'처럼 지금 자리(현재 위치·여기)를 덧붙이거나 '등록·남겨줘'로 끝나도 명령으로 본다.
PUNCH_CMD = re.compile(r"^\s*(?:나|저)?\s*(?:(?:지금|이제|바로|현재|여기|이곳)\s*(?:내\s*)?(?:위치|장소|자리)?\s*(?:에서|으로|로|서|에)?\s*)*"
                       r"(직출근|직퇴근|외근|출근|퇴근)\s*(?:으로|로)?\s*"
                       r"(?:할게요?|합니다|할래요?|해요|해\s*줘|해\s*주세요|처리(?:\s*해\s*줘)?|기록(?:\s*해\s*줘|\s*해\s*주세요)?|"
                       r"등록(?:\s*해\s*줘|\s*해\s*주세요|할게요?|합니다|해요|요)?|남겨\s*줘|남길게요?|찍어\s*줘|찍을게요?|부탁(?:해)?|시작|ㄱ|"
                       r"나갑니다|나가요|나갈게요?|나감|갑니다|갈게요?|가요|들어갑니다|들어왔어요?)?\s*[.!~ㅎ]*\s*$")
CHANGE_WORD = re.compile(r"틀렸|잘못|바꿔|바꾸|수정|정정|취소|이상해|변경")
ASK_WORD = re.compile(r"\?|？|있어|됐|맞|남았|며칠|몇|언제|내역|가능|어떻게|되나|돼\b|인가|이미|또\b|한\s*번\s*더|상위|평균|합계|단위|"
                      r"알려|보여|확인|요약|현황|목록|어디|무슨|뭐")
DATE_WORD = r"\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\s*월\s*\d{1,2}\s*일?|\d{1,2}\s*/\s*\d{1,2}"
_AMPM = r"(오전|아침|새벽|오후|저녁|밤)?\s*"
_CLOCK = r"(\d{1,2})(?::(\d{2})|\s*시(?!\s*간)(?:\s*(\d{1,2})\s*분|\s*(반))?)"
TIME_RANGE = re.compile(_AMPM + _CLOCK + r"\s*(?:부터|에서|~|-)\s*" + _AMPM + _CLOCK)
CLOCK_AT = re.compile(r"\d{1,2}\s*시(?!\s*간)|\d{1,2}:\d{2}")
DURATION = re.compile(r"(\d+(?:\.\d+)?)\s*시간(?:\s*(\d{1,2})\s*분|\s*(반))?|(\d{1,3})\s*분")
REASON = re.compile(r"(?:사유|이유)\s*(?:는|은)?\s*[:：]?\s*(.+)$")


def _date(text: str, today: str):
    from app.domain import relweek as RW
    rd = RW.rel_day(text, today)                          # v5.4 '다음 주 금요일'·'담주 화요일'
    if rd:
        return rd
    if re.search(r"그저께|그제", text):
        return add_days(today, -2)
    if "어제" in text:
        return add_days(today, -1)
    if "모레" in text:
        return add_days(today, 2)
    if "내일" in text:
        return add_days(today, 1)
    if "오늘" in text:
        return today
    m = re.search(r"(\d{4})-(\d{1,2})-(\d{1,2})", text)
    if m:
        return f"{m[1]}-{int(m[2]):02d}-{int(m[3]):02d}"
    m = re.search(r"(\d{1,2})\s*[/월]\s*(\d{1,2})", text)
    if m:
        return near_date(int(m[1]), int(m[2]), today)
    return None


def _minutes(m, i: int):
    """TIME_RANGE 의 한쪽(i = 오전·오후 그룹 번호) → 분. 오전·오후를 모르는 '7시'는 None(추측하지 않음)."""
    ap, h, mm, mk, half = m[i], int(m[i + 1]), m[i + 2], m[i + 3], m[i + 4]
    if ap in ("오후", "저녁", "밤") and h < 12:
        h += 12
    elif ap == "밤" and h == 12:
        h = 24
    elif ap in ("오전", "아침", "새벽") and h == 12:
        h = 0
    elif not ap and mm is None and 0 < h < 12:
        return None
    return h * 60 + int(mm or mk or (30 if half else 0))


def _span(t: str):
    """문장 속 시각 범위 → (시작분, 끝분) | 'ask'(오전·오후 불명) | None(범위 없음)."""
    m = TIME_RANGE.search(t)
    if not m:
        return None
    a, b = _minutes(m, 1), _minutes(m, 6)
    if a is None:
        return "ask"
    if b is None:                                          # '저녁 7시부터 10시까지': 끝은 시작 뒤의 가장 가까운 시각
        b = int(m[7]) * 60 + int(m[9] or (30 if m[10] else 0))
        if b <= a:
            b += 720
    return a, b


def _hours(t: str):
    """'1시간 30분' · '1시간 반' · '30분' → 분. 없으면 None."""
    m = DURATION.search(t)
    if not m:
        return None
    return int(m[4]) if m[4] else round(float(m[1]) * 60) + int(m[2] or (30 if m[3] else 0))


def _dur(mins: int) -> str:
    h, r = divmod(mins, 60)
    return " ".join(x for x in (f"{h}시간" if h else "", f"{r}분" if r else "") if x)


def _leave_range(t: str, today: str, boo: bool):
    """'12월 23일 오후부터 28일 오전까지' → /연차 인자. 기간을 분명히 읽지 못하면 None."""
    side = rf"({DATE_WORD}|어제|오늘|내일|모레|\d{{1,2}}\s*일)\s*(오전|오후)?(?:반차)?\s*"
    m = re.search(side + r"(?:부터|~)\s*" + side, t)
    if not m or re.fullmatch(r"\d{1,2}\s*일", m[1]):
        return None
    a = _date(m[1], today)
    bare = re.fullmatch(r"(\d{1,2})\s*일", m[3])
    b = near_date(int(a[5:7]), int(bare[1]), today) if a and bare else _date(m[3], today)
    if not a or not b or b <= a or m[2] == "오전" or m[4] == "오후":
        return None
    return f"{a}{' 오후' if m[2] else ''} ~ {b}{' 오전' if m[4] else ''}{' 보상' if boo else ''}"


def _recs(state) -> list:
    return list((state or {}).get("recs") or [])


def _rec_line(r: dict) -> str:
    word = KIND_LABEL.get(r.get("kind"), "기록")
    return f"{r['site']}에 {r['hm']} {word}" if r.get("site") else f"{r['hm']} {word}"


def _today_reply(state) -> dict:
    """근태 조회: 오늘 기록을 그대로 알려 준다(제안하지 않음)."""
    recs = _recs(state)
    if not recs:
        last = (state or {}).get("last")
        tail = f" 최근 기록은 {last['d']} {_rec_line(last)}입니다." if last else ""
        return {"reply": "오늘 근태 기록은 아직 없어요." + tail + " 기록하려면 '출근'처럼 짧게 말해 주세요.", "proposal": None}
    body = ", ".join(_rec_line(r) for r in recs)
    now = " 지금 근무 중입니다." if (state or {}).get("open") else ""
    return {"reply": f"오늘 기록: {body}.{now} 지난 기록은 [근태] 화면에서 볼 수 있어요.", "proposal": None}


def _location_reply(state, text: str = "") -> dict:
    """위치 질문. 조회('최근 내 위치 등록')면 장소·시각으로 답하고(좌표 없음), 바꿔 달라는 말이면 정정 경로를 안내한다(근태 기록 불변)."""
    recs = _recs(state)
    last = recs[-1] if recs else None
    when = "오늘"
    if not last and (state or {}).get("last"):
        last, when = state["last"], state["last"]["d"]
    if not last:
        return {"reply": "위치는 출근·퇴근을 기록할 때 확인합니다. 아직 기록이 없어요(예: '출근할게요').", "proposal": None}
    if not CHANGE_WORD.search(text):
        return {"reply": f"{when} {_rec_line(last)}으로 등록되어 있습니다.", "proposal": None}
    word = KIND_LABEL.get(last["kind"], "기록")
    return {"reply": (f"{when} {last['hm']} {word} 기록의 위치는 바꿀 수 없습니다(근태 기록은 수정하지 않습니다). "
                      "위치가 잘못 잡혔다면 관리자에게 정정을 요청해 주세요. "
                      "브라우저에서 기록했다면 위치 없이 시간만 남았을 수 있으니, 정확한 위치 기록은 설치한 앱에서 하세요."),
            "proposal": None}


def reply(text: str, today: str, state: dict | None = None) -> dict:
    """{"reply": 문장, "proposal": {"command","args","summary"} | None}
    state(선택): 오늘 기록 {"open": bool, "recs": [{"kind","hm","site"}]}. 있으면 중복 기록을 막고 문맥(위치 질문)을 이해한다."""
    t = text.strip()
    prop = lambda cmd, args, summary: {"command": cmd, "args": args, "summary": summary}
    if re.search(r"도움|명령어|뭘 할|뭐 할|사용법|help", t, re.I):
        return {"reply": HELP, "proposal": None}
    if any(k in t for k in LOOKUP_WORDS) and not re.search(r"연차|반차|휴가|연장|출근|퇴근|외근", t):
        return {"reply": ("일정·투두·경비는 [근태] 탭에서 확인해 주세요. 조회는 AI 답변으로 해 드리는데 지금은 AI 응답을 받을 수 없고, "
                          "등록은 '11/26 택시 12800원'처럼 날짜·내용·금액을 한 줄로 적어 주세요. 청구(결재 상신)는 경비 목록의 [확정]으로 합니다."), "proposal": None}
    if any(k in t for k in PLANNED):
        return {"reply": "업무 기록은 /업무 내용, 일일 업무보고는 /일보 로 초안 카드를 띄워 저장해 주세요. " + HELP, "proposal": None}
    if LOC_WORD.search(t) and not re.search(r"연차|휴가|반차|연장|야근", t) and not PUNCH_CMD.match(t):   # '현재 위치 외근 등록'은 기록 명령
        return _location_reply(state, t)
    prefix = ""
    m = PAST_PUNCH.search(t)
    if m:                                                   # "출근했어" = 이미 한 일: 오늘 기록부터 확인한다
        kinds = KIND_OF_WORD[m[1]]
        same = [r for r in _recs(state) if r["kind"] in kinds]
        if same:
            return {"reply": f"오늘 {same[-1]['hm']}에 이미 {m[1]} 기록이 있어요. 중복으로 기록하지 않았습니다.", "proposal": None}
        prefix = f"오늘 {m[1]} 기록이 아직 없어요. "
    boo = "보상" in t
    leave = "반차" in t or "연차" in t or "휴가" in t
    ot = "연장" in t or "야근" in t
    if leave and ot:
        return {"reply": "휴가와 연장근무는 하나씩 신청해 주세요. 예: '모레 연차' 다음에 '내일 연장 2시간'.", "proposal": None}
    if leave:
        b = (state or {}).get("leave")
        if b and re.search(r"남았|남은|잔여|며칠|몇|얼마", t) and not CHANGE_WORD.search(t):
            wait = f" 승인 대기 중인 휴가가 {b['pending']}건 있습니다(아직 차감 전)." if b.get("pending") else ""
            return {"reply": f"연차는 {b['annual']:g}일, 보상휴가는 {b['comp']:g}시간 남았습니다.{wait}", "proposal": None}
        if CHANGE_WORD.search(t) or ASK_WORD.search(t):     # 조회·변경·확인 질문에는 신청을 제안하지 않는다
            return {"reply": "휴가 잔여·신청 내역은 [캘린더근태] 화면에서 볼 수 있고, 취소는 신청 카드나 휴가 내역의 [취소] 버튼으로 해요. 신청은 '내일 연차'처럼 말해 주세요.", "proposal": None}
        many = len(re.findall(DATE_WORD, t)) > 1
        if many or re.search(r"부터|까지|~", t):
            args = _leave_range(t, today, boo)
            if args:
                name = "보상휴가" if boo else "연차"
                return {"reply": f"{args.replace(' 보상', '')} {name}를 신청할까요? 아래 [실행]을 눌러 주세요.", "proposal": prop("/연차", args, f"{args.replace(' 보상', '')} {name} 등록")}
            if CLOCK_AT.search(t):
                return {"reply": "시간 단위는 보상휴가만 쓸 수 있어요. 몇 시간인지 알려 주세요. 예: '12/10 보상휴가 2시간 일찍 퇴근'", "proposal": None}
            return {"reply": "여러 날 휴가는 '/연차 12/23 오후 ~ 12/26 오전'처럼 입력해 주세요(첫날 오후반차·끝날 오전반차는 선택, 보상휴가는 끝에 '보상').", "proposal": None}
        half = "반차" in t
        d = _date(t, today)
        if not d:
            return {"reply": "휴가 날짜를 알려 주세요. 예: '내일 연차', '12/24 오전반차'", "proposal": None}
        mins = _hours(re.sub(DATE_WORD, " ", t))
        if mins or CLOCK_AT.search(t):                      # 시간을 말했는데 종일로 바꿔 제안하지 않는다
            if not boo:
                return {"reply": "시간 단위는 보상휴가만 쓸 수 있어요. 연차는 종일·오전반차·오후반차입니다. 예: '12/10 보상휴가 2시간 일찍 퇴근'", "proposal": None}
            if not mins:
                return {"reply": "보상휴가를 몇 시간 쓰실지 알려 주세요(30분 단위). 예: '12/10 보상휴가 2시간 일찍 퇴근'", "proposal": None}
            if mins % 30:
                return {"reply": "보상휴가는 30분 단위로 쓸 수 있어요. 예: '12/10 보상휴가 1시간 30분 일찍 퇴근'", "proposal": None}
            pos = "늦게출근" if re.search(r"늦|출근", t) else "일찍퇴근"
            what = f"보상휴가 {_dur(mins)}({'출근 늦춤' if pos == '늦게출근' else '일찍 퇴근'})"
            return {"reply": f"{d} {what}을 신청할까요? 아래 [실행]을 눌러 주세요.", "proposal": prop("/보상휴가", f"{d} {mins / 60:g}시간 {pos}", f"{d} {what} 등록")}
        if not half and ("오전" in t or "오후" in t):
            return {"reply": "종일인가요, 오전반차인가요, 오후반차인가요? 예: '12/24 오후반차'", "proposal": None}
        if half and "오전" not in t and "오후" not in t:
            return {"reply": "오전반차인가요, 오후반차인가요? 예: '내일 오전반차'", "proposal": None}
        kind = ("/오전반차" if "오전" in t else "/오후반차") if half else "/연차"
        label = ("보상휴가 " if boo else "") + (("오전반차" if "오전" in t else "오후반차") if half else "종일" if boo else "연차")
        return {"reply": f"{d} {josa(label, '을/를')} 신청할까요? 아래 [실행]을 눌러 주세요.", "proposal": prop(kind, d + (" 보상" if boo else ""), f"{d} {label} 등록")}
    if ot:
        rs = REASON.search(t)                               # 사유는 따로 떼어 내 시간·질문 판단에 섞이지 않게 한다
        body = (t[:rs.start()] if rs else t).strip(" ,.")
        why = re.sub(r"\s+", " ", re.sub(r"[^0-9A-Za-z가-힣/\-.:~ ,()·&+]", " ", rs[1])).strip(" ,.")[:60] if rs else ""
        if CHANGE_WORD.search(body) or ASK_WORD.search(body) or "지난" in body:
            return {"reply": "연장근무 신청 내역은 [캘린더근태] 화면의 초과근무에서 볼 수 있고, 취소는 신청 카드의 [신청 취소]나 그 목록의 [취소] 버튼으로 해요. 신청은 '오늘 연장 2시간'처럼 말해 주세요.", "proposal": None}
        d = _date(body, today)
        if d is None and re.search(DATE_WORD, body):
            return {"reply": "연장근무 날짜를 다시 알려 주세요. 예: '12/8 연장 2시간'", "proposal": None}
        rest = re.sub(DATE_WORD, " ", body)
        day = "오늘" if d in (None, today) else d
        head = "" if day == "오늘" else d + " "
        tail = f" 사유 {why}" if why else ""
        span = _span(rest)
        if span == "ask":
            return {"reply": "오전인지 오후인지 알려 주세요. 예: '연장 19:00~22:00' 또는 '저녁 7시부터 10시까지 연장'", "proposal": None}
        if span:
            a, b = span
            if b <= a or b > 1440:
                return {"reply": "연장근무 끝 시각이 시작보다 늦어야 해요(자정까지). 예: '연장 18:00~21:00'", "proposal": None}
            line = f"{a // 60:02d}:{a % 60:02d}~{b // 60:02d}:{b % 60:02d}"
            return {"reply": f"{day} {line} 연장근무를 신청할까요?", "proposal": prop("/연장", head + line + tail, f"{head}연장근무 {line} 신청")}
        mins = _hours(rest)
        at = re.search(_AMPM + _CLOCK, rest)
        if mins and at:                                     # '저녁 7시부터 2시간': 시작 시각을 버리지 않는다
            h = int(at[2]) + (12 if at[1] in ("오후", "저녁", "밤") and int(at[2]) < 12 else 0)
            a = h * 60 + int(at[3] or at[4] or (30 if at[5] else 0))
            if (not at[1] and at[3] is None and h < 12) or a + mins > 1440:
                return {"reply": "연장근무 시작과 끝 시각을 알려 주세요. 예: '연장 19:00~21:00'", "proposal": None}
            b = a + mins
            line = f"{a // 60:02d}:{a % 60:02d}~{b // 60:02d}:{b % 60:02d}"
            return {"reply": f"{day} {line} 연장근무를 신청할까요?", "proposal": prop("/연장", head + line + tail, f"{head}연장근무 {line} 신청")}
        if mins is None:
            m = re.search(r"(\d+(?:\.\d+)?)(?!\s*[시일월:])", rest) if not CLOCK_AT.search(rest) else None
            mins = round(float(m[1]) * 60) if m else None
        if mins is None:
            return {"reply": "연장근무 시간을 알려 주세요. 예: '연장 2시간'", "proposal": None}
        if not 0 < mins <= 720:
            return {"reply": "연장근무 시간을 다시 알려 주세요(하루 12시간 이내). 예: '연장 2시간'", "proposal": None}
        arg = f"{mins / 60:g}" if mins % 30 == 0 else _dur(mins)
        return {"reply": f"{day} 퇴근 시각부터 {_dur(mins)} 연장근무를 신청할까요?", "proposal": prop("/연장", head + arg + tail, f"{head}연장근무 {_dur(mins)} 신청")}
    if ("퇴근" in t and not ASK_WORD.search(t)
            and re.search(r"어제|그저께|지난|누락|못\s*찍|안\s*찍|못\s*했|안\s*했|미처리|빠졌|빠뜨", t)):
        return {"reply": "지난 퇴근 누락을 확인할게요. 정정할 기록이 있으면 실제 퇴근 시각을 입력하는 카드가 나옵니다(관리자 확인 후 반영).", "proposal": prop("/퇴근정정", "", "퇴근 정정(지난 퇴근 누락)")}
    for word, cmd in (("직출근", "/직출근"), ("직퇴근", "/직퇴근"), ("외근", "/외근"), ("출근", "/출근"), ("퇴근", "/퇴근")):
        if word not in t:
            continue
        if CHANGE_WORD.search(t):                           # 기록 변경·취소: 근태 기록은 수정하지 않는다
            return {"reply": "근태 기록은 바꾸거나 지우지 않습니다. 지난 퇴근 누락은 '어제 퇴근 못 찍었어'라고 말해 주시고, 그 밖의 정정은 관리자에게 요청해 주세요.", "proposal": None}
        if not (PUNCH_CMD.match(t) or (m and not ASK_WORD.search(t))):   # 명령 형태가 아니면 조회로 보고 오늘 기록을 알려 준다
            return _today_reply(state)
        if state is not None:
            opened = bool(state.get("open"))
            if cmd in ("/출근", "/직출근") and opened:
                recs = _recs(state)
                since = f"({_rec_line(recs[-1])})" if recs else ""
                return {"reply": f"이미 근무 중이에요{since}. 중복으로 기록하지 않았습니다.", "proposal": None}
            if cmd in ("/퇴근", "/직퇴근") and not opened:
                return {"reply": "오늘 출근 기록이 없어 퇴근을 기록할 수 없어요. 지난 퇴근 누락이면 '어제 퇴근 못 찍었어'라고 말해 주세요.", "proposal": None}
        return {"reply": f"{prefix}{word} 기록을 진행할게요. 이어서 나오는 안내를 확인해 주세요.", "proposal": prop(cmd, "", f"{word} 기록")}
    if re.search(r"^(안녕|하이|hello|hi)\b|반가워|고마워|감사", t, re.I):
        return {"reply": "안녕하세요, my AI입니다. 근태·휴가를 도와드려요. " + HELP, "proposal": None}
    return {"reply": "죄송해요, 잘 이해하지 못했어요. " + EXAMPLES + " 명령 목록: " + HELP, "proposal": None}
