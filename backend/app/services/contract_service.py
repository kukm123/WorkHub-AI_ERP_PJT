"""
v5.8 표준 근로계약서·프리랜서 계약서.
- 상태: 작성 중(관리자만 보고 고침) → 교부(본인이 봄, 내용은 덮어쓰지 않음) → 본인 확인(워크허브 안 [내용 확인] 기록, 전자서명 아님) → 종료.
- 교부한 계약을 바꾸려면 변경 계약(새 작성 중 계약, prev_id)을 만든다. 이전 계약은 이력으로 남고, 새 계약의 시작일부터 새 조건을 쓴다.
- 저장·교부·종료·본인 확인은 confirm=True 일 때만 한다(아니면 확인 카드용 미리보기만 돌려준다). 모두 감사 로그에 남긴다.
- 작성·교부·종료: 소유자·전사 관리자(인사정보 수정과 같은 권한). 조회: 전사는 전체, 조직 관리자는 담당 조직 직원(조회만), 직원은 본인 것(교부 뒤).
- 본인 확인은 화면의 [내용 확인] 또는 myAI 의 짧은 요약 답 + 확인 카드([내용 확인]·'네') 뒤에만 기록한다.
- 근로계약서는 직원(워크허브 사용자) 한 명에게 쓴다. 인사정보에서 미리 채운 값은 계약서에만 있고 hr 은 바꾸지 않는다.
- 프리랜서 계약서의 상대는 사용자이거나 외부 인력(이름·연락처만, 계정을 만들지 않음).
"""
import re

from app.audit import record
from app.auth.roles import scope_uids
from app.domain import contract_form as CF
from app.domain.dates import add_days, is_date, tmin
from app.domain.regime import org_path, regime_of, site_of
from app.domain.worktime import daily_minutes
from app.errors import bad_request, conflict, forbidden, not_found, unprocessable
from app.services.settings_service import load_cfg

GLOBAL = ("admin", "owner")
COLL = "contracts"
HM = re.compile(r"^([01]\d|2[0-4]):[0-5]\d$")


# ---------- 권한 ----------
def can_edit(user) -> bool:
    return user.get("role") in GLOBAL


def guard_edit(user):
    if not can_edit(user):
        raise forbidden("계약서 작성·교부·종료는 소유자와 전사 관리자만 할 수 있습니다.", "contract_perm")


def can_view(ctx, user, c) -> bool:
    if user.get("role") in GLOBAL:
        return True
    if user.get("role") == "org_admin":
        s = scope_uids(ctx, user) or set()
        return bool(c.get("uid")) and c["uid"] in s and c["status"] != CF.DRAFT
    return c.get("uid") == user["id"] and c["status"] != CF.DRAFT


def get_contract(ctx, user, cid) -> dict:
    c = ctx.repo.get(COLL, cid)
    if not c or not can_view(ctx, user, c):          # 볼 수 없는 계약은 있는지도 알리지 않는다
        raise not_found("계약서를 찾을 수 없습니다.")
    return c


# ---------- 값 정리 ----------
def _s(v, n=100) -> str:
    return str(v or "").strip()[:n] if isinstance(v, (str, int, float)) else ""


def _hm(v) -> str:
    v = _s(v, 5)
    return v if HM.match(v) else ""


def _amount(v):
    if v in (None, ""):
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v < 0 or v > 100_000_000_000:
        raise bad_request("금액은 0원 이상, 1,000억 원 이하 정수로 적으세요.")
    return int(v)


def _date(v, label) -> str:
    v = _s(v, 10)
    if v and not is_date(v):
        raise bad_request(f"{label} 날짜 형식을 확인하세요.")
    return v


def _party(x, keys=("name", "phone", "addr", "ceo")) -> dict:
    x = x if isinstance(x, dict) else {}
    return {k: _s(x.get(k), 120 if k == "addr" else 60) for k in keys}


def _days(v) -> list:
    return sorted({d for d in (v or []) if isinstance(d, int) and not isinstance(d, bool) and 0 <= d <= 6})


