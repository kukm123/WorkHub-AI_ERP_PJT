"""대시보드 근태 탭: 직원별 월 근무시간을 실제 출퇴근으로 집계한다.
근무·초과·출근일·지각은 week_calc(휴게 차감·외근 인정)와 같다. 보상휴가 적립·소진·잔여는 원장이다.
"""
import calendar

from app.domain import comp_ledger as cl
from app.domain.dates import add_days, dow_of, is_date, monday_of, ymd
from app.domain.regime import chain, regime_of, weekly_target
from app.domain.weekcalc import week_calc
from app.errors import bad_request
from app.services.attendance_service import leave_map, user_otreqs, user_punches
from app.services.settings_service import load_cfg


def _month_end(month: str) -> str:
    y, m = int(month[:4]), int(month[5:7])
    return f"{y:04d}-{m:02d}-{calendar.monthrange(y, m)[1]:02d}"


def _shift_month(month: str, k: int) -> str:
    y, m = int(month[:4]), int(month[5:7]) + k
    while m < 1:
        m, y = m + 12, y - 1
    while m > 12:
        m, y = m - 12, y + 1
    return f"{y:04d}-{m:02d}"


def _check(month: str, day: str):
    if not (len(month) == 7 and month[4] == "-" and is_date(month + "-01")):
        raise bad_request("월은 YYYY-MM 입니다.")
    if not is_date(day):
        raise bad_request("날짜는 YYYY-MM-DD 입니다.")


def _h(mins: float) -> float:
    return round(mins / 60, 1)


def _division(cfg, org_id) -> str:
    ch = chain(cfg, org_id)
    hq = next((o for o in reversed(ch) if o.get("kind") == "본부"), None)
    return (hq or (ch[-1] if ch else None) or {}).get("name") or "-"


def _hours(cfg, user, punches, ot, leaves, month: str) -> dict:
    start, end = month + "-01", _month_end(month)
    hr = user.get("hr") or {}
    rg = regime_of(cfg, hr)
    holidays = set(cfg.get("holidays") or [])
    days = work = otm = present = field_n = late_n = 0
    week_max = 0
    mon = monday_of(start)
    while mon <= end:
        w = week_calc(cfg, hr, mon, punches, ot, leaves)
        week_max = max(week_max, w["worked"])
        for r in w["rows"]:
            if not (start <= r["day"] <= end):
                continue
            days += 1
            work += r["net"]
            otm += r["ot"]
            if r["net"] > 0:
                present += 1
            if r["field"]:
                field_n += 1
            if r["late"]:
                late_n += 1
        mon = add_days(mon, 7)
    wd = 0
    d = start
    while d <= end:
        if 1 <= dow_of(d) <= 5 and d not in holidays:
            wd += 1
        d = add_days(d, 1)
    return {"work": _h(work), "ot": _h(otm), "days": present, "field": field_n, "late": late_n,
            "week_max": _h(week_max), "sched": round(weekly_target(cfg, rg) * wd / 5, 1), "workdays": wd}


def board(ctx, month: str, day: str) -> dict:
    _check(month, day)
    cfg = load_cfg(ctx.repo)
    months = cfg["ot"].get("expireMonths") or 37
    end = _month_end(month)
    prev = _shift_month(month, -1)
    rows, gps, workdays = [], [], 0
    for u in sorted((x for x in ctx.repo.find("users") if x.get("status") == "active"), key=lambda x: x.get("name") or ""):
        hr = u.get("hr") or {}
        punches = user_punches(ctx, u["id"])
        ot = user_otreqs(ctx, u["id"])
        leaves = leave_map(ctx, u["id"])
        cur = _hours(cfg, u, punches, ot, leaves, month)
        workdays = cur["workdays"]
        before = _hours(cfg, u, punches, ot, leaves, prev)
        ev = ctx.repo.find("comp_ledger", {"uid": u["id"]})
        acc = round(sum(e["hours"] for e in ev if e.get("kind") == "accrue" and str(e.get("date", "")).startswith(month)), 1)
        used = round(sum(e["hours"] for e in ev if e.get("kind") == "use" and str(e.get("date", "")).startswith(month)), 1)
        annual = sum(1 for l in ctx.repo.find("leaves", {"uid": u["id"]})
                     if l.get("type") == "연차" and l.get("status", "승인") == "승인" and str(l.get("date", "")).startswith(month))
        comp_n = sum(1 for e in ev if e.get("kind") == "use" and str(e.get("date", "")).startswith(month))
        rg = regime_of(cfg, hr)
        rank = hr.get("rank") or "미지정"
        rows.append({
            "uid": u["id"], "name": u["name"], "rank": rank, "org": _division(cfg, hr.get("org")),
            "kind": "field" if rg.get("type") == "field" else "in",
            "work": cur["work"], "prev": before["work"], "avg": round(cur["work"] / cur["days"], 1) if cur["days"] else 0,
            "days": cur["days"], "field": cur["field"], "ot": cur["ot"], "sched": cur["sched"], "week_max": cur["week_max"],
            "acc": acc, "used": used, "balance": round(cl.balance(ev, end, months), 1),
            "leave": annual, "comp_leave": comp_n, "late": cur["late"],
        })
        pts = []
        for p in punches:
            if ymd(p["t"]) != day or p.get("status") == "반려":
                continue
            pos = p.get("pos") or {}
            if pos.get("lat") is None or pos.get("lng") is None:
                continue
            pts.append({"lat": pos["lat"], "lng": pos["lng"], "t": p["t"].strftime("%H:%M"), "kind": p["kind"]})
        if pts:
            pts.sort(key=lambda x: x["t"])
            gps.append({"uid": u["id"], "name": u["name"], "rank": rank, "pts": pts})
    site = next((s for s in cfg.get("sites") or [] if s.get("lat") is not None), None)
    ranks = sorted({r["rank"] for r in rows})
    return {"month": month, "day": day, "current": month >= ctx.clock.today()[:7], "workdays": workdays,
            "rows": rows, "ranks": ranks, "gps": gps,
            "center": [site["lat"], site["lng"]] if site else [37.5665, 126.9780]}
