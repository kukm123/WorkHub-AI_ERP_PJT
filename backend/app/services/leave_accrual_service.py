"""연차·월차 자동 부여와 원장 조회·사용. 규칙은 domain/annual_leave.py 참고.
- 부여는 지연 생성(조회·휴가 등록 때마다 ensure_accrued)과 배치(jobs: leave_accrual)로 만들며, 같은 키는 한 번만 만든다(멱등).
- leave_ledger 는 추가 전용: grant(부여) / use(사용) / offset(선사용 상계) / skip(월차 미충족 기록).
- 시스템 도입 전 잔여는 인사정보의 '기초 이월 연차(hr.leave)'로 한 번 부여한다(accrualFrom 일자, 기본 2026-01-01).
구현 시점: Phase 3
"""
from app.audit import record
from app.auth.roles import guard_uid, scope_uids
from app.domain import annual_leave as al
from app.domain.dates import add_days, parse_dt, ymd
from app.errors import bad_request, unprocessable
from app.services.settings_service import load_cfg

COLL = "leave_ledger"


def rules(ctx) -> dict:
    return al.merged(ctx.repo.get("rules", "leave"))


def events(ctx, uid) -> list:
    return ctx.repo.find(COLL, {"uid": uid})


def _worked_days(ctx, uid) -> set:
    return {ymd(parse_dt(p["t"])) for p in ctx.repo.find("punches", {"uid": uid}) if p["status"] != "반려"}


def ensure_accrued(ctx, user) -> int:
    """오늘까지 발생한 부여를 모두 만든다. 새로 만든 부여(월차 평가 포함) 건수를 돌려준다."""
    hire = (user.get("hr") or {}).get("hire")
    if not hire or user["status"] != "active":
        return 0
    r, today, uid, made = rules(ctx), ctx.clock.today(), user["id"], 0
    holidays = load_cfg(ctx.repo)["holidays"]
    with ctx.repo.atomic():
        ev = events(ctx, uid)
        keys = {e["key"] for e in ev if e.get("key")}

        def add(doc):
            e = ctx.repo.add(COLL, {"uid": uid, "created_at": ctx.clock.now().isoformat(), **doc}, prefix="ll_")
            ev.append(e)
            return e

        opening = float((user["hr"].get("leave")) or 0)
        if opening > 0 and "open" not in keys:
            add({"kind": "grant", "key": "open", "date": r["accrualFrom"], "days": opening, "label": "기초 이월"})
            made += 1
        worked = leave = None
        for c in al.candidates(hire, today, r):
            if c["key"] in keys:
                continue
            label = c["label"]
            if c["kind"] == "monthly":
                if worked is None:
                    worked = _worked_days(ctx, uid)
                    leave = {l["date"] for l in ctx.repo.find("leaves", {"uid": uid}) if l.get("status", "승인") == "승인"}
                rate, sched, att = al.attendance_rate(holidays, c["period"][0], c["period"][1], worked, leave)
                if rate < r["monthlyThreshold"]:
                    add({"kind": "skip", "key": c["key"], "date": c["date"], "days": 0, "label": label,
                         "note": f"출근율 {rate:.0f}% ({att}/{sched}일, 기준 {r['monthlyThreshold']:g}%) 미달"})
                    continue
                label = f"{label} · 출근율 {rate:.0f}%"
            g = add({"kind": "grant", "key": c["key"], "date": c["date"], "days": c["days"], "label": label})
            made += 1
            d = al.debt(ev)
            if d > 0:       # 먼저 쓴(선사용) 연차는 이번 부여분에서 상계
                add({"kind": "offset", "lot": g["id"], "date": c["date"], "days": min(d, c["days"]), "label": "선사용 상계"})
    return made


def run_all(ctx) -> int:
    return sum(ensure_accrued(ctx, u) for u in ctx.repo.find("users", {"status": "active"}))


def view(ctx, user, on: str) -> dict:
    ensure_accrued(ctx, user)
    r, ev = rules(ctx), events(ctx, user["id"])
    ls = al.lots(ev, on, r["carryYears"])
    return {"balance": al.balance(ev, on, r["carryYears"]), "debt": al.debt(ev), "lots": ls, "rules": r,
            "skips": [e for e in ev if e["kind"] == "skip"]}


def use(ctx, user, date: str, days: float, leave_id: str):
    """연차 사용 기록(선입선출, 모자라면 선사용). 호출 전에 ensure_accrued 를 해 두어야 한다."""
    r, ev = rules(ctx), events(ctx, user["id"])
    try:
        plan, adv = al.plan_use(ev, days, date, r["carryYears"], r["advanceMax"])
    except ValueError as e:
        raise unprocessable(str(e), "insufficient_leave")
    now = ctx.clock.now().isoformat()
    for lot, d in plan:
        ctx.repo.add(COLL, {"uid": user["id"], "kind": "use", "lot": lot, "date": date, "days": d, "leave": leave_id, "created_at": now}, prefix="ll_")
    if adv:
        ctx.repo.add(COLL, {"uid": user["id"], "kind": "use", "lot": None, "date": date, "days": adv, "leave": leave_id,
                            "label": "선사용(다음 부여에서 상계)", "created_at": now}, prefix="ll_")
    return adv