def clean_labor(f: dict) -> dict:
    f = f if isinstance(f, dict) else {}
    p, h, pay = f.get("period") or {}, f.get("hours") or {}, f.get("pay") or {}
    open_end = bool(p.get("open_end"))
    start, end = _date(p.get("start"), "근로개시일"), "" if open_end else _date(p.get("end"), "종료일")
    if start and end and end < start:
        raise bad_request("종료일이 근로개시일보다 빠릅니다.")
    basis = pay.get("basis") if pay.get("basis") in CF.LABOR_BASES else ""
    bonus, extra, payday = f.get("bonus") or {}, f.get("extra") or {}, f.get("payday") or {}
    wo = f.get("weekly_off")
    out = {
        "employer": _party(f.get("employer")), "worker": _party(f.get("worker"), ("name", "addr", "phone")),
        "org": _s(f.get("org"), 80), "place": _s(f.get("place"), 120), "job": _s(f.get("job"), 300), "hire": _date(f.get("hire"), "입사일"),
        "period": {"open_end": open_end, "start": start, "end": end},
        "hours": {k: _hm(h.get(k)) for k in ("start", "end", "brk_from", "brk_to")},
        "work_days": _days(f.get("work_days")), "weekly_off": wo if isinstance(wo, int) and not isinstance(wo, bool) and 0 <= wo <= 6 else None,
        "pay": _year_pay(basis, pay),
        "bonus": {"on": bool(bonus.get("on")), "amount": _amount(bonus.get("amount")) or 0},
        "extra": {"on": bool(extra.get("on")), "items": [{"name": _s(x.get("name"), 40), "amount": _amount(x.get("amount")) or 0}
                                                          for x in (extra.get("items") or [])[:10] if isinstance(x, dict) and _s(x.get("name"))]},
        "payday": {"cycle": payday.get("cycle") if payday.get("cycle") in CF.PAY_CYCLE else "month", "day": _s(payday.get("day"), 10)},
        "pay_method": f.get("pay_method") if f.get("pay_method") in CF.PAY_METHOD else "",
        "insurance": {k: bool((f.get("insurance") or {}).get(k)) for k, _ in CF.INSURANCE},
        "written": _date(f.get("written"), "작성일"),
    }
    out["daily_min"] = day_minutes(out["hours"])
    return out


def _year_pay(basis, pay) -> dict:
    """임금 기준·금액 + 년급 분할(나눌 수 12~24, 12 초과분의 지급 월·회분, 지급 방법 메모)."""
    out = {"basis": basis, "amount": _amount(pay.get("amount"))}
    if basis != "year":
        return out
    div = pay.get("divisor") or 12
    if isinstance(div, bool) or not isinstance(div, int) or not 12 <= div <= CF.YEAR_DIV_MAX:
        raise bad_request(f"년급은 12~{CF.YEAR_DIV_MAX} 회로 나눌 수 있습니다.")
    plan = {}
    for x in (pay.get("plan") or [])[:12] if div > 12 else []:
        m, n = (x or {}).get("month"), (x or {}).get("parts")
        if not (isinstance(m, int) and 1 <= m <= 12 and isinstance(n, int) and not isinstance(n, bool) and 1 <= n <= 12):
            raise bad_request("12 초과분 지급 계획은 월(1~12)과 회분(1 이상)으로 적으세요.")
        plan[m] = plan.get(m, 0) + n
    return {**out, "divisor": div, "plan": [{"month": m, "parts": n} for m, n in sorted(plan.items())], "note": _s(pay.get("note"), 200) if div > 12 else ""}


def day_minutes(h) -> int | None:
    """계약서 소정근로시간(시작~종료 − 휴게). 시각이 비면 None(근로제도 1일 근로시간을 쓴다)."""
    if not (h.get("start") and h.get("end")):
        return None
    m = tmin(h["end"]) - tmin(h["start"])
    if h.get("brk_from") and h.get("brk_to"):
        m -= max(0, tmin(h["brk_to"]) - tmin(h["brk_from"]))
    return m if 0 < m <= 24 * 60 else None


