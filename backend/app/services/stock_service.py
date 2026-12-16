"""회사 재고. 품목은 바코드로 하나이고, 현재 수량은 입고·불출을 더한 값이다.
이름은 등록할 때 같은 이름·비슷한 이름을 걸러 확인받는다. 단가·창고는 다루지 않는다.
"""
import re

from app.errors import AppError, bad_request, conflict, not_found, unprocessable

_CODE = re.compile(r"[0-9A-Za-z.\-]{1,80}")
_TOKEN = re.compile(r"[0-9A-Za-z가-힣]{2,}")


def norm_code(raw: str) -> str:
    s = (raw or "").replace("\u200b", "").strip()
    if len(s) >= 2 and s[0] == s[-1] == "*":
        s = s[1:-1].strip()
    if not s or len(s) > 200:
        raise bad_request("바코드를 입력하세요.")
    if _CODE.fullmatch(s):
        return s.upper()
    return s


def norm_name(raw: str) -> str:
    return re.sub(r"\s+", "", (raw or "").strip()).casefold()


def _tokens(raw: str) -> set:
    return {t.casefold() for t in _TOKEN.findall(raw or "")}


def is_similar(a: str, b: str) -> bool:
    na, nb = norm_name(a), norm_name(b)
    if not na or not nb or na == nb:
        return False
    if min(len(na), len(nb)) >= 2 and (na in nb or nb in na):
        return True
    return bool(_tokens(a) & _tokens(b))


def _int(v, label: str, lo: int, hi: int) -> int:
    try:
        n = int(v)
    except (TypeError, ValueError):
        raise bad_request(f"{label}은 숫자입니다.")
    if n < lo or n > hi:
        raise bad_request(f"{label}은 {lo}부터 {hi}까지입니다.")
    return n


def _items(ctx):
    return list(ctx.repo.find("stock_items"))


def _moves(ctx, item_id=None):
    where = {"item": item_id} if item_id else None
    return list(ctx.repo.find("stock_moves", where))


def _qty(ctx, item_id: str) -> int:
    n = 0
    for m in _moves(ctx, item_id):
        n += m["qty"] if m.get("kind") == "in" else -int(m.get("qty") or 0)
    return n


def _by_code(ctx, code: str):
    for it in _items(ctx):
        if code in (it.get("barcodes") or []):
            return it
    return None


def _public(ctx, it: dict) -> dict:
    qty = _qty(ctx, it["id"])
    safety = int(it.get("safety") or 0)
    return {"id": it["id"], "name": it["name"], "barcodes": list(it.get("barcodes") or []),
            "unit": it.get("unit") or "개", "safety": safety, "qty": qty, "low": safety > 0 and qty < safety}


def _name_of(ctx, item_id: str) -> str:
    it = ctx.repo.get("stock_items", item_id) or {}
    return it.get("name") or ""


def _unit_of(ctx, item_id: str) -> str:
    it = ctx.repo.get("stock_items", item_id) or {}
    return it.get("unit") or "개"


def list_items(ctx) -> list:
    return sorted((_public(ctx, it) for it in _items(ctx)), key=lambda x: x["name"])


def _move_row(ctx, m: dict) -> dict:
    return {"id": m["id"], "item": m["item"], "name": _name_of(ctx, m["item"]), "kind": m["kind"],
            "qty": m["qty"], "unit": _unit_of(ctx, m["item"]), "at": m.get("at") or "", "by_name": m.get("by_name") or ""}


def board(ctx) -> dict:
    items = list_items(ctx)
    month = ctx.clock.today()[:7]
    moves = sorted(_moves(ctx), key=lambda m: m.get("at") or "", reverse=True)
    month_moves = [m for m in moves if str(m.get("at") or "").startswith(month)]
    return {"demo": False, "count": len(items), "low": sum(1 for i in items if i["low"]),
            "month_in": sum(m["qty"] for m in month_moves if m.get("kind") == "in"),
            "month_out": sum(m["qty"] for m in month_moves if m.get("kind") == "out"),
            "rows": items, "moves": [_move_row(ctx, m) for m in moves[:20]]}


def lookup(ctx, q: str) -> dict:
    raw = (q or "").strip()
    if not raw:
        raise bad_request("찾을 품목이나 바코드를 입력하세요.")
    code = ""
    try:
        code = norm_code(raw)
    except AppError:
        code = ""
    hit = _by_code(ctx, code) if code else None
    items = _items(ctx)
    if hit:
        return {"q": raw, "item": _public(ctx, hit), "match": "barcode", "similar": []}
    exact = [it for it in items if norm_name(it.get("name")) == norm_name(raw)]
    similar = [_public(ctx, it) for it in items if is_similar(raw, it.get("name") or "")][:5]
    if len(exact) == 1:
        pub = _public(ctx, exact[0])
        return {"q": raw, "item": pub, "match": "name", "similar": [s for s in similar if s["id"] != pub["id"]]}
    return {"q": raw, "item": None, "match": "", "similar": similar}


