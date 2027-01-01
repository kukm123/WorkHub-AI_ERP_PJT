"""my AI 확인 카드(v5.3 → v5.4).
v5.3: 투두 완료 · 일정 삭제 · 휴가/연장 신청 취소 · 경비 확정 · 업무 기록 · 일일 업무보고.
v5.4: 투두 수정·삭제·완료 되돌리기 · 저장된 일정 시각·제목 수정 · 업무 기록/일보 조회·수정·삭제 ·
      경비 확정 카드에 그달 대상·합계 · 결재 승인·반려 · 재고 입고·불출 · 한 문장에 둘이면 카드 각각(detect_all).
서버는 대상을 찾아 카드(action)만 만든다. 저장·삭제·완료·취소·확정은 사용자가 카드의 [실행](또는 '네') 뒤에
화면이 기존 API(본인 권한)로 한다. 다른 사람 것은 찾지 않는다. API 가 없는 일(PJT 등록·할 일·발주 등)은 화면을 안내한다.
"""
import re

from app.domain import relweek as RW
from app.domain import josa as J
from app.domain.dates import add_days, dow_of

KINDS = ("todo_done", "todo_undone", "todo_delete", "todo_edit", "event_delete", "event_edit", "leave_cancel", "ot_cancel",
         "expense_close", "worklog", "daily_report", "worklog_view", "worklog_edit", "worklog_delete",
         "approval_ok", "approval_reject", "stock_in", "stock_out", "pjt_screen", "pjt_post", "expense_delete", "expense_edit",
         "todo_view", "event_deleted_view", "leave_view", "ot_view", "expense_status", "approval_view", "contract_ack")
# v5.4b 조회 종류: 카드 없이 결과만 말한다
VIEWS = ("worklog_view", "todo_view", "event_deleted_view", "leave_view", "ot_view", "expense_status", "approval_view")
TITLE = {"todo_done": "투두 완료", "todo_undone": "투두 완료 되돌리기", "todo_delete": "투두 삭제", "todo_edit": "투두 수정",
         "event_delete": "일정 삭제", "event_edit": "일정 수정", "leave_cancel": "휴가 신청 취소", "ot_cancel": "연장 신청 취소",
         "expense_close": "경비 확정(결재)", "worklog": "업무 기록", "daily_report": "일일 업무보고", "worklog_view": "업무 기록 조회",
         "worklog_edit": "업무 기록 수정", "worklog_delete": "업무 기록 삭제", "approval_ok": "결재 승인", "approval_reject": "결재 반려",
         "stock_in": "재고 입고", "stock_out": "재고 불출", "pjt_screen": "PJT", "pjt_post": "PJT 스레드에 글 올리기", "expense_delete": "경비 빼기", "expense_edit": "경비 수정",
         "todo_view": "투두 조회", "event_deleted_view": "삭제된 일정", "leave_view": "휴가 신청 조회", "ot_view": "연장 신청 조회",
         "expense_status": "경비 결재 상태", "approval_view": "결재 대기", "contract_ack": "계약서 내용 확인"}
MAX_ITEMS = 8
DOW = "일월화수목금토"
_LOG = r"(업무\s*기록|업무\s*일지|일보|업무\s*보고)"
_TD = r"(투두|할\s*일|todo)"
_EV = r"(일정|미팅|회의|스케줄|약속)"

# 문장(또는 절) → 확인 카드 종류. 위에서부터 먼저 맞는 것.
RULES = [
    ("worklog_view", re.compile(_LOG + r".{0,12}(보여|조회|확인해|뭐\s*(썼|있)|목록|내역|찾아)")),
    ("worklog_delete", re.compile(_LOG + r".{0,16}(지워|지우|삭제)")),
    ("worklog_edit", re.compile(_LOG + r".{0,16}(고쳐|수정|바꿔)")),
    ("pjt_post", re.compile(r"(스레드|쓰레드|대화방|채널).{0,40}(올려\s*(줘|주|놔|둬)|남겨\s*(줘|주)|공유해\s*(줘|주)|게시해|써\s*(줘|주)|적어\s*(줘|주))")),   # v5.7b
    ("pjt_screen", re.compile(r"(PJT|프로젝트).{0,16}(등록해|만들어|개설|할\s*일\s*(줘|지시|등록)|발주|지시)", re.I)),
    ("expense_edit", re.compile(r"경비.{0,24}(고쳐|수정|바꿔|변경)")),
    ("expense_delete", re.compile(r"경비.{0,16}(빼\s*줘|빼\s*주|빼줘|지워|삭제)")),
    ("todo_undone", re.compile(_TD + r".{0,20}(되돌|완료\s*취소|미완료로|다시\s*열)", re.I)),
    ("todo_delete", re.compile(_TD + r".{0,16}(지워|지우|삭제|빼\s*줘|없애)", re.I)),
    ("todo_edit", re.compile(_TD + r".{0,24}(바꿔|변경|수정|미뤄|고쳐)", re.I)),
    ("todo_done", re.compile(_TD + r".{0,20}(완료|끝냈|끝났|끝내|다\s*했|체크)|(완료|끝)\s*처리.{0,8}" + _TD, re.I)),
    ("event_delete", re.compile(_EV + r".{0,16}(지워|지우|삭제|빼\s*줘|없애)")),
    ("event_edit", re.compile(_EV + r".{0,24}(바꿔|변경|옮겨|미뤄|당겨|수정)")),
    ("event_edit", re.compile(r"^(?!.*(등록|새로|만들)).*?" + _EV + r"\S*\s.{0,30}(참석|함께할\s*사람|회의실)\S*.{0,24}(추가|넣어|지정|바꿔|변경|예약|잡아|빼)")),   # v5.5b 저장된 일정의 참석자·회의실
    ("leave_cancel", re.compile(r"(연차|휴가|반차|보상휴가).{0,16}(취소)")),
    ("ot_cancel", re.compile(r"(연장|야근|초과\s*근무).{0,16}(취소)")),
    ("expense_close", re.compile(r"경비.{0,16}(결재|상신|올려|확정|청구|제출)")),
    ("approval_reject", re.compile(r"(결재|기안|품의|문서).{0,16}반려")),
    ("approval_ok", re.compile(r"(결재|기안|품의|문서).{0,16}승인")),
    ("stock_in", re.compile(r"\d+\s*\S{0,3}\s*입고|입고\s*(해|처리|등록|좀)")),
    ("stock_out", re.compile(r"\d+\s*\S{0,3}\s*(불출|출고)|(불출|출고)\s*(해|처리|등록|좀)")),
    ("daily_report", re.compile(r"(일일\s*)?업무\s*보고|일보")),
    ("worklog", re.compile(r"(업무|한\s*일|작업).{0,10}(기록|일지)|업무\s*일지")),
]
_SPLIT = re.compile(r"(?:하고|그리고|한\s*다음|한\s*뒤에?|하면서)\s+|[,，]\s*|(?<=[?？])\s*")      # v5.4c 물음표 뒤에 이어진 말도 나눈다

# 카드의 실제 버튼 이름(화면 actions.js RUN_LABEL 과 같게). 없는 종류는 [실행].
RUN_WORD = {"worklog": "[저장]", "daily_report": "[저장]", "expense_close": "[경비 내역으로 확정]", "expense_delete": "[빼기]",
            "approval_ok": "[승인]", "approval_reject": "[반려]", "pjt_post": "[올리기]", "contract_ack": "[내용 확인]"}


