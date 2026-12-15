"""주간 소정시간, 주 N시간 초과 분할, 휴일·공휴일 전부 초과, 2배 시간대 판정, 환산시간·금액, 지각·조퇴 집계.
- 소정근로시간 = 근로제도의 주간 근무시간 × (휴일·휴가를 뺀 소정근로일 비중 ÷ 5). 모든 근로제도에 같은 방식.
- 지각·조퇴는 일반·시차 근무에만 있다(worktime.day_info).
출처: weekCalc/isHolDay/inBand 1121~1142행
골든(프로토타입 시드): 김서연 11/16 주 → 실근무 47.5h, 초과 7.5h, 환산 12.0h
구현 시점: Phase 2
"""
import math

from app.domain.dates import add_days, dow_of, tmin
from app.domain.regime import pay_mode_of, regime_of, wage_of, weekly_target
from app.domain.worktime import day_info, leave_frac, norm_leaves


def is_hol_day(cfg, day: str) -> bool:
    return dow_of(day) in cfg["ot"]["holDays"] or day in cfg["holidays"]


def in_band(cfg, minute: int) -> bool:
    b = cfg["ot"]["band"]
    x = ((minute % 1440) + 1440) % 1440
    f, t = tmin(b["from"]), tmin(b["to"])
    return (x >= f or x < t) if f > t else (f <= x < t)


def week_calc(cfg, hr, mon: str, punches: list, otreqs: list, leaves) -> dict:
    ot = cfg["ot"]
    rg = regime_of(cfg, hr)
    lm = norm_leaves(leaves)
    days = [add_days(mon, i) for i in range(7)]
    weight = sum(1 - leave_frac(lm.get(d, {})) for d in days if 1 <= dow_of(d) <= 5 and d not in cfg["holidays"])   # v4.98 근로제도 1일 기준 비중
    sched = int(round(weekly_target(cfg, rg) * 60 * weight / 5))
    acc = worked = 0
    ot_segs, rows = [], []
    for d in days:
        di = day_info(cfg, hr, d, punches, otreqs, lm)
        reg = ot_min = 0
        worked += di["net"]
        for a, b in di["segs"]:
            if is_hol_day(cfg, d):
                ot_segs.append({"day": d, "s": a, "e": b})
                ot_min += b - a
                continue
            room = max(0, ot["thr"] * 60 - acc)
            ln = b - a
            k = min(room, ln)
            acc += k
            reg += k
            if ln > k:
                ot_segs.append({"day": d, "s": a + k, "e": b})
                ot_min += ln - k
        for a, b in di.get("xsegs", []):      # 외근일 앞·뒤 GPS 추가분, 승인 연장 신청분 → 주 기준과 무관하게 초과
            ot_segs.append({"day": d, "s": a, "e": b})
            ot_min += b - a
        l = lm.get(d, {})
        half = None if leave_frac(l) >= 1 else ("am" if l.get("am") else "pm" if l.get("pm") else None)
        rows.append({"day": d, "net": di["net"], "reg": reg, "ot": ot_min, "field": di["field"], "open": di["open"],
                     "hol": is_hol_day(cfg, d), "leave": d in lm, "leave_hours": l.get("hours", 0), "leave_half": half, "leave_frac": leave_frac(l),
                     "late": di["late"], "early": di["early"], "t_in": di.get("t_in"), "t_out": di.get("t_out")})
    ots = []
    for o in ot_segs:
        n2 = sum(1 for x in range(o["s"], o["e"]) if in_band(cfg, x))
        ots.append({"day": o["day"], "m15": o["e"] - o["s"] - n2, "m20": n2})
    wage = wage_of(cfg, hr, mon)
    m15, m20 = sum(o["m15"] for o in ots), sum(o["m20"] for o in ots)
    wh = (m15 * ot["mult"] + m20 * ot["band"]["mult"]) / 60
    return {"mon": mon, "rows": rows, "sched": sched, "worked": worked, "ot_min": m15 + m20, "m15": m15, "m20": m20,
            "wh": wh, "ots": ots, "wage": wage, "amount": round_half_up(wh * wage["w"]), "mode": pay_mode_of(cfg, hr),
            "late_days": sum(1 for r in rows if r["late"]), "late_min": sum(r["late"] for r in rows),
            "early_days": sum(1 for r in rows if r["early"]), "early_min": sum(r["early"] for r in rows),
            "regime_type": rg["type"]}


def round_half_up(x: float) -> int:
    return int(math.floor(x + 0.5))
