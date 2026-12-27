"""my AI 확인 카드(v5.3): 투두 완료 · 일정 삭제 · 휴가/연장 신청 취소 · 경비 확정 · 업무 기록 · 일일 업무보고.
서버는 대상을 찾아 카드(action)만 만든다. 저장·삭제·완료·취소는 사용자가 카드의 [실행](또는 '네') 뒤에
화면이 기존 API(본인 권한)로 한다: POST /todos/{id}/toggle · DELETE /calendar/events/{id} · POST /leaves/{id}/cancel ·
POST /ot-requests/{id}/cancel · 경비 목록 카드의 [확정](POST /expenses/months) · POST /worklogs.
다른 사람 것은 찾지 않는다.
"""
import re

from app.domain import relweek as RW
from app.domain.dates import add_days, dow_of

KINDS = ("todo_done", "event_delete", "leave_cancel", "ot_cancel", "expense_close", "worklog", "daily_report")
TITLE = {"todo_done": "투두 완료", "event_delete": "일정 삭제", "leave_cancel": "휴가 신청 취소", "ot_cancel": "연장 신청 취소",
         "expense_close": "경비 확정(결재)", "worklog": "업무 기록", "daily_report": "일일 업무보고"}
MAX_ITEMS = 8
DOW = "일월화수목금토"

# 문장 → 확인 카드 종류(모델이 도구를 부르지 않았을 때 서버가 찾는다)
RULES = [
    ("todo_done", re.compile(r"(투두|할\s*일|todo).{0,20}(완료|끝냈|끝났|끝내|다\s*했|체크)|(완료|끝)\s*처리.{0,8}(투두|할\s*일)", re.I)),
    ("event_delete", re.compile(r"(일정|미팅|회의|스케줄|약속).{0,16}(지워|지우|삭제|빼\s*줘|없애)")),
    ("leave_cancel", re.compile(r"(연차|휴가|반차|보상휴가).{0,16}(취소)")),
    ("ot_cancel", re.compile(r"(연장|야근|초과\s*근무).{0,16}(취소)")),
    ("expense_close", re.compile(r"경비.{0,16}(결재|상신|올려|확정|청구|제출)")),
    ("daily_report", re.compile(r"(일일\s*)?업무\s*보고|일보")),
    ("worklog", re.compile(r"(업무|한\s*일|작업).{0,10}(기록|일지)|업무\s*일지")),
]


def detect(text: str):
    t = text or ""
    for kind, rx in RULES:
        if rx.search(t):
            return kind
    return None


def _day(d):
    return f"{int(d[5:7])}/{int(d[8:10])}({DOW[dow_of(d)]})"


def _words(q: str) -> list:
    stop = r"투두|할\s*일|일정|하나|좀|완료|처리|해\s*줘|해줘|지워|삭제|취소|해|줘|등록한|잡은|어제|오늘|내일|모레|다음\s*주|이번\s*주|지난\s*주|[월화수목금토일]요일|\d{1,2}/\d{1,2}|\d{4}-\d{2}-\d{2}|[은는이가을를의에도]$"
    return [w for w in re.sub(stop, " ", q or "").split() if len(w) >= 2]


def _match(title: str, words: list) -> bool:
    t = (title or "").replace(" ", "")
    return all(w.replace(" ", "") in t for w in words) if words else True


def _range(inp: dict, said: str, today: str, default):
    a, b = str(inp.get("from") or inp.get("date") or ""), str(inp.get("to") or inp.get("date") or "")
    if len(a) == 10 and len(b) == 10:
        return a, b
    r = RW.text_range(said, today)
    return r or default