def run_word(kind: str) -> str:
    w = RUN_WORD.get(kind, "[실행]")
    return w + J.josa(w.strip("[]"), "을/를")[len(w.strip("[]")):]


def guide(kind: str, title: str, form: bool = False) -> str:
    """카드가 실제로 나갔을 때의 안내 한 문장(버튼 이름은 카드와 같다).
    v5.5 form: 새 값을 말하지 않은 수정 카드 → 카드 양식에 적게 안내. 카드에 있는 칸만 말한다(v5.5c 여러 날·반복도 날짜·시각 칸이 있다)."""
    if form:
        what = "제목·기한" if kind == "todo_edit" else "제목·날짜·시각·회의실·함께할 사람"
        return f"{title} 카드를 띄웠어요. 바꿀 {what}을 카드 양식에 적고 {run_word(kind)} 눌러 주세요(말로 알려 주셔도 돼요)."
    return f"{title} 확인 카드를 띄웠어요. 확인하고 {run_word(kind)} 누르거나 '네'라고 답해 주세요."


# v5.4b 조회인지 실행인지 먼저 정한다(이 한 곳에서). 실행 말이 있으면 실행, 없고 묻는 말·끝난 일 말이 있으면 조회.
# '확인해 줘'처럼 묻는 말 뒤의 '해 줘'는 조회다. 애매하면 조회로 본다(조회 답 뒤에 '완료할까요?'를 붙이지 않는다).
_DO = re.compile(r"(완료|끝|삭제|취소)\s*처리\s*(해|좀|부탁)|처리해|지워(?!진|졌)|지우자|삭제해|취소해|기록해|기록\s*남겨|만들어|작성해|써\s*줘|"
                 r"신청해|올려(?!진|놓은|둔)|입고해|불출해|출고해|승인해|반려해|확정해|상신해|제출해|청구해|결재해|되돌려|바꿔|변경해|고쳐|수정해|"
                 r"옮겨|미뤄|당겨|빼\s*줘|빼\s*주|빼줘|없애|완료해|체크해|끝냈|끝났|저장해|등록해|잡아\s*줘")
_ASK = re.compile(r"보여\s*줘|보여\s*주|알려\s*줘|알려\s*주|조회|확인해\s*줘|확인\s*좀|뭐야|뭐\s*있|뭐였|있어\s*[?？]|있어\s*$|있나|있을까|"
                  r"없어\s*[?？]|목록|내역|상태|현황|몇\s*(개|건)|어떻게\s*(돼|됐)|대기\s*중")
_PAST = re.compile(r"완료한|완료된|삭제한|삭제된|지운|지워진|취소한|취소된|신청한|끝낸|반려된|승인된")
# v5.4c '할 일 끝났어?'·'다 했나요?'처럼 끝을 묻는 말은 조회('완료 처리해 줘'·'끝내 줘'는 실행)
_ENDQ = re.compile(r"(끝났|끝냈|다\s*했)\S*\s*[?？]|(끝났|끝냈|다\s*했)(나|니|는지|을까)")
_DO_STRONG = re.compile(r"처리해|끝내\s*줘|완료해|체크해|지워|삭제해|취소해")


def is_query(text: str) -> bool:
    t = text or ""
    if _ENDQ.search(t) and not _DO_STRONG.search(t):
        return True
    return not _DO.search(t) and bool(_ASK.search(t) or _PAST.search(t))


def _view(t: str):
    """조회 문장 → 조회 종류. 일정·재고·PJT·근무 같은 다른 조회는 None(my_info 조회가 답한다)."""
    if re.search(_LOG, t):
        return "worklog_view"
    if "경비" in t and re.search(r"결재|확정|상신|청구|제출|상태|현황", t):
        return "expense_status"
    if re.search(r"결재|기안|품의", t):
        return "approval_view"
    if re.search(_TD, t, re.I) and re.search(r"완료|끝낸|끝난|끝났|끝냈|다\s*했|체크|삭제|지운|지워진|되돌", t):
        return "todo_view"
    if re.search(_EV, t) and re.search(r"삭제|지운|지워진|취소", t):
        return "event_deleted_view"
    if re.search(r"연차|휴가|반차", t) and re.search(r"취소|신청|반려|승인", t):
        return "leave_view"
    if re.search(r"연장|야근|초과\s*근무", t) and re.search(r"취소|신청|반려|승인", t):
        return "ot_view"
    return None


VIEW_OF = {"todo_done": "todo_view", "todo_undone": "todo_view", "todo_delete": "todo_view", "todo_edit": "todo_view",
           "leave_cancel": "leave_view", "ot_cancel": "ot_view", "expense_close": "expense_status", "expense_delete": "expense_status",
           "approval_ok": "approval_view", "approval_reject": "approval_view", "worklog": "worklog_view", "daily_report": "worklog_view",
           "worklog_edit": "worklog_view", "worklog_delete": "worklog_view"}


# v5.8 내 계약서 확인(조회 말이어도 계약서 확인 카드: 요약 + [내용 확인]). PJT 문서의 '계약서'는 아니다.
CONTRACT = re.compile(r"근로\s*계약|프리랜서\s*계약|계약서")
_NOT_MINE = re.compile(r"PJT|프로젝트|발주|거래처|견적|고객사|납품|업로드|첨부|올려", re.I)


def detect(text: str):
    t = text or ""
    if CONTRACT.search(t) and not _NOT_MINE.search(t):
        return "contract_ack"
    if is_query(t):
        return _view(t)
    for kind, rx in RULES:
        if rx.search(t):
            return kind
    return None


def detect_all(text: str) -> list:
    """'투두 완료하고 내일 일정 지워줘' → [('todo_done', '투두 완료'), ('event_delete', '내일 일정 지워줘')]. 절마다 하나."""
    parts = [p.strip() for p in _SPLIT.split(text or "") if p and p.strip()]
    out, seen = [], set()
    for p in parts if len(parts) > 1 else [text or ""]:
        k = detect(p)
        if k and k not in seen:
            seen.add(k)
            out.append((k, p))
    if not out:
        k = detect(text)
        if k:
            out.append((k, text))
    return out


def _day(d):
    return f"{int(d[5:7])}/{int(d[8:10])}({DOW[dow_of(d)]})"


_STOP = (r"투두|할\s*일|todo|일정|스케줄|하나|좀|완료|처리|해\s*줘|해줘|주세요|지워|지우|삭제|취소|바꿔|변경|수정|옮겨|미뤄|당겨|고쳐|되돌려|되돌리기|"
         r"미완료로|다시\s*열어|빼\s*줘|없애|등록한|잡은|만든|어제|그제|그저께|오늘|내일|모레|글피|다다음\s*주|다음\s*주|담주|이번\s*주|지난\s*주|저번\s*주|"
         r"[월화수목금토일]요일|(오전|오후|저녁|아침|밤)?\s*\d{1,2}\s*시(\s*\d{1,2}\s*분|\s*반)?|\d{1,2}:\d{2}|\d{1,2}/\d{1,2}|\d{4}-\d{2}-\d{2}|"
         r"결재|기안|품의|문서|승인|반려|사유.*$|기한|마감|제목|내\s|나의|전부|모두|(?<!\S)(남은|남아\s*있는|중에|중|거|것|건|첫|마지막|그|저|있는|전체|다)(?!\S)")