def clean_free(f: dict) -> dict:
    f = f if isinstance(f, dict) else {}
    p, pay, pl = f.get("period") or {}, f.get("pay") or {}, f.get("place") or {}
    start, end = _date(p.get("start"), "계약 시작일"), _date(p.get("end"), "계약 종료일")
    if start and end and end < start:
        raise bad_request("계약 종료일이 시작일보다 빠릅니다.")
    terms, dl, wh = f.get("terms") or {}, f.get("deliver") or {}, f.get("withhold") or {}
    return {
        "employer": _party(f.get("employer"), ("name", "ceo", "addr", "phone")), "party": _party(f.get("party"), ("name", "phone", "addr")),
        "scope": _s(f.get("scope"), 500), "period": {"open_end": False, "start": start, "end": end},
        "place": {"mode": pl.get("mode") if pl.get("mode") in ("상주", "비상주", "원격", "기타") else "", "where": _s(pl.get("where"), 120)},
        "pay": {"basis": pay.get("basis") if pay.get("basis") in CF.FREE_BASES else "", "amount": _amount(pay.get("amount"))},
        "terms": {"when": _s(terms.get("when"), 100), "method": _s(terms.get("method"), 100), "after_check": bool(terms.get("after_check"))},
        "deliver": {"items": _s(dl.get("items"), 300), "how": _s(dl.get("how"), 100)},
        "withhold": {"target": bool(wh.get("target")), "memo": _s(wh.get("memo"), 40)},
        "special": _s(f.get("special"), 1000), "clauses": _s(f.get("clauses"), 4000), "written": _date(f.get("written"), "작성일"),
        "daily_min": None,
    }


def issue_errors(c) -> list:
    """교부하려면 채워야 하는 칸."""
    f, e = c["form"], []
    if not f["employer"]["name"]:
        e.append("사업체명")
    if not f["employer"]["ceo"]:
        e.append("대표자")
    if not f["period"]["start"]:
        e.append("근로개시일" if c["kind"] == CF.LABOR else "계약 시작일")
    if not f["pay"]["basis"]:
        e.append("임금 기준" if c["kind"] == CF.LABOR else "보수 기준")
    if f["pay"]["amount"] is None and not (c["kind"] == CF.LABOR and f["pay"]["basis"] == "hour"):
        e.append("금액")
    div = f["pay"].get("divisor") or 12
    if f["pay"]["basis"] == "year" and div > 12 and sum(x["parts"] for x in f["pay"].get("plan") or []) != div - 12:
        e.append(f"년급 12 초과분 지급 월(합계 {div - 12}회분)")
    if c["kind"] == CF.LABOR:
        if not f["worker"]["name"]:
            e.append("근로자 성명")
        if not f["period"]["open_end"] and not f["period"]["end"]:
            e.append("종료일(기간의 정함이 있는 경우)")
    else:
        if not f["party"]["name"]:
            e.append("프리랜서 성명 또는 상호")
        if not f["period"]["end"]:
            e.append("계약 종료일")
    return e


# ---------- 미리 채우기·사업주 정보 ----------
def employer(ctx) -> dict:
    return (ctx.repo.get("contract_cfg", "employer") or {}).get("value") or {"name": "", "phone": "", "addr": "", "ceo": ""}


def prefill(ctx, user, uid: str | None, kind: str) -> dict:
    """인사정보에서 가져올 수 있는 값(성명·소속·근무지·입사일·근로제도 출퇴근·휴게)과 지난번 사업주 정보."""
    guard_edit(user)
    emp = employer(ctx)
    if kind == CF.FREE:
        f = clean_free({"employer": emp, "clauses": CF.FREE_CLAUSES, "written": ctx.clock.today()})
        if uid:
            u = _active(ctx, uid)
            f["party"]["name"] = u["name"]
        return f
    u = _active(ctx, uid)
    cfg, hr = load_cfg(ctx.repo), u.get("hr") or {}
    rg, site = regime_of(cfg, hr), site_of(cfg, hr)
    brk_from = rg.get("brkAt") or ""
    brk_to = ""
    if brk_from and rg.get("brk"):
        m = tmin(brk_from) + int(rg["brk"])
        brk_to = f"{m // 60:02d}:{m % 60:02d}"
    timed = rg.get("type") in ("fixed", "flex")
    return clean_labor({"employer": emp, "worker": {"name": u["name"]}, "org": org_path(cfg, hr.get("org")) or hr.get("dept") or "",
                        "place": (site or {}).get("name") or "", "hire": hr.get("hire") or "",
                        "period": {"open_end": True, "start": hr.get("hire") or ""},
                        "hours": {"start": rg.get("start") if timed else "", "end": rg.get("end") if timed else "", "brk_from": brk_from if timed else "", "brk_to": brk_to if timed else ""},
                        "work_days": [1, 2, 3, 4, 5], "weekly_off": 0, "pay": {"basis": "month"}, "payday": {"cycle": "month"},
                        "insurance": {k: True for k, _ in CF.INSURANCE}, "written": ctx.clock.today()}) | {"regime": rg["name"], "regime_daily_min": daily_minutes(rg, cfg)}


