"""업무 기록 · 일일 업무보고(v5.3): 본인 기록만. my AI 확인 카드의 [저장](또는 '네') 뒤에만 저장된다.
- kind: log(업무 기록) | daily(일일 업무보고). 하루에 여러 건 가능.
- 초안(draft): 그날 출퇴근·일정·끝낸 투두·업무 기록을 모아 서버가 만든다(AI 호출 없음, 저장 안 함).
구현 시점: v5.3
"""
from app.domain.dates import dow_of
from app.errors import bad_request, not_found

COLL = "worklogs"
KINDS = {"log": "업무 기록", "daily": "일일 업무보고"}
MAX_TEXT = 4000
DOW = "일월화수목금토"


def _date(v, today):
    s = str(v or "").strip()[:10]
    if not s:
        return today
    if len(s) != 10 or s[4] != "-" or s[7] != "-":
        raise bad_request("날짜는 YYYY-MM-DD 입니다.")
    return s


def _pub(x):
    return {k: x[k] for k in ("id", "date", "kind", "text", "t") if k in x}


def add(ctx, user, body: dict) -> dict:
    kind = body.get("kind") or "log"
    if kind not in KINDS:
        raise bad_request("kind 는 log(업무 기록) 또는 daily(일일 업무보고)입니다.")
    text = str(body.get("text") or "").strip()
    if not text:
        raise bad_request("내용을 입력하세요.")
    if len(text) > MAX_TEXT:
        raise bad_request(f"내용은 {MAX_TEXT}자까지입니다.")
    today = ctx.clock.today()
    date = _date(body.get("date"), today)
    if date > today:
        raise bad_request("앞날의 업무는 기록하지 않습니다.")
    row = ctx.repo.add(COLL, {"uid": user["id"], "date": date, "kind": kind, "text": text, "t": ctx.clock.now().isoformat(timespec="seconds")})
    return _pub(row)


def _own(ctx, user, wid):
    x = ctx.repo.get(COLL, wid)
    if not x or x.get("uid") != user["id"]:
        raise not_found("업무 기록을 찾을 수 없습니다.")
    return x


def patch(ctx, user, wid: str, body: dict) -> dict:
    """v5.4 저장된 기록의 내용 수정(확인 카드 [실행] 뒤)."""
    _own(ctx, user, wid)
    text = str(body.get("text") or "").strip()
    if not text:
        raise bad_request("내용을 입력하세요.")
    if len(text) > MAX_TEXT:
        raise bad_request(f"내용은 {MAX_TEXT}자까지입니다.")
    return _pub(ctx.repo.update(COLL, wid, {"text": text}))


def remove(ctx, user, wid: str) -> dict:
    _own(ctx, user, wid)
    ctx.repo.delete(COLL, wid)
    return {"id": wid, "removed": True}


def mine(ctx, user, a: str, b: str) -> list:
    rows = [x for x in ctx.repo.find(COLL, where={"uid": user["id"]}) if a <= x.get("date", "") <= b]
    rows.sort(key=lambda x: (x["date"], x.get("t") or ""))
    return [_pub(x) for x in rows]


def draft(ctx, user, kind: str, date: str, note: str = "") -> str:
    """그날 자료로 만든 초안. 사용자가 카드에서 고쳐 저장한다."""
    from app.services import attendance_service as att
    from app.services import my_items as MI
    lines = []
    if note.strip():
        lines.append(note.strip())
    if kind == "daily" or not note.strip():
        try:
            d = att.day_view(ctx, user, date)
            live = [p for p in d["punches"] if p["status"] not in ("취소", "반려")]
            if live:
                lines.append("근태: " + ", ".join(f"{p['t'][11:16]} {p['kind_name']}" + (f"({p.get('client') or p.get('site')})" if p.get("client") or p.get("site") else "") for p in live))
        except Exception:
            pass
        evs = MI.events(ctx, user, user["id"], date, date)
        if evs:
            lines.append("일정: " + ", ".join(f"{e.get('time') or '종일'} {e.get('title') or ''}".strip() for e in evs[:10]))
        done = [t for t in MI.todos(ctx, user) if t.get("done") and (t.get("doneAt") or t.get("due") or "")[:10] == date]
        if done:
            lines.append("끝낸 투두: " + ", ".join(t.get("title") or "" for t in done[:10]))
        if kind == "daily":
            logs = [x for x in mine(ctx, user, date, date) if x["kind"] == "log"]
            if logs:
                lines.append("업무 기록: " + " / ".join(x["text"].replace("\n", " ")[:120] for x in logs[:10]))
            left = [t for t in MI.todos(ctx, user) if not t.get("done")]
            if left:
                lines.append("남은 투두: " + ", ".join(t.get("title") or "" for t in left[:8]))
    head = f"{date}({DOW[dow_of(date)]}) {KINDS[kind]}"
    return head + "\n" + ("\n".join(lines) if lines else "- (내용을 적어 주세요)")
