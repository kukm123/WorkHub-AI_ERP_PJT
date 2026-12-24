"""초과근무 신청·승인, 휴가 신청(연차/보상휴가 택1, 선입선출), 잔여 조회.
- 마감된 주의 날짜에는 휴가·초과근무를 새로 신청할 수 없다(409, 계획서 13장 18번 기본안).
- 휴가는 신청하면 승인 대기가 기본이다. 잔여 차감과 근무 산정은 관리자 승인 후에만 한다.
구현 시점: Phase 3
"""
from app.audit import record
from app.auth.roles import guard_uid, scope_uids
from app.domain import comp_ledger as cl
from app.domain.dates import is_date, is_time, is_workday, monday_of, tmin
from app.domain.regime import regime_of
from app.errors import bad_request, conflict, forbidden, not_found
from app.services import leave_accrual_service as acc
from app.services import leave_request as lr
from app.services import notify_service as nt
from app.services.settings_service import load_cfg


def _week_closed(ctx, uid, day) -> bool:
    return ctx.repo.get("weeks", f"{uid}_{monday_of(day)}") is not None


# ---------- 초과근무 ----------
def _overlap(ctx, uid, date, frm, to, status, skip=None):
    """같은 날 시간이 겹치는 다른 신청 하나(맞닿기만 한 것은 겹침이 아님)."""
    a, b = tmin(frm), tmin(to)
    return next((r for r in ctx.repo.find("ot_requests", {"uid": uid, "date": date})
                 if r["id"] != skip and r["status"] in status and tmin(r["from"]) < b and a < tmin(r["to"])), None)


def _ot_warn(ctx, user, date, frm, to) -> str:
    """막지 않고 관리자가 판단하도록 남기는 주의: 근무일의 정규 근무시간과 겹침. 없으면 빈 문자열."""
    cfg = load_cfg(ctx.repo)
    rg = regime_of(cfg, user.get("hr") or {})
    if not rg.get("start") or not rg.get("end") or not is_workday(date, cfg["holidays"]):
        return ""
    if tmin(frm) < tmin(rg["end"]) and tmin(rg["start"]) < tmin(to):
        return f"정규 근무시간({rg['start']}~{rg['end']})과 겹칩니다. 관리자가 확인합니다."
    return ""


def _ot_line(ctx, r) -> str:
    return f"{lr.md(r['date'], ctx.clock.today())} {r['from']}~{r['to']}"


def check_ot(ctx, user, date, frm, to) -> dict:
    """저장하지 않고 검사만. 겹치는 대기·승인 신청이 있으면 409."""
    if not is_date(date) or not is_time(frm) or not is_time(to) or tmin(to) <= tmin(frm):
        raise bad_request("날짜와 시간을 확인하세요.")
    if _week_closed(ctx, user["id"], date):
        raise conflict("이미 마감된 주입니다.", "week_closed")
    dup = _overlap(ctx, user["id"], date, frm, to, ("대기", "승인"))
    if dup:
        raise conflict(f"{_ot_line(ctx, dup)} 연장 신청이 이미 있습니다({dup['status']}). 겹치는 시간은 다시 신청할 수 없습니다.", "ot_overlap")
    return {"date": date, "from": frm, "to": to, "warn": _ot_warn(ctx, user, date, frm, to)}


def create_ot(ctx, user, date, frm, to, reason):
    reason = (reason or "").strip()[:200]
    if len(reason) < 2:
        raise bad_request("사유를 입력하세요.")
    with ctx.repo.atomic():
        v = check_ot(ctx, user, date, frm, to)
        return ctx.repo.add("ot_requests", {"uid": user["id"], **v, "reason": reason,
                                            "status": "대기", "created_at": ctx.clock.now().isoformat()}, prefix="ot_")


def _ot_can_cancel(ctx, r) -> bool:
    """휴가와 같은 기준: 대기 건은 언제든, 승인 건은 오늘 이후 날짜만. 마감된 주는 안 됨."""
    ok = r["status"] == "대기" or (r["status"] == "승인" and r["date"] >= ctx.clock.today())
    return ok and not _week_closed(ctx, r["uid"], r["date"])