_TAIL = re.compile(r"할래|할게|할까|하려고|하고\s*싶\S*|싶어\S*|싶은데|줄래|줘요?|부탁\S*|"     # v5.5 '수정할래·바꾸고 싶어'의 꼬리말
                   r"(바꾸|바꿀|고치|고칠|수정하|수정할|변경하|변경할|옮기|옮길)(고|려고|래|게)?")
_PART = re.compile(r"(으로|에서|까지|부터|을|를|은|는|이|가|의|에|도|로|랑|하고)$")


def _words(q: str) -> list:
    out = []
    for w in re.sub(_STOP, " ", q or "", flags=re.I).split():
        w = _PART.sub("", w) if len(w) > 2 else w
        if len(w) >= 2 and w not in ("하고", "처리", "그리고") and not _TAIL.fullmatch(w):   # v5.5 '수정할래·바꾸고 싶어'의 꼬리말
            out.append(w)
    return out


def _match(title: str, words: list) -> bool:
    t = (title or "").replace(" ", "")
    return all(w.replace(" ", "") in t for w in words) if words else True


def _range(inp: dict, said: str, today: str, default):
    a, b = str(inp.get("from") or inp.get("date") or ""), str(inp.get("to") or inp.get("date") or "")
    if len(a) == 10 and len(b) == 10:
        return a, b
    r = RW.text_range(said, today)
    return r or default


_TIME = re.compile(r"(오전|아침|오후|저녁|밤)?\s*(\d{1,2})\s*(?:시(?!\s*간)(?:\s*(\d{1,2})\s*분|\s*(반))?|:(\d{2}))")
_NEWVAL = r"\s*(?:으로|로)\s*(?:바꿔|변경|수정|옮겨|미뤄|당겨|고쳐)"


def _hm(t) -> str:
    h = int(t[2]) + (12 if t[1] in ("오후", "저녁", "밤") and int(t[2]) < 12 else 0)
    mi = int(t[3] or t[5] or (30 if t[4] else 0))
    return f"{h:02d}:{mi:02d}" if h < 24 and mi < 60 else ""


def _mins(hm: str) -> int:
    return int(hm[:2]) * 60 + int(hm[3:5])


def _fmt(m: int) -> str:
    m = min(m, 1440)
    return f"{m // 60:02d}:{m % 60:02d}"


def _new_time(said: str):
    """'3시 테스트 일정을 4시로 바꿔' → ('15:00', '16:00')  (이전 시각, 새 시각). 새 시각이 없으면 (old, '')"""
    s = said or ""
    new, near = "", ""
    m = re.search(_TIME.pattern + _NEWVAL, s)
    if m:
        t = _TIME.match(m.group(0).strip()) or _TIME.search(m.group(0))
        new = _hm(t) if t else ""
        near = s[max(0, m.start() - 4):m.end()]               # '새벽 4시로'처럼 시각 앞의 말까지
        s = s[:m.start()] + " " + s[m.end():]
    o = _TIME.search(s)
    old = _hm(o) if o else ""
    ampm = r"오전|오후|저녁|아침|밤|새벽"
    pm = lambda t, txt: _fmt(_mins(t) + 720) if t and 60 <= _mins(t) < 420 and not re.search(ampm, txt) else t   # v5.5 '4시'만 말하면 오후(근무 시간)
    if old:
        old = pm(old, s[max(0, o.start() - 4):o.end()])
    if new and old and not re.search(ampm, near) and _mins(new) < _mins(old) and _mins(new) + 720 < 1440:
        new = _fmt(_mins(new) + 720)                       # '오후 3시 … 4시로' 는 16시
    elif new:
        new = pm(new, near)
    return old, new


def _new_title(said: str) -> str:
    m = re.search(r"제목(?:을|를|은)?\s*['\"“]?(.+?)['\"”]?" + _NEWVAL, said or "")
    return m.group(1).strip()[:80] if m else ""


def _new_due(said: str, today: str) -> str:
    m = re.search(r"(?:기한|마감)?(?:을|를|은)?\s*(\S+(?:\s*[월화수목금토일]요일)?)" + _NEWVAL, said or "")
    if not m:
        return ""
    w = m.group(1)
    d = RW.rel_day(w, today)
    if d:
        return d
    r = RW.text_range(w, today)
    if r and r[0] == r[1]:
        return r[0]
    from app.agent.fallback import _date as fdate
    return fdate(w, today) or ""


def _strip_new(said: str) -> str:
    """대상 찾기용: '…로 바꿔' 새 값 부분을 뺀다."""
    s = re.sub(r"제목(?:을|를|은)?\s*['\"“]?(.+?)['\"”]?" + _NEWVAL + r"\S*", " ", said or "")
    s = re.sub(r"\S+" + _NEWVAL + r"\S*", " ", s)
    return s


def _pick(items):
    items = items[:MAX_ITEMS]
    return {"items": items, "pick": 0 if len(items) == 1 and not items[0].get("blocked") else None,
            "note": "대상을 고르세요." if len(items) > 1 else ""}


def _rule_kind(t: str):
    for kind, rx in RULES:
        if rx.search(t or ""):
            return kind
    return None


def _clause(said: str, kind: str) -> str:
    """'투두 하나 완료 처리하고 오늘 일정 알려줘' + todo_done → '투두 하나 완료 처리'. 맞는 절이 없으면 문장 그대로."""
    parts = [p.strip() for p in _SPLIT.split(said or "") if p and p.strip()]
    if len(parts) < 2:
        return said
    for p in parts:
        k = detect(p) if is_query(p) else _rule_kind(p)
        if k == kind or VIEW_OF.get(kind) == k or _rule_kind(p) == kind:
            return p
    return said


