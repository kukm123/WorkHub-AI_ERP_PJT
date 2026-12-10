"""초과근무 신청·승인, 휴가 신청(연차/보상휴가 택1, 선입선출), 잔여 조회.
- 마감된 주의 날짜에는 휴가·초과근무를 새로 신청할 수 없다(409, 계획서 13장 18번 기본안).
- 휴가는 신청하면 승인 대기가 기본이다. 잔여 차감과 근무 산정은 관리자 승인 후에만 한다.
구현 시점: Phase 3
"""
from app.audit import record
from app.auth.roles import guard_uid, scope_uids
from app.domain import annual_leave as al
from app.domain import comp_ledger as cl
from app.domain.dates import is_date, is_time, is_workday, monday_of, tmin
from app.errors import bad_request, conflict, not_found, unprocessable
from app.services import leave_accrual_service as acc
from app.services.settings_service import load_cfg


def _week_closed(ctx, uid, day) -> bool:
    return ctx.repo.get("weeks", f"{uid}_{monday_of(day)}") is not None


# ---------- 초과근무 ----------
def create_ot(ctx, user, date, frm, to, reason):
    if not is_date(date) or not is_time(frm) or not is_time(to) or tmin(to) <= tmin(frm):
        raise bad_request("날짜와 시간을 확인하세요.")
    reason = (reason or "").strip()
    if len(reason) < 2:
        raise bad_request("사유를 입력하세요.")
    if _week_closed(ctx, user["id"], date):
        raise conflict("이미 마감된 주입니다.", "week_closed")
    return ctx.repo.add("ot_requests", {"uid": user["id"], "date": date, "from": frm, "to": to, "reason": reason,
                                        "status": "대기", "created_at": ctx.clock.now().isoformat()}, prefix="ot_")


def my_ot(ctx, uid):
    return sorted(ctx.repo.find("ot_requests", {"uid": uid}), key=lambda r: r["date"], reverse=True)


def decide_ot(ctx, admin, rid, ok: bool):
    r = ctx.repo.get("ot_requests", rid)
    if not r:
        raise not_found()
    guard_uid(ctx, admin, r["uid"])
    if r["status"] != "대기":
        raise conflict("이미 처리된 신청입니다.")
    if _week_closed(ctx, r["uid"], r["date"]):
        raise conflict("이미 마감된 주입니다.", "week_closed")
    r = ctx.repo.update("ot_requests", rid, {"status": "승인" if ok else "반려", "decided_by": admin["name"]})
    record(ctx, admin, "초과근무 " + r["status"], ctx.repo.get("users", r["uid"]), f"{r['date']} {r['from']}~{r['to']}")
    return r


# ---------- 휴가 ----------
def comp_events(ctx, uid):
    return ctx.repo.find("comp_ledger", {"uid": uid})


def _blocking(leaves):
    """반려가 아닌 신청(대기·승인, 상태 없는 예전 등록)은 그 시간을 차지한다."""
    return [l for l in leaves if l.get("status") != "반려"]


def _pending(ctx, uid, ltype, exclude=None):
    return [l for l in ctx.repo.find("leaves", {"uid": uid, "type": ltype})
            if l.get("status") == "대기" and l["id"] != exclude]


def _assert_room(ctx, user, date, ltype, hours, exclude=None):
    """대기 중인 신청까지 잡아 두고 잔여가 되는지 확인한다. 원장에는 쓰지 않는다."""
    uid = user["id"]
    cfg = load_cfg(ctx.repo)
    try:
        if ltype == "보상휴가":
            months = cfg["ot"]["expireMonths"]
            ev = list(comp_events(ctx, uid))
            for p in _pending(ctx, uid, ltype, exclude):
                for lot, h in cl.plan_use(ev, p["hours"], p["date"], months):
                    ev.append({"kind": "use", "lot": lot, "date": p["date"], "hours": h})
            cl.plan_use(ev, hours, date, months)
            return
        acc.ensure_accrued(ctx, user)
        r = acc.rules(ctx)
        ev = list(acc.events(ctx, uid))
        for p in _pending(ctx, uid, "연차", exclude):
            plan, adv = al.plan_use(ev, p["hours"] / 8, p["date"], r["carryYears"], r["advanceMax"])
            for lot, d in plan:
                ev.append({"kind": "use", "lot": lot, "date": p["date"], "days": d})
            if adv:
                ev.append({"kind": "use", "lot": None, "date": p["date"], "days": adv})
        al.plan_use(ev, hours / 8, date, r["carryYears"], r["advanceMax"])
    except ValueError as e:
        raise unprocessable(str(e), "insufficient_comp" if ltype == "보상휴가" else "insufficient_leave")


def _consume(ctx, user, leave):
    """승인된 휴가를 원장에서 차감한다."""
    if leave["type"] == "연차":
        acc.ensure_accrued(ctx, user)
        acc.use(ctx, user, leave["date"], leave["hours"] / 8, leave["id"])
        return
    months = load_cfg(ctx.repo)["ot"]["expireMonths"]
    try:
        plan = cl.plan_use(comp_events(ctx, user["id"]), leave["hours"], leave["date"], months)
    except ValueError as e:
        raise unprocessable(str(e), "insufficient_comp")
    for lot, h in plan:
        ctx.repo.add("comp_ledger", {"uid": user["id"], "kind": "use", "lot": lot, "date": leave["date"], "hours": h}, prefix="cl_")


