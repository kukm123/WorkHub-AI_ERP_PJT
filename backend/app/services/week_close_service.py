"""주간 마감(멱등): 보상휴가 적립 이벤트 또는 연장수당 항목 생성, 월 수당 집계, 휴가 잔여 현황.
- 주가 끝난 뒤(일요일 다음 날부터)에만 마감할 수 있다. 서버에서 검증한다.
- 같은 (직원, 주)를 다시 마감해도 결과는 변하지 않는다(문서 id = uid_주시작일).
구현 시점: Phase 3
"""
from app.audit import record
from app.auth.roles import guard_uid, scope_uids
from app.domain import comp_ledger as cl
from app.domain.dates import add_days, dow_of
from app.domain.settlement import settle_week
from app.errors import bad_request, conflict, not_found
from app.services import leave_accrual_service as acc
from app.services import leave_ot_service as lv
from app.services.attendance_service import calc_week
from app.services.settings_service import load_cfg


def _check_mon(ctx, mon, must_be_over=True):
    from app.domain.dates import is_date
    if not is_date(mon) or dow_of(mon) != 1:
        raise bad_request("주 시작일은 월요일이어야 합니다.")
    if must_be_over and add_days(mon, 6) >= ctx.clock.today():
        raise conflict("진행 중인 주는 마감할 수 없습니다. 주가 끝난 뒤에 마감하세요.", "week_not_over")


def overview(ctx, mon, actor=None):
    _check_mon(ctx, mon, must_be_over=False)
    cfg = load_cfg(ctx.repo)
    over = add_days(mon, 6) < ctx.clock.today()
    rows, sc = [], (scope_uids(ctx, actor) if actor else None)
    for u in sorted(ctx.repo.find("users", {"status": "active"}), key=lambda x: x["hr"].get("empNo", "")):
        if sc is not None and u["id"] not in sc:
            continue
        w = calc_week(ctx, cfg, u, mon)
        w.pop("rows"), w.pop("ots")
        rows.append({"uid": u["id"], "name": u["name"], "regime": _regime_name(cfg, u), **w,
                     "closed": ctx.repo.get("weeks", f"{u['id']}_{mon}"), "pending": lv.pending_in_week(ctx, u["id"], mon)})
    return {"mon": mon, "closable": over, "rows": rows}


def _regime_name(cfg, u):
    from app.domain.regime import regime_of
    return regime_of(cfg, u["hr"])["name"]


def close_week(ctx, admin, uid, mon) -> dict:
    _check_mon(ctx, mon)
    user = ctx.repo.get("users", uid)
    if not user or user["status"] != "active":
        raise not_found("활성 직원이 아닙니다.")
    guard_uid(ctx, admin, uid)
    key = f"{uid}_{mon}"
    cfg = load_cfg(ctx.repo)
    with ctx.repo.atomic():
        done = ctx.repo.get("weeks", key)
        if done:
            return {"created": False, "week": done}
        pend = lv.pending_in_week(ctx, uid, mon)                # v4.97 대기 건이 남은 채 마감하면 영영 승인·반영할 수 없다
        if pend["leaves"] or pend["ot"]:
            raise conflict(f"{user['name']}님의 이 주에 승인 대기 중인 휴가 {pend['leaves']}건·초과근무 {pend['ot']}건이 있습니다. "
                           "먼저 승인 또는 반려하세요.", "pending_requests")
        w = calc_week(ctx, cfg, user, mon)
        s = settle_week(cfg, w)
        doc = ctx.repo.put("weeks", key, {"uid": uid, "mon": mon, "mode": s["mode"], "wh": round(s["wh"], 4),
                                          "amount": s["amount"], "ot_min": w["ot_min"], "worked": w["worked"],
                                          "closed_at": ctx.clock.now().isoformat(), "closed_by": admin["name"]})
        for a in s["accruals"]:
            ctx.repo.add("comp_ledger", {"uid": uid, "kind": "accrue", "date": a["date"], "hours": a["hours"], "week": mon}, prefix="cl_")
        for p in s["pays"]:
            ctx.repo.add("payroll_items", {"uid": uid, "week": mon, "day": p["day"], "month": p["month"],
                                           "amount": p["amount"], "min": p["min"]}, prefix="pi_")
        record(ctx, admin, "주간 마감", user, mon)
    return {"created": True, "week": doc}


def close_all(ctx, admin, mon) -> dict:
    _check_mon(ctx, mon)
    n, sc, skipped = 0, scope_uids(ctx, admin), []
    for u in ctx.repo.find("users", {"status": "active"}):
        if sc is not None and u["id"] not in sc:
            continue
        p = lv.pending_in_week(ctx, u["id"], mon)
        if (p["leaves"] or p["ot"]) and not ctx.repo.get("weeks", f"{u['id']}_{mon}"):   # v4.97 대기 건이 있는 사람은 건너뛴다
            skipped.append(u["name"])
            continue
        if close_week(ctx, admin, u["id"], mon)["created"]:
            n += 1
    record(ctx, admin, "주간 일괄 마감", None, f"{mon} · {n}명" + (f" · 대기 건으로 {len(skipped)}명 제외" if skipped else ""))
    return {"mon": mon, "closed": n, "skipped": skipped}


def payroll(ctx, month, actor=None):
    users = {u["id"]: u for u in ctx.repo.find("users")}
    by = {}
    sc = scope_uids(ctx, actor) if actor else None
    for p in ctx.repo.find("payroll_items", {"month": month}):
        if sc is not None and p["uid"] not in sc:
            continue
        e = by.setdefault(p["uid"], {"uid": p["uid"], "name": users.get(p["uid"], {}).get("name", "-"), "amount": 0, "min": False})
        e["amount"] += p["amount"]
        e["min"] = e["min"] or p["min"]
    return {"month": month, "rows": list(by.values())}


def balances(ctx, on, actor=None):
    months = load_cfg(ctx.repo)["ot"]["expireMonths"]
    rows, sc = [], (scope_uids(ctx, actor) if actor else None)
    for u in sorted(ctx.repo.find("users", {"status": "active"}), key=lambda x: x["hr"].get("empNo", "")):
        if sc is not None and u["id"] not in sc:
            continue
        ev = ctx.repo.find("comp_ledger", {"uid": u["id"]})
        acc.ensure_accrued(ctx, u)
        rows.append({"uid": u["id"], "name": u["name"], "comp": cl.balance(ev, on, months),
                     "annual": acc.view(ctx, u, on)["balance"]})
    return {"on": on, "rows": rows}