def adjust(ctx, admin, uid, days, reason):
    """관리자 조정: +는 부여, -는 사용(선입선출). 사유 필수, 감사 기록."""
    user = ctx.repo.get("users", uid)
    if not user or user["status"] != "active":
        raise bad_request("활성 직원이 아닙니다.")
    try:
        days = float(days)
    except (TypeError, ValueError):
        raise bad_request("일수를 입력하세요.")
    reason = (reason or "").strip()
    if days == 0 or abs(days) > 60 or len(reason) < 2:
        raise bad_request("일수(0 제외, 60 이하)와 사유를 입력하세요.")
    today = ctx.clock.today()
    with ctx.repo.atomic():
        ensure_accrued(ctx, user)
        if days > 0:
            g = ctx.repo.add(COLL, {"uid": uid, "kind": "grant", "key": None, "date": today, "days": days,
                                    "label": f"관리자 조정(+): {reason}", "created_at": ctx.clock.now().isoformat()}, prefix="ll_")
            d = al.debt(events(ctx, uid))
            if d > 0:
                ctx.repo.add(COLL, {"uid": uid, "kind": "offset", "lot": g["id"], "date": today, "days": min(d, days),
                                    "label": "선사용 상계", "created_at": ctx.clock.now().isoformat()}, prefix="ll_")
        else:
            use(ctx, user, today, -days, "adjust")
        record(ctx, admin, "연차 조정", user, f"{days:+g}일 · {reason}")
    return {"balance": al.balance(events(ctx, uid), today, rules(ctx)["carryYears"])}


def uses_3y(ev: list, on: str) -> list:
    """최근 3년(기준일 포함)의 연차 사용 내역: [{date, days}] 최신순(같은 날 여러 부여분에서 쓴 것은 합산)."""
    since, by = al.add_years(on, -3), {}
    for e in ev:
        if e["kind"] == "use" and since < e["date"] <= on:
            by[e["date"]] = round(by.get(e["date"], 0) + e["days"], 4)
    return [{"date": d, "days": v} for d, v in sorted(by.items(), reverse=True)]


def status_rows(ctx, on: str, actor=None) -> list:
    r, sc = rules(ctx), (scope_uids(ctx, actor) if actor else None)
    rows = []
    for u in sorted(ctx.repo.find("users", {"status": "active"}), key=lambda x: x["hr"].get("empNo", "")):
        if sc is not None and u["id"] not in sc:
            continue
        ensure_accrued(ctx, u)
        ev = events(ctx, u["id"])
        hire = u["hr"].get("hire")
        nxt = al.upcoming(hire, on, r) if hire else None
        rows.append({"uid": u["id"], "name": u["name"], "hire": hire, "years": al.full_years(hire, on) if hire else 0,
                     "balance": al.balance(ev, on, r["carryYears"]), "debt": al.debt(ev),
                     "lots": [l for l in al.lots(ev, on, r["carryYears"]) if l["valid"] or l["lost"]],
                     "uses": uses_3y(ev, on),
                     "next": {"date": nxt["date"], "label": nxt["label"], "days": nxt["days"], "kind": nxt["kind"]} if nxt else None})
    return rows


# ---------- 규칙 설정 ----------
def update_rules(ctx, actor, f: dict) -> dict:
    cur, upd = rules(ctx), {}
    try:
        if "basis" in f:
            if f["basis"] not in ("hire", "fiscal"):
                raise ValueError
            upd["basis"] = f["basis"]
        if "fiscalStart" in f:
            m, d = (int(x) for x in str(f["fiscalStart"]).split("-"))
            if not (1 <= m <= 12 and 1 <= d <= 31):
                raise ValueError
            upd["fiscalStart"] = f"{m:02d}-{d:02d}"
        if "accrualFrom" in f:
            from app.domain.dates import is_date
            if not is_date(f["accrualFrom"]):
                raise ValueError
            upd["accrualFrom"] = f["accrualFrom"]
        if any(k in f for k in al.FIXED):
            raise ValueError
        for k, lo, hi, cast in (("monthlyThreshold", 0, 100, float), ("advanceMax", 0, 30, float)):
            if k in f:
                v = cast(f[k])
                if not lo <= v <= hi:
                    raise ValueError
                upd[k] = v
    except (ValueError, TypeError, AttributeError):
        raise bad_request("연차 규칙 값이 올바르지 않습니다. (기본 일수·가산·보관 기간은 법정 고정값이라 변경할 수 없습니다.)")
    new = {**cur, **upd}
    ctx.repo.put("rules", "leave", new)
    record(ctx, actor, "연차 규칙 수정", None, ",".join(upd))
    return al.merged(new)