def resolve(ctx, user, inp: dict, today: str, said: str = "") -> dict:
    """propose_action → {"action": 카드} | {"none": 안내} | {"error": 안내}"""
    from app.services import leave_ot_service as lv
    from app.services import my_items as MI
    from app.services import worklog_service as WL
    inp = inp or {}
    kind = inp.get("kind") or detect(said)
    if kind not in KINDS:
        return {"error": "할 일을 알아듣지 못했습니다. 예: '회의록 투두 완료', '내일 일정 지워 줘', '다음 주 월요일 연차 취소'."}
    words = _words(inp.get("query") or ("" if inp.get("kind") else said))
    base = {"kind": kind, "title": TITLE[kind]}
    if kind == "todo_done":
        rows = [t for t in MI.todos(ctx, user) if not t.get("done") and _match(t.get("title"), words)]
        if not rows and words:
            rows = [t for t in MI.todos(ctx, user) if not t.get("done")]
            words = []
        if not rows:
            return {"none": "완료할 남은 투두가 없습니다."}
        items = [{"id": t["id"], "label": t.get("title") or "(제목 없음)", "sub": f"기한 {t['due']}" if t.get("due") else ""} for t in rows[-MAX_ITEMS:]]
        return {"action": {**base, "items": items, "pick": 0 if len(items) == 1 else None,
                           "note": "완료로 바꿀 투두를 고르세요." if len(items) > 1 else ""}}
    if kind == "event_delete":
        a, b = _range(inp, said, today, (today, add_days(today, 30)))
        if re.search(r"(어제|그제|그저께)\s*(등록|잡|만든|넣)", said or ""):           # '어제 등록한 일정' = 등록한 날 기준
            day = add_days(today, -1 if "어제" in said else -2)
            rows = [e for e in ctx.repo.find("cal_events", where={"uid": user["id"]}) if str(e.get("t") or "")[:10] == day]
            rows = [MI._pub(e) for e in sorted(rows, key=lambda e: (e["date"], e.get("time") or ""))]
        else:
            rows = MI.events(ctx, user, user["id"], a, b)
        rows = [e for e in rows if _match(e.get("title"), words)]
        seen, items = set(), []
        for e in rows:                                             # 여러 날 일정(series)은 한 줄로
            key = e.get("series") or e["id"]
            if key in seen:
                continue
            seen.add(key)
            items.append({"id": e["id"], "label": f"{_day(e['date'])} {e.get('time') or '종일'} {e.get('title') or ''}".strip(),
                          "sub": "여러 날 일정 전체가 지워집니다" if e.get("series") else ""})
        if not items:
            return {"none": "지울 내 일정이 없습니다(다른 사람 일정은 지우지 않습니다)."}
        items = items[:MAX_ITEMS]
        return {"action": {**base, "items": items, "pick": 0 if len(items) == 1 else None, "note": "지울 일정을 고르세요." if len(items) > 1 else ""}}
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
        items = items[:MAX_ITEMS]
        return {"action": {**base, "items": items, "pick": 0 if len(items) == 1 else None, "note": "취소할 신청을 고르세요." if len(items) > 1 else ""}}
    if kind == "ot_cancel":
        a, b = _range(inp, said, today, (add_days(today, -31), add_days(today, 365)))
        items = [{"id": r["id"], "label": f"{_day(r['date'])} {r['from']}~{r['to']}" + (f" · {r['reason']}" if r.get("reason") else ""), "sub": r.get("status") or "",
                  "blocked": "" if r["can_cancel"] else "취소할 수 없는 신청입니다(지난 승인 건은 관리자에게)."}
                 for r in lv.my_ot(ctx, user["id"]) if a <= r["date"] <= b and r.get("status") in ("대기", "승인")][:MAX_ITEMS]
        if not items:
            return {"none": "그 기간에 취소할 연장 신청이 없습니다."}
        return {"action": {**base, "items": items, "pick": 0 if len(items) == 1 else None, "note": "취소할 신청을 고르세요." if len(items) > 1 else ""}}
    if kind == "expense_close":
        month = str(inp.get("month") or "")[:7]
        if len(month) != 7:
            r = RW.text_range(said, today)
            month = (r[0] if r else today)[:7]
        return {"action": {**base, "month": month,
                           "note": f"{int(month[5:])}월 경비 목록에서 올릴 건을 체크하고 [확정]을 누르면 그달 경비 내역으로 확정됩니다(이것이 경비 결재 상신입니다)."}}
    # 업무 기록 · 일일 업무보고: 초안을 카드에서 고쳐 저장
    date = str(inp.get("date") or "")[:10]
    if len(date) != 10:
        r = RW.text_range(said, today)
        date = r[0] if r and r[0] == r[1] else today
    if date > today:
        return {"error": "앞날의 업무는 기록하지 않습니다. 오늘이나 지난 날짜로 말해 주세요."}
    wk = "daily" if kind == "daily_report" else "log"
    note = str(inp.get("text") or "")[:2000]
    return {"action": {**base, "date": date, "text": WL.draft(ctx, user, wk, date, note), "wk": wk,
                       "note": "내용을 고친 뒤 [저장]을 누르거나 '네'라고 답하면 저장됩니다."}}


def tool_result(r: dict) -> dict:
    if r.get("action"):
        a = r["action"]
        n = len(a.get("items") or [])
        return {"ok": True, "note": f"{a['title']} 확인 카드를 보여 줌" + (f"(대상 {n}건, 사용자가 고름)" if n > 1 else "") +
                ". 아직 처리 안 됨: 사용자가 카드의 [실행]을 누르거나 '네'라고 답해야 처리된다. 처리했다고 말하지 말고 한 문장으로 안내할 것."}
    if r.get("none"):
        return {"ok": True, "none": True, "note": r["none"] + " 그대로 짧게 전할 것."}
    return {"error": r.get("error") or "처리할 수 없습니다."}


def summary(a: dict) -> str:
    items = a.get("items") or []
    if len(items) == 1:
        return f"{a['title']}: {items[0]['label']}"
    if items:
        return f"{a['title']}: {len(items)}건 중 고르기"
    return a["title"]