def _active(ctx, uid):
    u = ctx.repo.get("users", uid or "")
    if not u or u.get("status") != "active":
        raise unprocessable("재직 중인 직원을 고르세요.", "not_active")
    return u


# ---------- 보기 ----------
def view(ctx, c, user=None) -> dict:
    nm = (ctx.repo.get("users", c["uid"]) or {}).get("name") if c.get("uid") else None
    f = c["form"]
    doc = CF.labor_doc(f) if c["kind"] == CF.LABOR else CF.free_doc(f)
    bases = CF.LABOR_BASES if c["kind"] == CF.LABOR else CF.FREE_BASES
    chain = []
    p = c
    while p.get("prev_id"):
        p = ctx.repo.get(COLL, p["prev_id"]) or {}
        if not p:
            break
        chain.append({"id": p["id"], "status": p["status"], "start": p["form"]["period"]["start"], "basis": bases.get(p["form"]["pay"]["basis"], ""),
                      "amount": p["form"]["pay"]["amount"], "issued_at": p.get("issued_at")})
    nxt = ctx.repo.get(COLL, c["next_id"]) if c.get("next_id") else None
    return {**{k: c.get(k) for k in ("id", "kind", "uid", "ext", "status", "prev_id", "next_id", "created_by", "t", "updated_at", "issued_at", "issued_by",
                                    "ack_at", "ack_by", "ended_at", "ended_by", "end_date", "end_reason")},
            "kind_name": CF.KIND_NAME[c["kind"]], "who": nm or (c.get("ext") or {}).get("name") or (f.get("party") or {}).get("name") or "",
            "external": not c.get("uid"), "form": f, "doc": doc, "basis_name": bases.get(f["pay"]["basis"], ""),
            "start": f["period"]["start"], "end": c.get("end_date") or f["period"]["end"], "open_end": f["period"]["open_end"],
            "history": chain, "next": {"id": nxt["id"], "status": nxt["status"], "start": nxt["form"]["period"]["start"]} if nxt else None,
            "missing": issue_errors(c) if c["status"] == CF.DRAFT else [], "ack_note": CF.ACK_NOTE, "clause_note": CF.CLAUSE_NOTE if c["kind"] == CF.FREE else "",
            "root": root_id(ctx, c),
            "can_edit": bool(user and can_edit(user)), "can_ack": bool(user and c.get("uid") == user["id"] and c["status"] == CF.ISSUED)}


def brief(ctx, c, names=None) -> dict:
    names = names if names is not None else {u["id"]: u["name"] for u in ctx.repo.find("users")}
    f = c["form"]
    bases = CF.LABOR_BASES if c["kind"] == CF.LABOR else CF.FREE_BASES
    return {"id": c["id"], "root": root_id(ctx, c), "kind": c["kind"], "kind_name": CF.KIND_NAME[c["kind"]], "uid": c.get("uid"), "external": not c.get("uid"),
            "who": names.get(c.get("uid")) or (c.get("ext") or {}).get("name") or (f.get("party") or {}).get("name") or "", "status": c["status"],
            "start": f["period"]["start"], "end": c.get("end_date") or f["period"]["end"], "open_end": f["period"]["open_end"],
            "basis": f["pay"]["basis"], "basis_name": bases.get(f["pay"]["basis"], ""), "amount": f["pay"]["amount"], "divisor": f["pay"].get("divisor"),
            "plan": f["pay"].get("plan") or [], "prev_id": c.get("prev_id"),
            "next_id": c.get("next_id"), "issued_at": c.get("issued_at"), "ack_at": c.get("ack_at")}