def add_leave(ctx, user, date, ltype, hours, half=None):
    """휴가 신청. 종일(8h) 또는 오전/오후 반차(4h). 같은 날 오전+오후 반차 두 건은 가능(종일과 합쳐 8h 초과 불가).
    휴일(주말·공휴일)에는 신청할 수 없다. 기본 상태는 승인 대기이며, 잔여는 승인 때 차감한다."""
    if not is_date(date):
        raise bad_request("휴가일을 확인하세요.")
    if ltype not in ("연차", "보상휴가"):
        raise bad_request("사용 구분은 연차 또는 보상휴가입니다.")
    if hours not in (4, 8, 4.0, 8.0):
        raise bad_request("시간은 종일(8) 또는 반차(4)입니다.")
    hours = float(hours)
    if hours >= 8:
        half = None
    elif half not in ("am", "pm"):
        raise bad_request("반차는 오전 또는 오후를 선택하세요.")
    cfg = load_cfg(ctx.repo)
    if not is_workday(date, cfg["holidays"]):
        raise unprocessable("휴일(주말·공휴일)에는 휴가를 등록할 수 없습니다.", "non_workday")
    uid = user["id"]
    with ctx.repo.atomic():
        if _week_closed(ctx, uid, date):
            raise conflict("이미 마감된 주의 날짜에는 휴가를 등록할 수 없습니다.", "week_closed")
        same = _blocking(ctx.repo.find("leaves", {"uid": uid, "date": date}))
        if sum(l["hours"] for l in same) + hours > 8 or (half and any(l.get("half") == half for l in same)):
            raise conflict("이미 휴가가 등록된 날입니다." if hours >= 8 or not half else f"이미 {'오전' if half == 'am' else '오후'}에 휴가가 등록되어 있습니다.")
        _assert_room(ctx, user, date, ltype, hours)
        leave = ctx.repo.add("leaves", {
            "uid": uid, "date": date, "type": ltype, "hours": hours, "half": half,
            "status": "대기", "created_at": ctx.clock.now().isoformat(),
        }, prefix="lv_")
    return leave


def decide_leave(ctx, admin, lid, ok: bool):
    """휴가 승인 또는 반려. 승인할 때만 연차·보상휴가 잔여를 차감한다."""
    leave = ctx.repo.get("leaves", lid)
    if not leave:
        raise not_found()
    guard_uid(ctx, admin, leave["uid"])
    if leave.get("status") != "대기":
        raise conflict("이미 처리된 신청입니다.")
    if _week_closed(ctx, leave["uid"], leave["date"]):
        raise conflict("이미 마감된 주입니다.", "week_closed")
    user = ctx.repo.get("users", leave["uid"])
    with ctx.repo.atomic():
        cur = ctx.repo.get("leaves", lid)
        if not cur or cur.get("status") != "대기":
            raise conflict("이미 처리된 신청입니다.")
        if ok:
            _assert_room(ctx, user, cur["date"], cur["type"], cur["hours"], exclude=lid)
            _consume(ctx, user, cur)
        cur = ctx.repo.update("leaves", lid, {"status": "승인" if ok else "반려", "decided_by": admin["name"]})
    kind = "종일" if cur["hours"] >= 8 else ("오전반차" if cur.get("half") == "am" else "오후반차")
    record(ctx, admin, "휴가 " + cur["status"], user, f"{cur['date']} {cur['type']} {kind}")
    return cur


def leave_view(ctx, actor, start: str, end: str):
    """기간의 휴가 신청(대기·승인·반려)과 기간과 무관한 대기 건수."""
    if not (is_date(start) and is_date(end)) or start > end:
        raise bad_request("기간이 올바르지 않습니다.")
    users = {u["id"]: u for u in ctx.repo.find("users")}
    sc = scope_uids(ctx, actor)
    mine = [r for r in ctx.repo.find("leaves") if sc is None or r["uid"] in sc]
    rows = sorted((r for r in mine if start <= r["date"] <= end), key=lambda r: (r.get("status") != "대기", r["date"]))
    return {"from": start, "to": end, "pending_total": sum(1 for r in mine if r.get("status") == "대기"),
            "rows": [{**r, "status": r.get("status", "승인"), "name": users.get(r["uid"], {}).get("name", "-")} for r in rows]}


def my_leaves(ctx, uid):
    return sorted(ctx.repo.find("leaves", {"uid": uid}), key=lambda l: (l["date"], l.get("half") or ""))


def balance(ctx, user, on):
    months = load_cfg(ctx.repo)["ot"]["expireMonths"]
    ev = comp_events(ctx, user["id"])
    lots = [{**l, "expire": cl.expire_of(l["date"], months), "dead": cl.expire_of(l["date"], months) <= on,
             "left": 0 if cl.expire_of(l["date"], months) <= on else round(l["hours"] - l["used"], 2)} for l in cl.lots(ev)]
    a = acc.view(ctx, user, on)
    return {"on": on, "annual_left": round(a["balance"], 2), "annual_debt": a["debt"], "annual_lots": a["lots"],
            "annual_rules": {k: a["rules"][k] for k in ("basis", "carryYears", "advanceMax")},
            "comp_balance": cl.balance(ev, on, months), "expire_months": months, "lots": lots}