def _clean_name(raw: str) -> str:
    name = re.sub(r"\s+", " ", (raw or "").strip())
    if not name or len(name) > 80:
        raise bad_request("품목 이름을 1자에서 80자까지 입력하세요.")
    return name


def _clean_unit(raw) -> str:
    unit = re.sub(r"\s+", "", (raw or "").strip()) or "개"
    if len(unit) > 8:
        raise bad_request("단위는 8자까지입니다.")
    return unit


def create(ctx, me: dict, body: dict) -> dict:
    code = norm_code(body.get("barcode"))
    name = _clean_name(body.get("name"))
    unit = _clean_unit(body.get("unit"))
    safety = _int(body.get("safety") or 0, "안전재고", 0, 1_000_000)
    mode = body.get("mode") or "new"
    taken = _by_code(ctx, code)
    if taken:
        raise conflict(f"이 바코드는 이미 '{taken['name']}'에 등록되어 있습니다.")
    if mode == "attach":
        it = ctx.repo.get("stock_items", body.get("item_id") or "")
        if not it:
            raise not_found("품목을 찾을 수 없습니다.")
        codes = list(it.get("barcodes") or [])
        codes.append(code)
        saved = ctx.repo.update("stock_items", it["id"], {"barcodes": codes})
        return _public(ctx, saved)
    if mode != "new":
        raise bad_request("등록 방식이 올바르지 않습니다.")
    exact = [it for it in _items(ctx) if norm_name(it.get("name")) == norm_name(name)]
    if exact:
        raise conflict(f"같은 이름의 품목 '{exact[0]['name']}'이 있습니다. 그 품목에 바코드를 추가하세요.")
    sims = [it["name"] for it in _items(ctx) if is_similar(name, it.get("name") or "")]
    if sims and not body.get("confirm"):
        raise conflict("비슷한 품목이 있습니다: " + ", ".join(sims[:5]) + ". 같은 품목이면 바코드를 추가하고, 다른 품목이면 확인 후 등록하세요.", "similar")
    saved = ctx.repo.add("stock_items", {"uid": me["id"], "name": name, "barcodes": [code], "unit": unit, "safety": safety})
    return _public(ctx, saved)


def _resolve(ctx, body: dict):
    item_id = (body.get("item_id") or "").strip()
    if item_id:
        it = ctx.repo.get("stock_items", item_id)
        if not it:
            raise not_found("품목을 찾을 수 없습니다.")
        return it
    raw_code = (body.get("barcode") or "").strip()
    if raw_code:
        it = _by_code(ctx, norm_code(raw_code))
        if not it:
            raise not_found("등록되지 않은 바코드입니다. 먼저 바코드로 품목을 등록하세요.")
        return it
    raw_name = (body.get("name") or "").strip()
    if not raw_name:
        raise bad_request("바코드나 품목 이름을 입력하세요.")
    exact = [it for it in _items(ctx) if norm_name(it.get("name")) == norm_name(raw_name)]
    if len(exact) == 1:
        return exact[0]
    sims = [it["name"] for it in _items(ctx) if is_similar(raw_name, it.get("name") or "")]
    if sims:
        raise conflict("비슷한 품목이 있습니다: " + ", ".join(sims[:5]) + ". 바코드나 이름을 정확히 지정하세요.", "similar")
    raise not_found("등록된 품목이 없습니다. 바코드로 먼저 등록하세요.")


def move(ctx, me: dict, body: dict) -> dict:
    kind = body.get("kind")
    if kind not in ("in", "out"):
        raise bad_request("입고 또는 불출만 할 수 있습니다.")
    qty = _int(body.get("qty"), "수량", 1, 100_000)
    it = _resolve(ctx, body)
    have = _qty(ctx, it["id"])
    if kind == "out" and qty > have:
        unit = it.get("unit") or "개"
        raise unprocessable(f"현재 {have}{unit}입니다. 그만큼 불출할 수 없습니다.")
    ctx.repo.add("stock_moves", {"uid": me["id"], "item": it["id"], "kind": kind, "qty": qty,
                                  "at": ctx.clock.now().isoformat(), "by_name": me.get("name") or ""})
    saved = ctx.repo.get("stock_items", it["id"])
    return _public(ctx, saved)