def cancel_ot(ctx, user, rid):
    """본인의 연장근무 신청 취소. 승인된 건을 취소하면 관리자에게 알린다."""
    with ctx.repo.atomic():
        r = ctx.repo.get("ot_requests", rid)
        if not r:
            raise not_found()
        if r["uid"] != user["id"]:
            raise forbidden("본인 신청만 취소할 수 있습니다.")
        if not _ot_can_cancel(ctx, r):
            raise conflict("취소할 수 없는 신청입니다. 지난 날짜의 승인 건과 마감된 주는 바꿀 수 없습니다.", "not_cancellable")
        was = r["status"]
        r = ctx.repo.update("ot_requests", rid, {"status": "취소", "cancelled_by": user["name"],
                                                 "cancelled_at": ctx.clock.now().isoformat(timespec="seconds")})
    record(ctx, user, "초과근무 취소", ctx.repo.get("users", r["uid"]), f"{r['date']} {r['from']}~{r['to']}")
    if was == "승인":
        nt.send(ctx, nt.approvers_of(ctx, user["id"]), "연장근무 취소", f"{user['name']} · {_ot_line(ctx, r)}", tag="ot")
    return r


def my_ot(ctx, uid):
    return [{**r, "can_cancel": _ot_can_cancel(ctx, r)}
            for r in sorted(ctx.repo.find("ot_requests", {"uid": uid}), key=lambda r: r["date"], reverse=True)]


def decide_ot(ctx, admin, rid, ok: bool):
    r = ctx.repo.get("ot_requests", rid)
    if not r:
        raise not_found()
    guard_uid(ctx, admin, r["uid"])
    if r["status"] != "대기":
        raise conflict("이미 처리된 신청입니다.")
    if ok and _week_closed(ctx, r["uid"], r["date"]):           # v4.97 마감된 주에 남은 대기 건은 반려만 된다(승인은 마감 숫자를 바꾸므로 막음)
        raise conflict("이미 마감된 주입니다. 반려만 할 수 있습니다.", "week_closed")
    dup = _overlap(ctx, r["uid"], r["date"], r["from"], r["to"], ("승인",), skip=rid) if ok else None
    if dup:                                                      # 예전에 겹쳐 들어온 대기 건
        raise conflict(f"이미 승인된 연장({_ot_line(ctx, dup)})과 시간이 겹칩니다. 반려만 할 수 있습니다.", "ot_overlap")
    r = ctx.repo.update("ot_requests", rid, {"status": "승인" if ok else "반려", "decided_by": admin["name"]})
    record(ctx, admin, "초과근무 " + r["status"], ctx.repo.get("users", r["uid"]), f"{r['date']} {r['from']}~{r['to']}")
    nt.send(ctx, [r["uid"]], f"연장근무 {r['status']}", f"{_ot_line(ctx, r)} · {admin['name']}", tag="ot")
    return r


# ---------- 휴가 ----------
def comp_events(ctx, uid):
    return ctx.repo.find("comp_ledger", {"uid": uid})


def _blocking(leaves):
    """반려·취소가 아닌 신청(대기·승인, 상태 없는 예전 등록)은 그 시간을 차지한다."""
    return [l for l in leaves if l.get("status") not in ("반려", "취소")]


def add_leave(ctx, user, date, ltype, hours, half=None):
    """예전 형식(하루·종일 8 또는 반차 4) 호환. 실제 시간은 근로제도의 1일 근로시간으로 정한다(v4.98 leave_request)."""
    if hours not in (4, 8, 4.0, 8.0):
        raise bad_request("시간은 종일(8) 또는 반차(4)입니다.")
    if float(hours) < 8 and half not in ("am", "pm"):
        raise bad_request("반차는 오전 또는 오후를 선택하세요.")
    part = "day" if float(hours) >= 8 else half
    return lr.request(ctx, user, ltype=ltype, start=date, start_part=part)["first"]


def decide_leave(ctx, admin, lid, ok: bool):
    return lr.decide(ctx, admin, lid, ok)