def list_contracts(ctx, user, uid: str | None = None) -> list:
    if user.get("role") not in GLOBAL + ("org_admin",):
        raise forbidden()
    names = {u["id"]: u["name"] for u in ctx.repo.find("users")}
    rows = [c for c in ctx.repo.find(COLL, order_by="t", desc=True) if can_view(ctx, user, c) and (not uid or c.get("uid") == uid)]
    return [brief(ctx, c, names) for c in rows]


def mine(ctx, user) -> list:
    names = {user["id"]: user["name"]}
    return [brief(ctx, c, names) for c in ctx.repo.find(COLL, {"uid": user["id"]}, order_by="t", desc=True) if c["status"] != CF.DRAFT]


# ---------- 쓰기(확인 뒤에만) ----------
def _target(ctx, c) -> dict:
    return {"id": c.get("uid"), "name": f"{CF.KIND_NAME[c['kind']]} · {brief(ctx, c)['who']}"}


def _form_of(kind, form):
    return clean_labor(form) if kind == CF.LABOR else clean_free(form)


def create(ctx, user, body: dict, confirm: bool = False) -> dict:
    guard_edit(user)
    kind = body.get("kind")
    if kind not in CF.KIND_NAME:
        raise bad_request("계약 종류는 표준 근로계약서 또는 프리랜서 계약서입니다.")
    uid, ext = body.get("uid") or None, None
    if kind == CF.LABOR:
        _active(ctx, uid)
    elif uid:
        _active(ctx, uid)
    else:                                              # 외부 인력: 이름·연락처만(계정을 만들지 않는다)
        e = body.get("ext") or {}
        ext = {"name": _s(e.get("name"), 60), "phone": _s(e.get("phone"), 40)}
        if not ext["name"]:
            raise unprocessable("외부 인력의 이름을 적으세요.", "ext_name")
    form = _form_of(kind, body.get("form"))
    if kind == CF.FREE and ext and not form["party"]["name"]:
        form["party"]["name"], form["party"]["phone"] = ext["name"], form["party"]["phone"] or ext["phone"]
    c = {"kind": kind, "uid": uid, "ext": ext, "status": CF.DRAFT, "form": form, "prev_id": None, "next_id": None}
    if not confirm:
        return {"saved": False, "preview": view(ctx, {**c, "id": None}, user)}
    c = ctx.repo.add(COLL, {**c, "created_by": user["id"], "t": ctx.clock.now().isoformat()}, prefix="ct_")
    _save_employer(ctx, form)
    record(ctx, user, "계약서 작성", _target(ctx, c), f"{CF.KIND_NAME[kind]} · 작성 중")
    return {"saved": True, "contract": view(ctx, c, user)}


def _save_employer(ctx, form):
    e = form.get("employer") or {}
    if e.get("name"):
        ctx.repo.put("contract_cfg", "employer", {"value": {k: e.get(k, "") for k in ("name", "phone", "addr", "ceo")}})


def _draft(ctx, user, cid) -> dict:
    guard_edit(user)
    c = ctx.repo.get(COLL, cid)
    if not c:
        raise not_found("계약서를 찾을 수 없습니다.")
    return c


def update(ctx, user, cid, body: dict, confirm: bool = False) -> dict:
    c = _draft(ctx, user, cid)
    if c["status"] != CF.DRAFT:
        raise conflict("교부한 계약서는 덮어쓰지 않습니다. 변경 계약을 만드세요.", "contract_issued")
    form = _form_of(c["kind"], body.get("form"))
    nc = {**c, "form": form}
    if not confirm:
        return {"saved": False, "preview": view(ctx, nc, user)}
    c = ctx.repo.update(COLL, cid, {"form": form, "updated_at": ctx.clock.now().isoformat()})
    _save_employer(ctx, form)
    record(ctx, user, "계약서 수정", _target(ctx, c), "작성 중")
    return {"saved": True, "contract": view(ctx, c, user)}