def resolve(ctx, user, inp: dict, today: str, said: str = "") -> dict:
    """propose_action → {"action": 카드} | {"none": 안내(조회 결과 포함)} | {"error": 안내}"""
    from app.services import leave_ot_service as lv
    from app.services import my_items as MI
    from app.services import worklog_service as WL
    inp = inp or {}
    kind = inp.get("kind") or detect(said)
    if kind not in KINDS:
        return {"error": "할 일을 알아듣지 못했습니다. 예: '회의록 투두 완료', '내일 일정 지워 줘', '다음 주 월요일 연차 취소'."}
    if kind == "contract_ack":
        return _contract_ack(ctx, user)
    said = _clause(said, kind)                       # v5.4c 복합 문장은 이 종류의 절만 본다(조회 판정·대상 찾기)
    if kind == "pjt_screen" and re.search(r"스레드|쓰레드|대화방|답글", said or ""):          # v5.7b 스레드 말은 할 일 탭 안내 대신 스레드 조회
        return {"none": "PJT 대화 스레드 질문이라 할 일 화면 안내를 하지 않았습니다.", "lookup": True, "thread": True}
    if kind == "pjt_screen" and said and is_query(said) and not re.search(r"등록해|만들어|개설|올려|지시|요청해", said):
        return {"none": "PJT 조회 질문이라 화면 안내를 하지 않았습니다.", "lookup": True, "pjt": True}      # v5.6 '○○ 프로젝트 발주 현황 보여줘'는 lookup_pjt
    if kind not in VIEWS and kind != "pjt_screen" and said and is_query(said):      # v5.4b 조회 문장에는 카드를 띄우지 않는다
        kind = _view(said) or VIEW_OF.get(kind)
        if not kind:
            return {"none": "조회 질문이라 확인 카드를 만들지 않았습니다.", "view": True, "lookup": True}
    edit = kind in ("todo_edit", "event_edit", "worklog_edit")
    words = _words(inp.get("query") or (_strip_new(said) if edit else said))        # v5.4b 종류만 넘어와도 문장의 제목으로 좁힌다
    base = {"kind": kind, "title": TITLE[kind]}

    if kind in VIEWS and kind != "worklog_view":
        return _view_result(ctx, user, kind, said, today)

    if kind == "expense_edit":
        return {"none": "경비 금액·내용은 채팅에서 고칠 수 없습니다. /경비 목록에서 그 건을 [빼기]로 뺀 뒤 바른 금액으로 다시 담아 주세요"
                        "(예: '12/16 택시 15000원')."}

    if kind == "expense_delete":
        from app.services import expense_service as EX
        bd = EX.board(ctx, user)
        day = ""
        m = re.search(r"(\d{1,2})\s*[/.월]\s*(\d{1,2})", said or "")
        if m:
            y = int(today[:4]) - (1 if int(m.group(1)) > int(today[5:7]) + 1 else 0)
            day = f"{y}-{int(m.group(1)):02d}-{int(m.group(2)):02d}"
        else:
            from app.agent.fallback import _date as fdate
            day = fdate(said or "", today) or ""
        ws = [w for w in _words(re.sub(r"\d{1,2}\s*월\s*\d{1,2}\s*일?|경비|목록에서|에서|빼\s*줘|빼\s*주|빼줘|빼", " ", said or "")) if "경비" not in w]
        rows = [x for x in bd["items"] if (not day or x["date"] == day) and _match(x["label"], ws)]
        if not rows:
            what = " ".join(([_day(day)] if day else []) + ws) or "그"
            return {"none": f"{what} 경비가 없습니다. /경비 로 담아 둔 목록을 볼 수 있어요."}
        items = [{"id": x["id"], "label": f"{x['date'][5:].replace('-', '/')} {x['label']} {x['amt']:,}원",
                  "sub": "확정한 달의 건입니다. 빼면 확정 내역에서도 빠집니다." if bd["months"].get(x["date"][:7]) else ""} for x in rows[-MAX_ITEMS:]]
        return {"action": {**base, **_pick(items)}}

    if kind == "pjt_post":
        return _pjt_post(ctx, user, inp, said, base)

    if kind == "pjt_screen":
        return {"none": "PJT 등록·할 일 지시·발주는 채팅에서는 등록하지 않습니다. 새 PJT 는 [PJT등록] 화면(또는 /PJT 등록), "
                        "진행 중인 PJT 의 할 일·발주는 [PJT수행] 화면에서 해 주세요. PJT 현황 조회는 여기서 할 수 있어요."}

    if kind in ("todo_done", "todo_undone", "todo_delete", "todo_edit"):
        want_done = kind == "todo_undone"
        pool = [t for t in MI.todos(ctx, user) if bool(t.get("done")) == want_done or kind in ("todo_delete", "todo_edit")]
        if kind in ("todo_delete", "todo_edit"):
            pool = [t for t in pool if not t.get("done")] or pool
        rows = [t for t in pool if _match(t.get("title"), words)]
        if not rows and words and pool:
            return {"none": f"'{' '.join(words)}' " + {"todo_done": "남은 투두가 없습니다.", "todo_undone": "완료한 투두가 없습니다.",
                                                      "todo_delete": "투두가 없습니다.", "todo_edit": "투두가 없습니다."}[kind]}
        if not rows:
            return {"none": {"todo_done": "완료할 남은 투두가 없습니다.", "todo_undone": "되돌릴 완료 투두가 없습니다.",
                             "todo_delete": "지울 투두가 없습니다.", "todo_edit": "고칠 투두가 없습니다."}[kind]}
        patch = {}
        if kind == "todo_edit":
            nt = str(inp.get("text") or "").strip()[:80] or _new_title(said)
            nd = str(inp.get("date") or "")[:10] if len(str(inp.get("date") or "")) >= 10 else _new_due(said, today)
            if not nt and not nd:
                m = re.search(r"(?:을|를)\s*['\"“]?(.+?)['\"”]?" + _NEWVAL, said or "")
                nt = m.group(1).strip()[:80] if m and not _new_due(m.group(1) + "로 바꿔", today) else ""
            if nd:
                patch["due"] = nd
            if nt:
                patch["title"] = nt
        items = []                                        # v5.5 새 값을 말하지 않았으면 카드 양식(cur 에서 시작)에 적게 한다
        for t in rows[-MAX_ITEMS:]:
            it = {"id": t["id"], "label": t.get("title") or "(제목 없음)", "sub": f"기한 {t['due']}" if t.get("due") else ""}
            if kind == "todo_edit":
                due = str(t.get("due") or "")                  # 날짜 칸에 못 넣는 글 기한('다음 주 월요일')은 빈칸(안 건드리면 그대로 둔다)
                it["cur"] = {"title": t.get("title") or "", "due": due if re.fullmatch(r"\d{4}-\d{2}-\d{2}", due) else "", "detail": t.get("detail") or ""}
            if t.get("kind") == "assigned" and kind in ("todo_delete", "todo_edit"):
                it["blocked"] = "지시받은 투두는 완료 체크만 할 수 있습니다."
            if patch:
                it["patch"] = patch
                it["after"] = " · ".join(([f"제목 → {patch['title']}"] if "title" in patch else []) + ([f"기한 → {patch['due']}"] if "due" in patch else []))
            items.append(it)
        return {"action": {**base, **_pick(items), **({"form": True} if kind == "todo_edit" else {}), **({"blank": True} if kind == "todo_edit" and not patch else {})}}

    if kind in ("event_delete", "event_edit"):
        a, b = _range(inp, said, today, (today, add_days(today, 30)))
        pin = ctx.repo.get("cal_events", str(inp.get("id") or "")) if inp.get("id") else None    # v5.5b 열린 수정 카드의 그 일정
        if pin and pin.get("uid") == user["id"]:
            rows, words = [MI._pub(pin)], []
        elif re.search(r"(어제|그제|그저께)\s*(등록|잡|만든|넣)", said or ""):           # '어제 등록한 일정' = 등록한 날 기준
            day = add_days(today, -1 if "어제" in said else -2)
            rows = [e for e in ctx.repo.find("cal_events", where={"uid": user["id"]}) if str(e.get("t") or "")[:10] == day]
            rows = [MI._pub(e) for e in sorted(rows, key=lambda e: (e["date"], e.get("time") or ""))]
        else:
            rows = MI.events(ctx, user, user["id"], a, b)
        old, new = ("", "")
        patch = {}
        if kind == "event_edit":
            old, new = _new_time(said)
            new = str(inp.get("time") or "")[:5] or new
            nt = str(inp.get("title") or inp.get("text") or "").strip()[:80] or _new_title(said)
            if nt:
                patch["title"] = nt
            from app.services import entry_service as ES
            nroom = ES.room_in(str(inp.get("room") or "")) or ES.room_in(said) if (inp.get("room") or re.search(r"회의실|룸|호기|라라|베란다|에어|탈건|휴게실", said or "")) else ""
            npeople = [p for p in re.split(r"[,\s·]+", str(inp.get("people") or "")) if p] or ES.people_in(ctx, user, said)
            if nroom:
                patch["room"] = nroom
            attr = re.compile(r"(참석|회의실|함께할|사람|추가|예약|지정|넣어|잡아|조직도|병행|대상자|싶)\S*|(룸|호기)\S*$")
            words = [w for w in words if not attr.match(w) and not any(n in w for n in npeople) and not (nroom and ES.room_in(w) == nroom)]
            if old and not pin:
                rows = [e for e in rows if (e.get("time") or "") == old] or rows
        all_rows = rows
        rows = [e for e in all_rows if _match(e.get("title"), words)]
        if not rows and words:
            loose = [w for w in words if not re.fullmatch(_EV, w)]
            rows = [e for e in all_rows if _match(e.get("title"), loose)] if len(loose) < len(words) else []
            if not rows and loose and all_rows:
                return {"none": f"'{' '.join(loose)}' 일정이 없습니다(다른 사람 일정은 찾지 않습니다)."}
        seen, items = set(), []
        for e in rows:                                             # 여러 날 일정(series)은 한 줄로
            key = e.get("series") or e["id"]
            if key in seen:
                continue
            seen.add(key)
            shape, grp = MI.shape_of(ctx, user, e)                # v5.5c 묶음 번호가 아니라 실제 모양: single · span(여러 날) · repeat(반복)
            multi = shape != "single"
            it = {"id": e["id"], "label": f"{_day(e['date'])} {e.get('time') or '종일'} {e.get('title') or ''}".strip(),
                  "sub": "여러 날 일정 전체가 지워집니다" if multi and kind == "event_delete" else ""}
            if kind == "event_edit":
                it["cur"] = {"title": e.get("title") or "", "date": e["date"], "time": e.get("time") or "", "end": e.get("end") or "",
                             "allDay": bool(e.get("allDay") or not e.get("time")), "room": e.get("room") or "", "people": e.get("people") or "",
                             "noRoom": e.get("kind") in ES.NO_ROOM}
                it["shape"] = shape
                if shape == "span":                                # 여러 날: 시작일~종료일, 첫날 시작·마지막 날 종료
                    it["cur"].update(date=grp[0]["date"], endDate=grp[-1]["date"], time=grp[0].get("time") or "",
                                     end=grp[-1].get("end") or "", allDay=all(r.get("allDay") for r in grp))
                elif shape == "repeat":                            # 반복: 이 회차 값 + 회차 수(카드에서 이번만·오늘 이후 전체를 고른다)
                    it["cur"]["count"] = len(grp)
                p = dict(patch)
                if npeople:                                        # 말한 사람은 지금 참석자 뒤에 더한다
                    have = [x for x in re.split(r"\s*[,·]\s*", e.get("people") or "") if x]
                    add = [n for n in npeople if not any(n in h for h in have)]
                    if add:
                        p["people"] = ", ".join(have + add)[:80]
                if p.get("room") and e.get("kind") in ES.NO_ROOM:
                    p.pop("room")
                if new:                                            # v5.5c 여러 날·반복도 카드에서 고친다(캘린더 화면으로 보내지 않는다)
                    if shape == "span":
                        p["time"] = new                            # 첫날 시작 시각(마지막 날 종료는 그대로)
                    else:
                        dur = (_mins(e["end"]) - _mins(e["time"])) if e.get("time") and e.get("end") and e["end"] > e["time"] else 60
                        p.update(time=new, end=_fmt(min(_mins(new) + dur, 1410)))
                it["patch"] = p
                it["after"] = " · ".join(([f"{p['time']}~{p.get('end') or it['cur']['end']}"] if "time" in p else []) + ([f"제목 → {p['title']}"] if "title" in p else [])
                                         + ([f"회의실 → {p['room']}"] if "room" in p else []) + ([f"함께할 사람 → {p['people']}"] if "people" in p else []))
            items.append(it)
        if not items:
            return {"none": "고칠 내 일정이 없습니다." if kind == "event_edit" else "지울 내 일정이 없습니다(다른 사람 일정은 지우지 않습니다)."}
        ed = {}
        if kind == "event_edit":
            ed = {"form": True, **({"blank": True} if not any(i.get("patch") for i in items) else {})}
        return {"action": {**base, **_pick(items), **ed}}

    if kind == "leave_cancel":
        a, b = _range(inp, said, today, (add_days(today, -31), add_days(today, 365)))
        seen, items = set(), []
        for l in lv.my_leaves(ctx, user["id"]):
            if not (a <= l["date"] <= b) or l["status"] not in ("대기", "승인"):
                continue
            key = l.get("group") or l["id"]
            if key in seen:
                continue
            seen.add(key)
            items.append({"id": l["id"], "label": l.get("summary") or f"{_day(l['date'])} {l.get('label') or '휴가'}", "sub": l["status"],
                          "blocked": "" if l["can_cancel"] else "지난 승인 건·마감된 주는 관리자에게 요청하세요."})
        if not items:
            return {"none": "그 기간에 취소할 휴가 신청이 없습니다."}
        return {"action": {**base, **_pick(items)}}

    if kind == "ot_cancel":
        a, b = _range(inp, said, today, (add_days(today, -31), add_days(today, 365)))
        items = [{"id": r["id"], "label": f"{_day(r['date'])} {r['from']}~{r['to']}" + (f" · {r['reason']}" if r.get("reason") else ""), "sub": r.get("status") or "",
                  "blocked": "" if r["can_cancel"] else "취소할 수 없는 신청입니다(지난 승인 건은 관리자에게)."}
                 for r in lv.my_ot(ctx, user["id"]) if a <= r["date"] <= b and r.get("status") in ("대기", "승인")]
        if not items:
            return {"none": "그 기간에 취소할 연장 신청이 없습니다."}
        return {"action": {**base, **_pick(items)}}

    if kind == "expense_close":
        from app.services import expense_service as EX
        month = str(inp.get("month") or "")[:7]
        mm = re.search(r"(?<!\d)(1[0-2]|[1-9])\s*월", said or "")
        if len(month) != 7 and mm:                    # v5.7c '12월 경비 결재'는 그달(올해, 지금보다 두 달 넘게 앞이면 지난해)
            y, m_ = int(today[:4]), int(mm.group(1))
            month = f"{y - 1 if m_ > int(today[5:7]) + 1 else y}-{m_:02d}"
        if len(month) != 7:
            r = RW.text_range(said, today)
            month = (r[0] if r else today)[:7]
        bd = EX.board(ctx, user)
        rows = [x for x in bd["items"] if (x["date"] or "")[:7] == month]
        on = [x for x in rows if x["on"]]
        mo = int(month[5:])
        if bd["months"].get(month):
            return {"none": f"{mo}월 경비는 이미 확정했습니다. 체크를 바꾸면 내역이 같이 수정됩니다(/경비 로 목록을 볼 수 있어요)."}
        if not rows:
            return {"none": f"{mo}월에 모아 둔 경비가 없습니다. '12/16 택시 12800원'처럼 한 줄로 담아 주세요."}
        if not on:
            return {"none": f"{mo}월 경비 {len(rows)}건 중 체크된 건이 없습니다. /경비 목록에서 올릴 건을 체크한 뒤 다시 말해 주세요."}
        total = sum(x["amt"] for x in on)
        items = [{"id": x["id"], "label": f"{x['date'][5:].replace('-', '/')} {x['label']} {x['amt']:,}원"} for x in on[:20]]
        return {"action": {**base, "month": month, "info": True, "items": items, "pick": None, "total": total,
                           "note": f"{mo}월 체크된 {len(on)}건, 합계 {total:,}원을 경비 내역으로 확정합니다" +
                                   (f"(체크 안 된 {len(rows) - len(on)}건은 빠집니다)" if len(rows) > len(on) else "") + ". [경비 내역으로 확정]을 누르거나 '네'라고 답하면 확정됩니다."}}

    if kind in ("approval_ok", "approval_reject"):
        from app.services import approval_service as AP
        docs = AP.inbox(ctx, user)["todo"]
        rows = [d for d in docs if _match(f"{d.get('no') or ''} {d.get('title') or ''} {d.get('drafter_name') or ''}", words)] or docs
        if not rows:
            return {"none": "지금 내 차례인 결재 문서가 없습니다."}
        items = [{"id": d["id"], "label": f"{d.get('no') or ''} {d.get('title') or ''}".strip(), "sub": f"{d.get('kind_name') or ''} · 기안 {d.get('drafter_name') or ''}"} for d in rows]
        out = {**base, **_pick(items)}
        if kind == "approval_reject":
            m = re.search(r"(?:사유|이유)\s*(?:는|은)?\s*[:：]?\s*(.+)$", said or "")
            out.update(textBox=True, textLabel="반려 사유", text=(m.group(1).strip()[:200] if m else ""),
                       note=(out["note"] + " " if out["note"] else "") + "반려 사유를 적은 뒤 [실행]을 눌러 주세요.")
        return {"action": out}

    if kind in ("stock_in", "stock_out"):
        from app.services import stock_service as ST
        from app.errors import AppError
        m = re.search(r"(\d+)\s*(개|박스|box|ea|권|장|롤|팩|병|통|세트|묶음|대|EA)?\s*(?:을|를)?\s*(?:입고|불출|출고)", said or "", re.I) or re.search(r"(\d+)\s*(개|박스|ea|권|장|롤|팩|병|통|세트|묶음|대)", said or "", re.I)
        qty = int(inp.get("qty") or (m.group(1) if m else 0) or 0)
        name = str(inp.get("query") or "").strip()
        if not name:
            name = re.sub(r"(?<![A-Za-z\d])\d+\s*(개|박스|box|ea|권|장|롤|팩|병|통|세트|묶음|대)(?![가-힣A-Za-z])|(?<![A-Za-z\d])\d+\s*(?=(?:을|를)?\s*(?:입고|불출|출고))|"
                          r"입고|불출|출고|재고|해\s*줘|해줘|처리|등록|좀|주세요|[은는이가을를]\s", " ", said or "", flags=re.I)
            name = re.sub(r"\s+", " ", name).strip(" ,.을를")
        if not qty or not name:
            return {"error": "품목과 수량을 함께 말해 주세요. 예: 'A4 용지 10개 입고', '토너 2개 불출'."}
        try:
            r = ST.lookup(ctx, name)
        except AppError as e:
            return {"error": e.message}
        cands = [r["item"]] if r.get("item") else r.get("similar") or []
        if not cands:
            return {"none": f"'{name}' 품목이 없습니다. 새 품목이면 바코드로 먼저 등록해 주세요(/재고 등록)."}
        out_ = kind == "stock_out"
        items = []
        for it in cands[:5]:
            after = it["qty"] - qty if out_ else it["qty"] + qty
            items.append({"id": it["id"], "label": f"{it['name']} {'불출' if out_ else '입고'} {qty}{it['unit']}",
                          "sub": f"현재 {it['qty']}{it['unit']} → {after}{it['unit']}", "patch": {"kind": "out" if out_ else "in", "item_id": it["id"], "qty": qty},
                          "blocked": f"현재 {it['qty']}{it['unit']}이라 {qty}{it['unit']}을 불출할 수 없습니다." if out_ and after < 0 else ""})
        return {"action": {**base, **_pick(items)}}

    # 업무 기록 · 일일 업무보고
    daily = kind == "daily_report" or bool(re.search(r"일보|업무\s*보고", said or ""))
    if kind in ("worklog_view", "worklog_edit", "worklog_delete"):
        r = RW.text_range(said, today) or ((RW.rel_day(said, today),) * 2 if RW.rel_day(said, today) else None)
        if not r:                                    # v5.4c 문장에 날짜·기간이 없으면 모델이 넘긴 date 를 쓰지 않는다: 최근 7일
            r = (today, today) if "오늘" in (said or "") else (add_days(today, -6), today)
        rows = WL.mine(ctx, user, r[0], r[1])
        if re.search(r"일보|업무\s*보고", said or ""):
            rows = [x for x in rows if x["kind"] == "daily"]
        elif re.search(r"업무\s*기록|업무\s*일지", said or ""):
            rows = [x for x in rows if x["kind"] == "log"]
        span = _day(r[0]) if r[0] == r[1] else f"{_day(r[0])}~{_day(r[1])}"
        if not rows:
            return {"none": f"{span}에 저장된 " + J.josa('일일 업무보고' if daily else '업무 기록', '이/가') + " 없습니다."}
        if kind == "worklog_view":
            lines = [f"{span} 저장된 기록 {len(rows)}건입니다."]
            for x in rows[-10:]:
                lines.append(f"- {_day(x['date'])} {WL.KINDS[x['kind']]}: " + x["text"].replace("\n", " / ")[:200])
            return {"none": "\n".join(lines), "view": True}
        items = [{"id": x["id"], "label": f"{_day(x['date'])} {WL.KINDS[x['kind']]}", "sub": x["text"].split("\n")[-1][:60], "text": x["text"]} for x in rows[-MAX_ITEMS:]]
        out = {**base, **_pick(items)}
        if kind == "worklog_edit":
            nt = str(inp.get("text") or "").strip()
            out.update(textBox=True, textLabel="고친 내용", text=nt or items[-1]["text"], pick=out["pick"] if out["pick"] is not None else len(items) - 1,
                       note="내용을 고친 뒤 [실행]을 누르거나 '네'라고 답하면 저장됩니다.")
        return {"action": out}
    date = str(inp.get("date") or "")[:10]
    if len(date) != 10:
        r = RW.text_range(said, today)
        date = r[0] if r and r[0] == r[1] else today
    if date > today:
        return {"error": "앞날의 업무는 기록하지 않습니다. 오늘이나 지난 날짜로 말해 주세요."}
    wk = "daily" if kind == "daily_report" else "log"
    note = str(inp.get("text") or "")[:2000]
    return {"action": {**base, "date": date, "text": WL.draft(ctx, user, wk, date, note), "wk": wk, "textBox": True,
                       "note": "내용을 고친 뒤 [저장]을 누르거나 '네'라고 답하면 저장됩니다."}}