def leave_view(ctx, actor, start: str, end: str):
    """기간의 휴가 신청(대기·승인·반려·취소)과 기간과 무관한 대기 건수.
    v4.98 여러 날 신청은 같은 묶음·같은 상태끼리 한 줄로 합친다(id = 첫날, 승인·반려는 묶음 전체에 적용)."""
    if not (is_date(start) and is_date(end)) or start > end:
        raise bad_request("기간이 올바르지 않습니다.")
    users = {u["id"]: u for u in ctx.repo.find("users")}
    sc = scope_uids(ctx, actor)
    mine = [r for r in ctx.repo.find("leaves") if sc is None or r["uid"] in sc]
    groups = {}
    for r in sorted((r for r in mine if start <= r["date"] <= end), key=lambda r: r["date"]):
        groups.setdefault((r.get("group") or r["id"], r.get("status", "승인")), []).append(r)
    rows = []
    for (_, st), ms in groups.items():
        r = ms[0]
        rows.append({**r, "status": st, "name": users.get(r["uid"], {}).get("name", "-"), "label": lr.label_of(r),
                     "summary": lr.summary(ms, ctx.clock.today()), "past": ms[0]["date"] < str(r.get("created_at") or "")[:10], "days": len(ms), "end": ms[-1]["date"], "amount": round(sum(lr.amount_of(m) for m in ms), 2)})
    rows.sort(key=lambda r: (r["status"] != "대기", r["date"]))
    return {"from": start, "to": end, "pending_total": len({r.get("group") or r["id"] for r in mine if r.get("status") == "대기"}), "rows": rows}


def my_leaves(ctx, uid):
    """내 휴가 신청(날짜별). label·summary(묶음 전체)와 지금 취소할 수 있는지(can_cancel)를 붙인다."""
    today = ctx.clock.today()
    ls = sorted(ctx.repo.find("leaves", {"uid": uid}), key=lambda l: (l["date"], l.get("half") or ""))
    by = {}
    for l in ls:
        by.setdefault(l.get("group") or l["id"], []).append(l)
    out = []
    for l in ls:
        g = by[l.get("group") or l["id"]]
        st = l.get("status", "승인")
        can = st in ("대기", "승인") and not _week_closed(ctx, uid, l["date"]) and (st == "대기" or l["date"] >= today)
        out.append({**l, "status": st, "label": lr.label_of(l), "summary": lr.summary([m for m in g if m.get("status", "승인") == st], today),
                    "group_days": len(g), "can_cancel": can})
    return out


def balance(ctx, user, on):
    months = load_cfg(ctx.repo)["ot"]["expireMonths"]
    ev = comp_events(ctx, user["id"])
    lots = [{**l, "expire": cl.expire_of(l["date"], months), "dead": cl.expire_of(l["date"], months) <= on,
             "left": 0 if cl.expire_of(l["date"], months) <= on else round(l["hours"] - l["used"], 2)} for l in cl.lots(ev)]
    a = acc.view(ctx, user, on)
    return {"on": on, "annual_left": round(a["balance"], 2), "annual_debt": a["debt"], "annual_lots": a["lots"],
            "annual_rules": {k: a["rules"][k] for k in ("basis", "carryYears", "advanceMax")},
            "comp_balance": cl.balance(ev, on, months), "expire_months": months, "lots": lots,
            "day_hours": lr.day_hours(load_cfg(ctx.repo), user)}


def pending_in_week(ctx, uid, mon) -> dict:
    """그 주(월~일)에 승인 대기 중인 휴가·초과근무 건수(v4.97: 마감 전에 처리하도록)."""
    from app.domain.dates import add_days
    end = add_days(mon, 6)
    lv = sum(1 for l in ctx.repo.find("leaves", {"uid": uid}) if l.get("status") == "대기" and mon <= l["date"] <= end)
    ot = sum(1 for r in ctx.repo.find("ot_requests", {"uid": uid}) if r.get("status") == "대기" and mon <= r["date"] <= end)
    return {"leaves": lv, "ot": ot}