def remove_draft(ctx, user, cid, confirm: bool = False) -> dict:
    c = _draft(ctx, user, cid)
    if c["status"] != CF.DRAFT:
        raise conflict("교부한 계약서는 지울 수 없습니다. 종료하세요.", "contract_issued")
    if not confirm:
        return {"saved": False, "preview": view(ctx, c, user)}
    if c.get("prev_id"):
        prev = ctx.repo.get(COLL, c["prev_id"])
        if prev and prev.get("draft_next") == cid:
            ctx.repo.update(COLL, prev["id"], {"draft_next": None})
    ctx.repo.delete(COLL, cid)
    record(ctx, user, "계약서 삭제(작성 중)", _target(ctx, c), "")
    return {"saved": True}


def issue(ctx, user, cid, confirm: bool = False) -> dict:
    c = _draft(ctx, user, cid)
    if c["status"] != CF.DRAFT:
        raise conflict("이미 교부한 계약서입니다.")
    miss = issue_errors(c)
    if miss:
        raise unprocessable("교부하려면 다음 칸을 채우세요: " + ", ".join(miss), "contract_missing")
    prev = ctx.repo.get(COLL, c["prev_id"]) if c.get("prev_id") else None
    if prev and c["form"]["period"]["start"] <= prev["form"]["period"]["start"]:
        raise unprocessable("변경 계약의 시작일은 이전 계약의 시작일보다 늦어야 합니다.", "amend_start")
    if not confirm:
        return {"saved": False, "preview": view(ctx, c, user)}
    now = ctx.clock.now().isoformat()
    c = ctx.repo.update(COLL, cid, {"status": CF.ISSUED, "issued_at": now, "issued_by": user["id"]})
    if prev:
        ctx.repo.update(COLL, prev["id"], {"next_id": cid, "draft_next": None})
    record(ctx, user, "계약서 교부", _target(ctx, c), f"{CF.KIND_NAME[c['kind']]} · 시작 {c['form']['period']['start']}" + (" · 변경 계약" if prev else ""))
    return {"saved": True, "contract": view(ctx, c, user)}


def ack(ctx, user, cid, confirm: bool = False) -> dict:
    c = get_contract(ctx, user, cid)
    if c.get("uid") != user["id"]:
        raise forbidden("본인 계약서만 확인할 수 있습니다.")
    if c["status"] != CF.ISSUED:
        raise conflict("교부된 계약서만 확인할 수 있습니다.")
    if not confirm:
        return {"saved": False, "preview": view(ctx, c, user)}
    c = ctx.repo.update(COLL, cid, {"status": CF.ACKED, "ack_at": ctx.clock.now().isoformat(), "ack_by": user["id"]})
    record(ctx, user, "계약서 본인 확인", _target(ctx, c), CF.ACK_NOTE)
    return {"saved": True, "contract": view(ctx, c, user)}


def end(ctx, user, cid, day: str | None, reason: str = "", confirm: bool = False) -> dict:
    c = _draft(ctx, user, cid)
    if c["status"] not in (CF.ISSUED, CF.ACKED):
        raise conflict("교부한 계약서만 종료할 수 있습니다(작성 중이면 지우세요).")
    day = day or ctx.clock.today()
    if not is_date(day) or day < c["form"]["period"]["start"]:
        raise bad_request("종료일은 계약 시작일 이후 날짜로 적으세요.")
    if c["form"]["period"]["end"] and day > c["form"]["period"]["end"]:
        day = c["form"]["period"]["end"]
    if not confirm:
        return {"saved": False, "preview": {**view(ctx, c, user), "end": day}}
    c = ctx.repo.update(COLL, cid, {"status": CF.ENDED, "ended_at": ctx.clock.now().isoformat(), "ended_by": user["id"], "end_date": day,
                                    "end_reason": _s(reason, 200)})
    record(ctx, user, "계약서 종료", _target(ctx, c), f"종료일 {day}" + (f" · {c['end_reason']}" if c.get("end_reason") else ""))
    return {"saved": True, "contract": view(ctx, c, user)}