# ---------- v5.7b PJT 대화 스레드에 글 올리기(확인 카드: [올리기]·'네' 뒤 화면이 기존 /projects/{pid}/messages 로) ----------
_QUOTE = re.compile(r"[\"“”'‘’「」『』]([^\"“”'‘’「」『』]{2,})[\"“”'‘’「」『』]")
_SAY = re.compile(r"(?:스레드|쓰레드|대화방|채널)\S*\s+(.+?)\s*(?:이?라고|하고|라는\s*글을?|라는\s*내용을?|내용을?|글을?)?\s*(?:올려|남겨|공유해|게시해|써|적어)")


def post_text(said: str) -> str:
    """'발주파트 스레드에 "서버 견적 받았습니다" 올려 줘' → 서버 견적 받았습니다. 따옴표가 없으면 '스레드에 … 라고 올려'의 … ."""
    s = said or ""
    m = _QUOTE.search(s)
    if m:
        return m.group(1).strip()
    m = _SAY.search(s)
    if not m:
        return ""
    t = m.group(1).strip()
    t = re.sub(r"^(에|에다|에다가|으로|로)\s+", "", t)
    if re.fullmatch(r"(글|내용|이거|그거|해야\s*(할|되는)\S*|할\s*일|정리\S*|요약\S*|뭐\S*)", t) or len(t) < 2:
        return ""
    return t


