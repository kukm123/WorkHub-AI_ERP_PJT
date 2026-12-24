"""내 경비. 컬렉션 expenses. 문서 번호는 YYMMDD_이메일아이디_####.
항목(kind=item)과 달 확정(kind=month)을 한 컬렉션에 둔다. 본인만 읽고 쓴다.
"""
from app.errors import bad_request, not_found

COLL = "expenses"
MAX_AMT = 100_000_000
MAX_IMPORT = 500


def _cut(v, n):
    return str(v or "").strip()[:n]


def _date(v):
    s = _cut(v, 10)
    if len(s) != 10 or s[4] != "-" or s[7] != "-":
        raise bad_request("날짜는 YYYY-MM-DD 입니다.")
    y, m, d = s.split("-")
    if not (y.isdigit() and m.isdigit() and d.isdigit()):
        raise bad_request("날짜는 YYYY-MM-DD 입니다.")
    if not (1 <= int(m) <= 12 and 1 <= int(d) <= 31):
        raise bad_request("날짜는 YYYY-MM-DD 입니다.")
    return s


def _month(v):
    s = _cut(v, 7)
    if len(s) != 7 or s[4] != "-" or not (s[:4].isdigit() and s[5:].isdigit()):
        raise bad_request("달은 YYYY-MM 입니다.")
    if not 1 <= int(s[5:]) <= 12:
        raise bad_request("달은 YYYY-MM 입니다.")
    return s


def _amt(v):
    try:
        n = int(v)
    except (TypeError, ValueError):
        raise bad_request("금액은 1원 이상의 숫자입니다.")
    if n < 1 or n > MAX_AMT:
        raise bad_request("금액은 1원 이상입니다.")
    return n


def _label(v):
    s = _cut(v, 80)
    if not s:
        raise bad_request("내용을 입력하세요.")
    return s


def _rows(ctx, uid):
    return ctx.repo.find(COLL, where={"uid": uid})


def _pub(x):
    return {"id": x["id"], "date": x.get("date") or "", "label": x.get("label") or "",
            "amt": int(x.get("amt") or 0), "on": bool(x.get("on")), "receipt": x.get("receipt") or ""}


def board(ctx, user) -> dict:
    rows = _rows(ctx, user["id"])
    items = [_pub(x) for x in rows if x.get("kind") != "month"]
    items.sort(key=lambda x: (x["date"], x["id"]))
    months = {x["month"]: True for x in rows if x.get("kind") == "month" and x.get("month")}
    return {"items": items, "months": months}


def _same(x, date, label, amt):
    return x.get("kind") != "month" and x.get("date") == date and x.get("label") == label and int(x.get("amt") or 0) == amt


def add(ctx, user, body: dict) -> dict:
    date, label, amt = _date(body.get("date")), _label(body.get("label")), _amt(body.get("amt"))
    receipt = _cut(body.get("receipt"), 40)
    if body.get("again") is not True:          # 같은 날 같은 금액이 정말 두 건이면 again=true 로 한 건 더 담는다
        for x in _rows(ctx, user["id"]):
            if _same(x, date, label, amt):
                return {**_pub(x), "dup": True}
    doc = ctx.repo.add(COLL, {"uid": user["id"], "kind": "item", "date": date, "label": label,
                              "amt": amt, "on": bool(body.get("on")), "receipt": receipt})
    return _pub(doc)


def set_on(ctx, user, eid: str, on: bool) -> dict:
    x = ctx.repo.get(COLL, eid)
    if not x or x.get("uid") != user["id"] or x.get("kind") == "month":
        raise not_found("경비 항목을 찾을 수 없습니다.")
    return _pub(ctx.repo.update(COLL, eid, {"on": bool(on)}))


def remove(ctx, user, eid: str) -> dict:
    x = ctx.repo.get(COLL, eid)
    if not x or x.get("uid") != user["id"] or x.get("kind") == "month":
        raise not_found("경비 항목을 찾을 수 없습니다.")
    ctx.repo.delete(COLL, eid)
    return {"id": eid, "removed": True}


def close_month(ctx, user, month: str, need_checked: bool = False) -> dict:
    month = _month(month)
    if need_checked and not any(x.get("kind") != "month" and x.get("on") and str(x.get("date") or "")[:7] == month
                                for x in _rows(ctx, user["id"])):
        raise bad_request("체크한 건이 없습니다. 확정할 건을 먼저 체크해 주세요.")
    for x in _rows(ctx, user["id"]):
        if x.get("kind") == "month" and x.get("month") == month:
            return {"month": month, "closed": True}
    ctx.repo.add(COLL, {"uid": user["id"], "kind": "month", "month": month})
    return {"month": month, "closed": True}


def import_bag(ctx, user, body: dict) -> dict:
    """이 브라우저에만 있던 경비를 한 번 올린다. 같은 날짜·내용·금액은 다시 만들지 않는다."""
    items = body.get("items") if isinstance(body.get("items"), list) else []
    months = body.get("months") if isinstance(body.get("months"), list) else []
    if len(items) > MAX_IMPORT:
        raise bad_request(f"한 번에 {MAX_IMPORT}건까지 옮길 수 있습니다.")
    for it in items:
        if not isinstance(it, dict):
            continue
        try:
            add(ctx, user, it)
        except Exception:
            continue
    for m in months:
        try:
            close_month(ctx, user, m)
        except Exception:
            continue
    return board(ctx, user)


def lookup_items(ctx, user, a: str, b: str) -> list:
    rows = [_pub(x) for x in _rows(ctx, user["id"]) if x.get("kind") != "month" and a <= str(x.get("date") or "")[:10] <= b]
    rows.sort(key=lambda x: (x["date"], x["id"]))
    return [{"date": x["date"], "label": x["label"], "amount": x["amt"]} for x in rows[:120]]