def amend(ctx, user, cid, confirm: bool = False) -> dict:
    """변경 계약: 교부된 계약의 내용을 복사한 새 작성 중 계약. 시작일은 오늘(관리자가 고친다)."""
    c = _draft(ctx, user, cid)
    if c["status"] not in (CF.ISSUED, CF.ACKED):
        raise conflict("교부한 계약서만 변경 계약을 만들 수 있습니다.")
    if c.get("next_id"):
        raise conflict("이미 변경 계약이 교부되었습니다. 가장 최근 계약에서 변경하세요.")
    if c.get("draft_next") and ctx.repo.get(COLL, c["draft_next"]):
        raise conflict("작성 중인 변경 계약이 이미 있습니다.")
    form = {**c["form"], "period": {**c["form"]["period"], "start": max(ctx.clock.today(), add_days(c["form"]["period"]["start"], 1))},
            "written": ctx.clock.today()}
    n = {"kind": c["kind"], "uid": c.get("uid"), "ext": c.get("ext"), "status": CF.DRAFT, "form": form, "prev_id": cid, "next_id": None}
    if not confirm:
        return {"saved": False, "preview": view(ctx, {**n, "id": None}, user)}
    n = ctx.repo.add(COLL, {**n, "created_by": user["id"], "t": ctx.clock.now().isoformat()}, prefix="ct_")
    ctx.repo.update(COLL, cid, {"draft_next": n["id"]})
    record(ctx, user, "변경 계약 작성", _target(ctx, n), f"이전 계약 {cid}")
    return {"saved": True, "contract": view(ctx, n, user)}


# ---------- 급여 계산용: 날짜별 유효 계약 ----------
def effective(ctx, uid: str | None = None, cid: str | None = None) -> list:
    """작성 중이 아닌 계약을 [(시작, 끝(None=정함 없음), 계약)] 로. 같은 날에 여러 계약이 걸리면 시작일이 가장 늦은 것을 쓴다.
    v5.8a 교부된 변경 계약(next_id)은 그 시작일부터 이전 계약을 대체한다: 이전 계약은 변경 계약 시작 전날까지만 쓴다.
    그래서 변경 계약이 종료되거나 종료일이 지나도 이전 계약으로 돌아가지 않는다(저장된 계약은 고치지 않고 계산할 때 판단)."""
    rows = chain(ctx, cid) if cid else ctx.repo.find(COLL, {"uid": uid})
    out = []
    for c in rows:
        if not c or c["status"] == CF.DRAFT:
            continue
        p = c["form"]["period"]
        e = p["end"] or None
        if c.get("end_date"):
            e = min(e, c["end_date"]) if e else c["end_date"]
        n = ctx.repo.get(COLL, c["next_id"]) if c.get("next_id") else None
        if n and n["status"] != CF.DRAFT and n["form"]["period"]["start"]:
            cap = add_days(n["form"]["period"]["start"], -1)
            e = min(e, cap) if e else cap
        if e is not None and e < p["start"]:
            continue
        out.append((p["start"], e, c))
    return sorted(out, key=lambda x: (x[0], x[2].get("issued_at") or ""))


def root_id(ctx, c) -> str | None:
    """변경 계약 사슬의 첫 계약 id(외부 인력의 외근 기록·결근 확인을 묶는 열쇠)."""
    p, seen = c, set()
    while p and p.get("prev_id") and p["prev_id"] not in seen:
        seen.add(p["prev_id"])
        p = ctx.repo.get(COLL, p["prev_id"]) or None
        if p is None:
            break
    return (p or c).get("id")


def chain(ctx, cid) -> list:
    """cid 가 든 변경 계약 사슬 전부(첫 계약부터 next_id 를 따라)."""
    c = ctx.repo.get(COLL, cid or "")
    if not c:
        return []
    out, cur = [], ctx.repo.get(COLL, root_id(ctx, c))
    while cur and len(out) < 50:
        out.append(cur)
        cur = ctx.repo.get(COLL, cur["next_id"]) if cur.get("next_id") else None
    return out


def on_day(eff: list, day: str):
    hit = None
    for s, e, c in eff:
        if s and s <= day and (e is None or day <= e):
            hit = c                                     # 정렬돼 있으므로 마지막 = 시작일이 가장 늦은 계약
    return hit