def _pjt_post(ctx, user, inp, said, base):
    from app.services import chat_lookup as CL
    from app.services import project_service as P
    text = str(inp.get("text") or "").strip() or post_text(said)
    if re.match(r"\s*(/|@(에이전트|AI)(\s|$))", text, re.I):
        return {"none": "/명령이나 @에이전트 는 PJT수행 화면의 입력창에서 써 주세요. 채팅에서는 일반 글만 올릴 수 있습니다."}
    q = str(inp.get("query") or "").strip()
    rows, denied = CL._visible_or_denied(ctx, user, q or said)
    if not rows and denied:
        return {"none": "그 프로젝트를 볼 권한이 없습니다. 프로젝트 대화 스레드는 투입 인력과 소유자·전사 관리자만 볼 수 있습니다."}
    if not rows and not q:
        rows = [r for r in P.list_mine(ctx, user) if not r["closed"]]
    if not rows:
        return {"none": "글을 올릴 프로젝트를 찾지 못했습니다. 프로젝트 이름이나 코드를 함께 말해 주세요."}
    want = str(inp.get("thread") or "").strip()
    items, miss = [], []
    for r in rows[:MAX_ITEMS]:
        p = P.get_project(ctx, r["id"])
        t = CL._thread_pick(p, "" if want else said, want)
        hit = bool(t)
        if not t:
            if want or len(p["threads"]) > 1:
                miss.append(p)
                if want:
                    continue
            t = next(x for x in p["threads"] if x["id"] == "main")
        why = ("완료된 프로젝트는 읽기 전용입니다." if p.get("closed") else
               "보관된 스레드라 글을 올릴 수 없습니다." if t.get("archived") else
               "이 프로젝트 대화에 참여할 수 없습니다." if not P.can_chat(p, user) else "")
        items.append({"id": f"{p['id']}:{t['id']}", "pid": p["id"], "th": t["id"], "label": f"{p['code']} {p['name']} · # {t['name']}",
                      "sub": (t.get("topic") or "") + (" · 보관됨" if t.get("archived") else ""), "blocked": why, "hit": hit})
    if any(x["hit"] for x in items):                 # 문장에 든 스레드 이름이 있는 프로젝트만
        items = [x for x in items if x["hit"]]
    for x in items:
        x.pop("hit")
    if not items:
        names = ", ".join("# " + t["name"] for p in miss[:1] for t in p["threads"])
        return {"none": f"'{want}' 스레드를 찾지 못했습니다." + (f" 이 프로젝트의 스레드: {names}" if names else "")}
    if not text:
        return {"none": "스레드에 올릴 글 내용을 알려 주세요. 예: '발주파트 스레드에 \"견적 받았습니다\" 올려 줘'.", "lookup": True, "thread": True}
    out = {**base, **_pick(items), "textBox": True, "textLabel": "올릴 글", "text": text[:2000],
           "note": "글을 확인하고 [올리기]를 누르거나 '네'라고 답하면 그 스레드에 올라갑니다."}
    return {"action": out}


def _contract_line(v: dict) -> str:
    f = v["form"]
    a = (f.get("pay") or {}).get("amount")
    amt = f"{a:,}원" if isinstance(a, int) else "금액 미기재"
    s = f"{v['kind_name']} · {v['start']}부터" + (" (기간의 정함 없음)" if v.get("open_end") else f" {v['end'] or ''}까지") + f" · {v['basis_name']} {amt}"
    if v["kind"] == "labor":
        h = f.get("hours") or {}
        if h.get("start") and h.get("end"):
            s += f" · {h['start']}~{h['end']}"
        if f.get("work_days"):
            s += f" · 주 {len(f['work_days'])}일"
        if f.get("place"):
            s += f" · {f['place']}"
    else:
        if (f.get("place") or {}).get("mode"):
            s += f" · {f['place']['mode']}"
        if f.get("scope"):
            s += f" · {f['scope'][:40]}"
    return s


def _contract_ack(ctx, user) -> dict:
    """v5.8 본인 계약서: 교부(확인 전) 계약이 있으면 짧은 요약 + [내용 확인] 카드, 없으면 요약만(저장 없음)."""
    from app.services import contract_service as CS
    rows = CS.mine(ctx, user)
    if not rows:
        return {"none": "교부받은 계약서가 없습니다. 계약서는 회사(전사 관리자)가 작성해 교부하면 업무 › 근태 › 내 계약·급여에서 볼 수 있습니다.", "view": True}
    views = [CS.view(ctx, ctx.repo.get(CS.COLL, r["id"]), user) for r in rows]
    wait = [v for v in views if v["status"] == "교부"]
    if not wait:
        v = views[0]
        when = (v.get("ack_at") or "")[:10]
        return {"none": f"내 계약서: {_contract_line(v)} · 상태 {v['status']}" + (f"(본인 확인 {when})" if when else "") +
                        ". 전체 내용은 업무 › 근태 › 내 계약·급여에서 볼 수 있습니다.", "view": True}
    items = [{"id": v["id"], "label": _contract_line(v), "sub": f"교부 {(v.get('issued_at') or '')[:10]} · 전체 내용은 업무 › 근태 › 내 계약·급여"} for v in wait]
    say = "교부받은 계약서 요약입니다.\n" + "\n".join(f"- {x['label']}" for x in items)
    return {"action": {"kind": "contract_ack", "title": TITLE["contract_ack"], **_pick(items), "say": say,
                       "note": "내용을 확인했으면 [내용 확인]을 누르거나 '네'라고 답해 주세요. 워크허브 안의 '내용 확인' 기록이며 법적 전자서명이 아닙니다."}}


def resolve_all(ctx, user, said: str, today: str) -> list:
    """문장의 확인 작업 전부(절마다 하나) → [(kind, 결과)]"""
    return [(k, resolve(ctx, user, {"kind": k}, today, part if len(part) > 4 else said)) for k, part in detect_all(said)]


def _view_result(ctx, user, kind, said, today) -> dict:
    """조회 종류 → {"none": 결과 글, "view": True}. 카드를 만들지 않는다."""
    from app.services import leave_ot_service as lv
    from app.services import my_items as MI
    out = lambda s: {"none": s, "view": True}
    if kind == "event_deleted_view":
        return out("삭제된 일정 이력은 채팅에서 볼 수 없습니다. 지금 남아 있는 일정은 '이번 주 일정 보여줘'처럼 물어보거나 [캘린더근태] 화면에서 확인해 주세요.")
    if kind == "todo_view":
        but = re.search(r"(삭제|지운|지워진|없앤)\S*\s*(거|것|건)?\s*(말고|빼고|제외)|(삭제|지우)\S*지\s*않|안\s*(지운|삭제한)|남은", said or "")
        if re.search(r"삭제|지운|지워진|없앤", said or "") and not but:      # v5.4d '삭제된 거 말고 남은 거'는 남은 투두
            return out("삭제된 투두 이력은 채팅에서 볼 수 없습니다. 남은 투두는 '/투두', 완료한 투두는 '할 일 완료한 거 보여줘'로 볼 수 있어요.")
        done = bool(re.search(r"완료|끝낸|끝난|끝났|끝냈|다\s*했|체크", said or ""))
        rows = [t for t in MI.todos(ctx, user) if bool(t.get("done")) == done]
        what = "완료한 투두" if done else "남은 투두"
        if not rows:
            return out(f"{J.josa(what, '이/가')} 없습니다.")
        lines = [f"{what} {len(rows)}건입니다."] + [f"- {t.get('title') or '(제목 없음)'}" + (f" (기한 {t['due']})" if t.get("due") else "") for t in rows[-10:]]
        return out("\n".join(lines))
    if kind in ("leave_view", "ot_view"):
        st = ("취소",) if re.search(r"취소", said or "") else ("반려",) if re.search(r"반려", said or "") else \
             ("승인",) if re.search(r"승인된|승인\s*난", said or "") else ("대기", "승인")
        r = RW.text_range(said, today)
        a, b = r if r else ("0000-00-00", "9999-99-99")
        name = "휴가 신청" if kind == "leave_view" else "연장 신청"
        what = f"{'·'.join(st)}된 {name}" if st != ("대기", "승인") else f"대기·승인 중인 {name}"
        lines, seen = [], set()
        if kind == "leave_view":
            for l in lv.my_leaves(ctx, user["id"]):
                key = (l.get("group") or l["id"], l["status"])
                if l["status"] in st and a <= l["date"] <= b and key not in seen:
                    seen.add(key)
                    lines.append(f"- {l.get('summary') or _day(l['date']) + ' ' + (l.get('label') or '휴가')} · {l['status']}")
        else:
            for x in lv.my_ot(ctx, user["id"]):
                if x.get("status") in st and a <= x["date"] <= b:
                    lines.append(f"- {_day(x['date'])} {x['from']}~{x['to']}" + (f" · {x['reason']}" if x.get("reason") else "") + f" · {x['status']}")
        if not lines:
            return out(f"{J.josa(what, '이/가')} 없습니다.")
        return out("\n".join([f"{what} {len(lines)}건입니다."] + lines[:10]))
    if kind == "expense_status":
        from app.services import expense_service as EX
        r = RW.text_range(said, today)
        month = (r[0] if r else today)[:7]
        mo = int(month[5:])
        bd = EX.board(ctx, user)
        rows = [x for x in bd["items"] if (x["date"] or "")[:7] == month]
        on = [x for x in rows if x["on"]]
        done = bool(bd["months"].get(month))
        if not rows:
            return out(f"{mo}월 경비는 " + ("확정했습니다. 담아 둔 건은 없습니다." if done else "아직 확정 전이고, 모아 둔 경비가 없습니다."))
        s = (f"{mo}월 경비는 {'확정했습니다' if done else '아직 확정 전입니다'}. 모아 둔 {len(rows)}건 중 체크 {len(on)}건"
             + (f"(합계 {sum(x['amt'] for x in on):,}원)" if on else "") + "입니다.")
        if not done and on:
            s += f" 올리려면 '{mo}월 경비 결재 올려 줘'라고 말해 주세요."
        elif not done:
            s += " /경비 목록에서 올릴 건을 체크해 주세요."
        return out(s)
    if kind == "approval_view":
        from app.services import approval_service as AP
        docs = AP.inbox(ctx, user)["todo"]
        if not docs:
            return out("지금 내 차례인 결재 문서가 없습니다.")
        lines = [f"내 차례 결재 {len(docs)}건입니다."] + [f"- {d.get('no') or ''} {d.get('title') or ''} · {d.get('kind_name') or ''} · 기안 {d.get('drafter_name') or ''}".replace("  ", " ")
                                                     for d in docs[:10]]
        return out("\n".join(lines + ["승인·반려는 '결재 승인해 줘'·'결재 반려해 줘'처럼 말해 주세요."]))
    return out("")


def tool_result(r: dict) -> dict:
    if r.get("thread"):
        return {"ok": True, "none": True, "note": r["none"] + " lookup_pjt_thread 로 그 스레드를 읽어 보여 주고, 올릴 글 내용을 한 문장으로 물을 것. 할 일 탭으로 안내하지 말 것."}
    if r.get("pjt"):
        return {"ok": True, "none": True, "note": "PJT 조회 질문이다. 확인 카드나 화면 안내 대신 lookup_pjt(q=프로젝트 이름·코드·문서번호)로 조회해 결과(발주·투입 인력·예산 항목·결재 문서)로만 답할 것."}
    if r.get("lookup"):
        return {"ok": True, "none": True, "note": "조회 질문이라 확인 카드를 만들지 않았다. lookup_my_info 등 조회 도구로 찾아 결과만 답할 것('완료할까요?' 같은 실행 제안을 붙이지 말 것)."}
    if r.get("view"):
        return {"ok": True, "result": r["none"], "note": "저장된 기록 조회 결과. 이 내용을 그대로 짧게 전할 것(새 초안을 만들지 말 것)."}
    if r.get("action"):
        a = r["action"]
        n = len(a.get("items") or [])
        w = RUN_WORD.get(a["kind"], "[실행]")
        form = " 카드에 새 값을 적는 양식이 있어 사용자가 직접 고칠 수 있다." if a.get("form") else ""
        if a.get("blank"):
            form = " 새 값을 받지 못해 카드 양식이 현재 값으로 채워져 있다. 무엇으로 바꿀지 한 문장으로 묻고, 카드 양식에 바로 적어도 된다고 안내할 것."
        if a.get("say"):
            return {"ok": True, "result": a["say"], "note": f"계약서 요약과 {a['title']} 카드를 보여 줌. 아직 기록 안 됨: 사용자가 [내용 확인]을 누르거나 '네'라고 답해야 기록된다. "
                                                         "요약을 그대로 짧게 전하고 한 문장으로 안내할 것(법적 전자서명이 아니다). 조항을 지어내거나 급여를 계산하지 말 것."}
        return {"ok": True, "note": f"{a['title']} 확인 카드를 보여 줌" + (f"(대상 {n}건, 사용자가 고름)" if n > 1 else "") +
                f". 아직 처리 안 됨: 사용자가 카드의 {w} 버튼을 누르거나 '네'라고 답해야 처리된다. 처리했다고 말하지 말고 한 문장으로 안내할 것(버튼 이름은 {w})." + form}
    if r.get("none"):
        return {"ok": True, "none": True, "note": r["none"] + " 카드는 나가지 않았다. 이 문장만 그대로 짧게 전할 것(카드를 띄웠다·띄울까요·[실행]/[확인]을 누르라고 말하지 말 것, 제목을 다시 묻지 말 것)."}
    return {"error": r.get("error") or "처리할 수 없습니다."}


def summary(a: dict) -> str:
    items = a.get("items") or []
    if len(items) == 1:
        return f"{a['title']}: {items[0]['label']}"
    if items:
        return f"{a['title']}: {len(items)}건 중 고르기"
    return a["title"]
