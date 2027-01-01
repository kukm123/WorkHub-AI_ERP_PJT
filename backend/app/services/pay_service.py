"""
v5.8 근태 기반 일급·주급·월급·년급(계산은 읽기 전용 + 관리자 확인 기록). 제안 규칙이며 법정 계산 방식이 아니다.
- 근태 값은 기존 주간 계산(week_calc, calc_week 와 같은 입력)의 하루 행과 day_info 의 fix_wait 를 읽기만 한다.
- 날마다 그날 유효한 계약(교부·본인 확인·종료, 시작일이 가장 늦은 것)의 조건을 쓴다. 계약 기간 밖의 날은 뺀다. 계약이 없으면 '계약서 없음'.
- 인정 시간 = 실근무(net) + 승인된 연차·보상휴가(leave_frac × 하루 소정시간). 소정근로일 = 계약 근무 요일 중 휴일이 아닌 날.
  주급·월급·년급의 하루 인정은 그날 소정시간까지(소정근로일이 아닌 날·소정을 넘는 시간은 초과근무로 따로 본다).
  오늘·앞날의 소정근로일은 '예정'으로 소정대로 인정한다(기간 금액 = 계약 금액 − 확정한 결근).
- 결근: 지난 소정근로일에 근무도 휴가도 없으면 '결근 확인 필요'. 관리자(소유자·전사 관리자)가 확인 카드로
  '결근 반영'(인정에서 뺌) 또는 '결근 제외'(소정대로 인정)를 정한다. 정하기 전에는 빼지 않는다(확인 필요로 표시).
  결근은 주급·월급·년급의 인정 비율에만 쓰인다(시급·일급은 일한 만큼이라 금액이 같다).
- 시급: 실근무시간 × 시급(계약에 없으면 인사정보 시급 → 그 해 최저시급, wage_of 와 같음). 일급: 인정 일수 × 일급.
  주급·월급·년급(월 1회분 = 년급 ÷ 나눌 수, 기본 12): 금액 × 그날 인정 ÷ 그 주·달 전체 소정(그 계약의 근무 요일·시간으로 센 값)
  → 하루 금액을 더하면 금액 × 인정÷소정. 계약이 주·달 중간에 시작·끝나거나 바뀌면 계약 기간의 몫만큼만 된다.
  소정이 0 인 기간은 '소정 없음'. 년급을 12보다 많이 나누면 계약서의 지급 월에 '년급 추가분'(회분 × 1회분)을 그달 금액에 더한다(월·년 보기).
- 외부 인력(계정 없음) 프리랜서는 관리자가 남긴 외근 기록(ext_work)을 근태로 쓴다. 계정이 있는 프리랜서는 출퇴근·외근 기록을 쓴다.
  기간에 기록이 없으면 '근태 기록 없음'(0원이라고 하지 않는다). 건 단위 총액은 계약 금액.
- 초과근무는 기본급과 따로: 연장수당 방식은 마감된 주의 payroll_items 금액, 마감 전 주는 '마감 전'. 보상휴가 방식은 적립 시간.
- 금액은 원 단위 반올림(round_half_up). 하루 금액은 반올림 전 값을 더해 기간 금액을 만든다.
"""
from datetime import date

from app.audit import record
from app.auth.roles import scope_uids
from app.domain import contract_form as CF
from app.domain.dates import add_days, dow_of, is_date, monday_of, tmin
from app.domain.regime import pay_mode_of, regime_of, wage_of
from app.domain.weekcalc import is_hol_day, round_half_up, week_calc
from app.domain.worktime import daily_minutes, day_info
from app.errors import bad_request, conflict, forbidden, not_found
from app.services import attendance_service as AS
from app.services import contract_service as CS
from app.services.settings_service import load_cfg

UNITS = ("day", "week", "month", "year")
GLOBAL = ("admin", "owner")
BASIS_NOTE = "제안 규칙(워크허브 계산 기준)이며 법정 계산 방식이 아닙니다. 세금·4대보험은 계산하지 않습니다."
MARKS = "absence_marks"
EXT = "ext_work"
ABS_IN, ABS_OUT = "반영", "제외"


# ---------- 기간 ----------
def month_end(d: str) -> str:
    y, m = int(d[:4]), int(d[5:7])
    nxt = date(y + (m == 12), 1 if m == 12 else m + 1, 1)
    return add_days(nxt.isoformat(), -1)


def period(unit: str, day: str) -> tuple[str, str]:
    if unit == "day":
        return day, day
    if unit == "week":
        m = monday_of(day)
        return m, add_days(m, 6)
    if unit == "month":
        return day[:8] + "01", month_end(day)
    return day[:4] + "-01-01", day[:4] + "-12-31"


def _days(a, b):
    d = a
    while d <= b:
        yield d
        d = add_days(d, 1)


def _pk(uid, root) -> str:
    """결근 확인·외근 기록의 사람 열쇠: 사용자 id, 외부 인력은 'ext:' + 첫 계약 id."""
    return uid or f"ext:{root}"


# ---------- 권한 ----------
def guard_view(ctx, viewer, uid: str | None, cid: str | None):
    if cid:
        c = CS.get_contract(ctx, viewer, cid)            # 볼 수 없는 계약은 404
        if c["status"] == CF.DRAFT:
            raise bad_request("작성 중인 계약서로는 급여를 계산하지 않습니다.")
        return c.get("uid"), c
    if not uid or uid == viewer["id"]:
        return viewer["id"], None
    if viewer["role"] in GLOBAL:
        return uid, None
    if viewer["role"] == "org_admin":
        if uid in (scope_uids(ctx, viewer) or set()):
            return uid, None
        raise forbidden("담당 조직 소속 직원이 아닙니다.", "pay_perm")
    raise forbidden("본인 급여만 볼 수 있습니다.", "pay_perm")


def guard_write(viewer):
    if viewer.get("role") not in GLOBAL:
        raise forbidden("결근 확인·외근 기록은 소유자와 전사 관리자만 할 수 있습니다(조직 관리자는 조회만).", "pay_perm")


# ---------- 근태 ----------
def _att(ctx, user, cfg, a: str, b: str) -> dict:
    """a~b 를 덮는 주들의 week_calc 하루 행 + fix_wait. {일자: 행}"""
    hr = user.get("hr") or {}
    ps, ots, lm = AS.user_punches(ctx, user["id"]), AS.user_otreqs(ctx, user["id"]), AS.leave_map(ctx, user["id"])
    out, m = {}, monday_of(a)
    while m <= b:
        w = week_calc(cfg, hr, m, ps, ots, lm)
        for r in w["rows"]:
            out[r["day"]] = {**r, "fix_wait": bool(day_info(cfg, hr, r["day"], ps, ots, lm).get("fix_wait"))}
        m = add_days(m, 7)
    return out


def ext_rows(ctx, root) -> list:
    return sorted(ctx.repo.find(EXT, {"pk": _pk(None, root)}), key=lambda x: (x["day"], x["t_in"]))


def _ext_att(ctx, cfg, root) -> dict:
    """외부 인력 외근 기록 → {일자: 행}. 실근무 = 끝 − 시작 − 휴게."""
    out = {}
    for x in ext_rows(ctx, root):
        r = out.setdefault(x["day"], {"day": x["day"], "net": 0, "t_in": x["t_in"], "t_out": x["t_out"], "field": True, "ext": [],
                                      "hol": is_hol_day(cfg, x["day"])})
        r["net"] += x["net"]
        r["t_in"], r["t_out"] = min(r["t_in"], x["t_in"]), max(r["t_out"], x["t_out"])
        r["ext"].append({"id": x["id"], "t_in": x["t_in"], "t_out": x["t_out"], "brk": x["brk"], "place": x.get("place") or "", "memo": x.get("memo") or ""})
    return out


def _marks(ctx, pk) -> dict:
    return {m["day"]: m for m in ctx.repo.find(MARKS, {"pk": pk})}


# ---------- 하루 행 ----------
def build(ctx, uid: str | None, cid: str | None, a: str, b: str) -> dict:
    """a~b 의 날짜별 계산 행과 묶음(주·달) 분모. 주·달 분모를 위해 앞뒤로 넓혀 계산한다."""
    eff = CS.effective(ctx, uid=uid) if uid else CS.effective(ctx, cid=cid)
    cfg = load_cfg(ctx.repo)
    user = ctx.repo.get("users", uid) if uid else None
    hr = (user or {}).get("hr") or {}
    root = None if uid or not eff else CS.root_id(ctx, eff[0][2])
    pk = _pk(uid, root)
    lo, hi = min(monday_of(a), a[:8] + "01"), max(add_days(monday_of(b), 6), month_end(b))
    att = _att(ctx, user, cfg, lo, hi) if user else _ext_att(ctx, cfg, root) if root else {}
    marks = _marks(ctx, pk)
    reg_day = daily_minutes(regime_of(cfg, hr), cfg) if user else 480
    today = ctx.clock.today()
    rows = {}
    for d in _days(lo, hi):
        c = CS.on_day(eff, d)
        r = att.get(d) or {}
        if not c:
            rows[d] = {"day": d, "contract": None, **_att_cols(r)}
            continue
        f = c["form"]
        dm = f.get("daily_min") or reg_day
        wd = f.get("work_days") or [1, 2, 3, 4, 5]
        hol = bool(r["hol"]) if "hol" in r else is_hol_day(cfg, d)
        sched = dm if (dow_of(d) in wd and not hol) else 0
        net = int(r.get("net") or 0)
        lf = float(r.get("leave_frac") or 0) if r.get("leave") else 0.0
        leave_min = int(round(lf * dm))
        cand = bool(sched and net == 0 and lf == 0 and d < today and f["pay"]["basis"] != "lump")
        planned = bool(sched and net == 0 and lf == 0 and d >= today)
        mk = (marks.get(d) or {}).get("decision") if cand else None
        excused = (cand and mk != ABS_IN) or planned        # 확인 전·결근 제외·예정 → 소정대로 인정(빼지 않는다)
        recog = min(sched, net + leave_min + (sched if excused else 0))
        rows[d] = {"day": d, "contract": c["id"], "kind": c["kind"], "basis": f["pay"]["basis"], "amount": f["pay"]["amount"],
                   "divisor": f["pay"].get("divisor") or 12, "daily_min": dm, "sched": sched, "net": net, "leave_min": leave_min, "recog": recog,
                   "recog_days": min(1.0, (1.0 if net > 0 else 0.0) + lf), "absent": bool(cand and mk == ABS_IN),
                   "absent_state": None if not cand else ("결근 반영" if mk == ABS_IN else "결근 제외" if mk == ABS_OUT else "결근 확인 필요"),
                   "future": d > today, "planned": planned, **_att_cols(r)}
        if cand and not mk:
            rows[d]["check"] = True
    grp, byid = {}, {c["id"]: c for _, _, c in eff}
    for x in rows.values():
        k = _gkey(x) if x.get("contract") else None
        if k:
            g = grp.setdefault(k, {"sched": _full_sched(cfg, att, byid[k[0]]["form"], reg_day, k), "recog": 0, "in_sched": 0})
            g["recog"] += x["recog"]
            g["in_sched"] += x["sched"]
    for d, x in rows.items():
        if x.get("contract"):
            x["raw"], x["note"] = _amount(cfg, hr, x, grp.get(_gkey(x)), d, bool(user))
    return {"rows": rows, "grp": grp, "eff": eff, "user": user, "cfg": cfg, "hr": hr, "root": root, "pk": pk}


def _full_sched(cfg, att, f, reg_day, k) -> int:
    """그 주(월~일)·달 전체의 소정시간: 그 계약의 근무 요일·하루 소정으로, 계약 기간 밖의 날도 센다(일할 분모)."""
    a, b = (k[2], add_days(k[2], 6)) if k[1] == "w" else (k[2] + "-01", month_end(k[2] + "-01"))
    dm, wd = f.get("daily_min") or reg_day, f.get("work_days") or [1, 2, 3, 4, 5]
    n = 0
    for d in _days(a, b):
        r = att.get(d) or {}
        hol = bool(r["hol"]) if "hol" in r else is_hol_day(cfg, d)
        n += dm if (dow_of(d) in wd and not hol) else 0
    return n


def _att_cols(r) -> dict:
    return {"t_in": r.get("t_in"), "t_out": r.get("t_out"), "ot": int(r.get("ot") or 0), "hol": bool(r.get("hol")), "leave": bool(r.get("leave")),
            "leave_frac": float(r.get("leave_frac") or 0), "open": bool(r.get("open")), "fix_wait": bool(r.get("fix_wait")),
            "field": bool(r.get("field")), "ext": r.get("ext") or [], "check": bool(r.get("open") or r.get("fix_wait"))}


def _gkey(x):
    if x["basis"] == "week":
        return (x["contract"], "w", monday_of(x["day"]))
    if x["basis"] in ("month", "year"):
        return (x["contract"], "m", x["day"][:7])
    return None


def _base(x) -> float:
    """주급·월급의 묶음 금액, 년급은 월 1회분(년급 ÷ 나눌 수)."""
    amt = x["amount"] or 0
    return amt / x["divisor"] if x["basis"] == "year" else amt


def _amount(cfg, hr, x, g, d, has_user):
    """그날 금액(반올림 전). 건 단위는 None."""
    b, amt = x["basis"], x["amount"]
    if b == "lump":
        return None, "건 단위 총액(근태와 무관)"
    if b == "hour":
        if amt is None and has_user:
            w = wage_of(cfg, hr, d)
            return x["net"] / 60 * w["w"], "최저시급" if w["min"] else "인사정보 시급"
        return x["net"] / 60 * (amt or 0), ""
    if b == "day":
        return x["recog_days"] * (amt or 0), ""
    if not g or g["sched"] <= 0:
        return 0.0, "소정 없음"
    return _base(x) * x["recog"] / g["sched"], ""


# ---------- 년급 추가분 ----------
def year_extras(B, a: str, b: str) -> list:
    """a~b 에 통째로 든 달마다: 그달 마지막 계약일의 계약이 년급이고 나눌 수 > 12 이며 그달이 지급 월이면 추가분(회분 × 1회분)."""
    rows, eff, out = B["rows"], B["eff"], []
    m = a[:8] + "01"
    while m <= b:
        me = month_end(m)
        if m >= a and me <= b:
            last = next((rows[d] for d in sorted(_days(m, me), reverse=True) if rows.get(d, {}).get("contract")), None)
            if last and last["basis"] == "year" and last["divisor"] > 12:
                c = next(x for _, _, x in eff if x["id"] == last["contract"])
                p = c["form"]["pay"]
                parts = sum(x["parts"] for x in p.get("plan") or [] if x["month"] == int(m[5:7]))
                if parts:
                    unit = (p["amount"] or 0) / last["divisor"]
                    out.append({"month": m[:7], "parts": parts, "divisor": last["divisor"], "amount": round_half_up(unit * parts),
                                "note": p.get("note") or "", "contract": c["id"]})
        m = add_days(me, 1)
    return out


# ---------- 기간 결과 ----------
def _sum(rows, a, b):
    vals = [rows[d]["raw"] for d in _days(a, b) if rows.get(d, {}).get("contract") and rows[d].get("raw") is not None]
    return round_half_up(sum(vals)) if vals else None


def _lump(eff, a, b):
    """기간에 걸친 건 단위 총액 계약(계약 금액 그대로)."""
    return [{"id": c["id"], "amount": c["form"]["pay"]["amount"], "start": s, "end": e}
            for s, e, c in eff if c["form"]["pay"]["basis"] == "lump" and s <= b and (e is None or e >= a)]


def _att_none(rows_in) -> bool:
    """근태 기록이 하나도 없는 프리랜서 기간(0원이라고 하지 않는다)."""
    if not rows_in or rows_in[-1]["kind"] != CF.FREE:
        return False
    return not any(r["net"] > 0 or r["leave"] or r["open"] for r in rows_in)


def _ot(ctx, B, a, b):
    user, cfg = B["user"], B["cfg"]
    if not user:
        return None
    mode = pay_mode_of(cfg, B["hr"])
    uid, today, rows = user["id"], ctx.clock.today(), B["rows"]
    pending, m = [], monday_of(a)
    while m <= b:
        week_ot = sum(rows.get(add_days(m, i), {}).get("ot", 0) for i in range(7))
        if m <= today and week_ot > 0 and not ctx.repo.get("weeks", f"{uid}_{m}"):
            pending.append({"mon": m, "ot_min": week_ot})
        m = add_days(m, 7)
    if mode == "pay":
        items = [p for p in ctx.repo.find("payroll_items", {"uid": uid}) if a <= p["day"] <= b]
        return {"mode": "pay", "name": "연장수당", "amount": sum(int(p["amount"]) for p in items), "items": len(items), "pending": pending}
    hours = sum(float(x.get("hours") or 0) for x in ctx.repo.find("comp_ledger", {"uid": uid}) if x.get("kind") == "accrue" and a <= str(x.get("date") or "") <= b)
    return {"mode": "comp", "name": "보상휴가 적립", "hours": round(hours, 2), "pending": pending}


def _result(B, a, b) -> dict:
    """한 기간의 합계(기본급 + 년급 추가분)와 근태 수치."""
    rows = B["rows"]
    rin = [rows[d] for d in _days(a, b) if rows.get(d, {}).get("contract")]
    none = _att_none(rin)
    base = None if none else _sum(rows, a, b)
    ex = [] if none else year_extras(B, a, b)
    total = None if base is None and not ex else (base or 0) + sum(x["amount"] for x in ex)
    return {"rows_in": rin, "att_none": none, "base": base, "extras": ex, "total": total,
            "base_raw": None if base is None else sum(r["raw"] for r in rin if r.get("raw") is not None),
            "check": sum(1 for r in rin if r["check"]), "absent": sum(1 for r in rin if r["absent"]),
            "absent_wait": sum(1 for r in rin if r["absent_state"] == "결근 확인 필요")}


def detail(ctx, viewer, unit: str, day: str | None, uid: str | None = None, cid: str | None = None) -> dict:
    if unit not in UNITS:
        raise bad_request("기간은 일·주·월·년 중 하나입니다.")
    day = day or ctx.clock.today()
    if not is_date(day):
        raise bad_request("날짜 형식을 확인하세요.")
    uid, c0 = guard_view(ctx, viewer, uid, cid)
    a, b = period(unit, day)
    B = build(ctx, uid, cid if not uid else None, a, b)
    rows, eff = B["rows"], B["eff"]
    head = {"unit": unit, "day": day, "from": a, "to": b, "uid": uid, "cid": cid, "external": not uid, "note": BASIS_NOTE,
            "who": (B["user"] or {}).get("name") or ((c0 or {}).get("ext") or {}).get("name") or "", "can_write": viewer.get("role") in GLOBAL}
    if not eff:
        return {**head, "no_contract": True, "message": "계약서 없음"}
    R = _result(B, a, b)
    rin = R["rows_in"]
    if not rin and not _lump(eff, a, b):                 # v5.8a 기간에 걸친 유효 계약이 없으면(종료·변경 뒤 포함) 계약서 없음
        return {**head, "no_contract": True, "message": "계약서 없음", "contracts": [CS.brief(ctx, c) for _, _, c in eff]}
    t = ctx.clock.today()
    latest = CS.on_day(eff, min(b, t) if a <= t else b) or eff[-1][2]
    table = []
    if unit == "year":
        for mo in range(1, 13):
            ma = f"{a[:4]}-{mo:02d}-01"
            mr = _result(B, ma, month_end(ma))
            if mr["rows_in"]:
                table.append({"month": ma[:7], "net": sum(r["net"] for r in mr["rows_in"]), "recog": sum(r["recog"] for r in mr["rows_in"]),
                              "sched": sum(r["sched"] for r in mr["rows_in"]), "absent": mr["absent"], "absent_wait": mr["absent_wait"], "check": mr["check"],
                              "base": mr["base"], "extra": sum(x["amount"] for x in mr["extras"]), "amount": mr["total"], "att_none": mr["att_none"]})
    else:
        for r in rin:
            table.append({**{k: r.get(k) for k in ("day", "t_in", "t_out", "net", "leave", "leave_frac", "leave_min", "ot", "recog", "recog_days", "absent",
                                                     "absent_state", "check", "open", "fix_wait", "hol", "sched", "basis", "note", "future", "planned", "field", "ext")},
                          "dow": CF.DOW_NAME[dow_of(r["day"])], "raw": r.get("raw"),
                          "amount": None if (r.get("raw") is None or R["att_none"]) else round_half_up(r["raw"])})
    basis = []
    for (cid_, tp, key), g in sorted(B["grp"].items(), key=lambda x: x[0][2]):
        span = (key, add_days(key, 6)) if tp == "w" else (key + "-01", month_end(key + "-01"))
        if span[1] < a or span[0] > b:
            continue
        c = next(x for _, _, x in eff if x["id"] == cid_)
        p = c["form"]["pay"]
        base = (p["amount"] or 0) / (p.get("divisor") or 12) if p["basis"] == "year" else (p["amount"] or 0)
        ratio = g["recog"] / g["sched"] if g["sched"] else None
        basis.append({"span": f"{span[0]} ~ {span[1]}", "basis": p["basis"], "divisor": p.get("divisor"), "base": round_half_up(base), "sched": g["sched"],
                      "in_sched": g["in_sched"], "recog": g["recog"], "ratio": None if ratio is None else round(ratio, 4),
                      "amount": None if ratio is None else round_half_up(base * ratio), "no_sched": ratio is None})
    return {**head, "no_contract": False, "contract": CS.brief(ctx, latest), "contracts": [CS.brief(ctx, c) for _, _, c in eff],
            "in_contract_days": len(rin), "att_none": R["att_none"], "total": R["total"], "base": R["base"], "base_raw": R["base_raw"],
            "extras": R["extras"], "lump": _lump(eff, a, b), "ot": _ot(ctx, B, a, b), "rows": table, "basis": basis,
            "bases": sorted({r["basis"] for r in rin}), "net": sum(r["net"] for r in rin), "recog": sum(r["recog"] for r in rin),
            "sched": sum(r["sched"] for r in rin), "absent": R["absent"], "absent_wait": R["absent_wait"], "check": R["check"],
            "min_wage": any(r.get("note") == "최저시급" for r in rin), "root": B["root"]}


def summary(ctx, viewer, uid: str | None = None, cid: str | None = None, day: str | None = None) -> dict:
    """간편 보기: 오늘·이번 주·이번 달·올해 금액 + 계약 요약."""
    day = day or ctx.clock.today()
    if not is_date(day):
        raise bad_request("날짜 형식을 확인하세요.")
    uid, c0 = guard_view(ctx, viewer, uid, cid)
    ya, yb = period("year", day)
    B = build(ctx, uid, cid if not uid else None, min(ya, monday_of(day)), max(yb, add_days(monday_of(day), 6)))
    eff = B["eff"]
    if not eff:
        return {"no_contract": True, "message": "계약서 없음", "uid": uid, "day": day}
    latest = CS.on_day(eff, day) or eff[-1][2]
    cards = []
    for unit, label in (("day", "오늘"), ("week", "이번 주"), ("month", "이번 달"), ("year", "올해")):
        a, b = period(unit, day)
        R = _result(B, a, b)
        cards.append({"unit": unit, "label": label, "from": a, "to": b, "amount": R["total"], "check": R["check"], "absent_wait": R["absent_wait"],
                      "att_none": R["att_none"], "in_contract": bool(R["rows_in"]), "extras": R["extras"], "lump": _lump(eff, a, b)})
    return {"no_contract": False, "uid": uid, "day": day, "who": (B["user"] or {}).get("name") or ((c0 or {}).get("ext") or {}).get("name") or "",
            "contract": CS.brief(ctx, latest), "cards": cards, "ot": _ot(ctx, B, *period("month", day)), "note": BASIS_NOTE}


def admin_list(ctx, viewer, unit: str, day: str | None) -> dict:
    """직원별 합계. 조직 관리자는 담당 조직 직원만(조회), 외부 인력 계약은 소유자·전사 관리자만."""
    if viewer["role"] not in GLOBAL + ("org_admin",):
        raise forbidden()
    if unit not in UNITS:
        raise bad_request("기간을 확인하세요.")
    day = day or ctx.clock.today()
    if not is_date(day):
        raise bad_request("날짜 형식을 확인하세요.")
    a, b = period(unit, day)
    scope = scope_uids(ctx, viewer)
    keys = ("contract", "total", "extras", "net", "recog", "absent", "absent_wait", "check", "att_none", "lump", "in_contract_days")
    out = []
    for u in ctx.repo.find("users", order_by="name"):
        if u.get("status") != "active" or (scope is not None and u["id"] not in scope):
            continue
        if not CS.effective(ctx, uid=u["id"]):
            out.append({"uid": u["id"], "who": u["name"], "no_contract": True})
            continue
        d = detail(ctx, viewer, unit, day, uid=u["id"])
        if d["no_contract"]:                                 # v5.8a 기간에 유효 계약 없음(종료·변경 뒤)
            out.append({"uid": u["id"], "who": u["name"], "no_contract": True})
            continue
        out.append({"uid": u["id"], "who": u["name"], "no_contract": False, **{k: d[k] for k in keys}, "ot": d["ot"]})
    if viewer["role"] in GLOBAL:
        roots = {}
        for c in ctx.repo.find(CS.COLL):
            if not c.get("uid") and c["status"] != CF.DRAFT:
                roots.setdefault(CS.root_id(ctx, c), c)
        for root, c in roots.items():
            d = detail(ctx, viewer, unit, day, cid=root)
            if d["no_contract"]:
                out.append({"cid": root, "who": d["who"] or (c.get("ext") or {}).get("name") or "", "external": True, "no_contract": True})
                continue
            out.append({"cid": root, "who": d["who"] or (c.get("ext") or {}).get("name") or "", "external": True, "no_contract": False,
                        **{k: d.get(k) for k in keys}, "ot": None})
    return {"unit": unit, "day": day, "from": a, "to": b, "rows": out, "note": BASIS_NOTE, "can_write": viewer["role"] in GLOBAL}


# ---------- 관리자 확인 기록(확인 카드 뒤에만) ----------
def decide_absence(ctx, viewer, body: dict, confirm: bool = False) -> dict:
    """결근 후보일을 '반영'(인정에서 뺌)·'제외'(소정대로 인정)로 정하거나(decision=None) 되돌린다."""
    guard_write(viewer)
    uid, cid, day, dec = body.get("uid") or None, body.get("cid") or None, str(body.get("day") or ""), body.get("decision")
    if dec not in (ABS_IN, ABS_OUT, None):
        raise bad_request("결근은 '반영' 또는 '제외'로 정합니다.")
    if not is_date(day):
        raise bad_request("날짜 형식을 확인하세요.")
    uid, _ = guard_view(ctx, viewer, uid, cid)
    B = build(ctx, uid, cid if not uid else None, day, day)
    r = B["rows"].get(day) or {}
    if not r.get("absent_state"):
        raise conflict("결근 확인 대상이 아닙니다(지난 소정근로일에 근무·휴가 기록이 없는 날만).", "not_absent")
    who = (B["user"] or {}).get("name") or "외부 인력"
    key = f"{B['pk']}_{day}"
    prev = (ctx.repo.get(MARKS, key) or {}).get("decision")
    preview = {"who": who, "day": day, "now": r["absent_state"], "decision": dec, "prev": prev,
               "effect": "주급·월급·년급 인정에서 그날 소정시간을 뺍니다." if dec == ABS_IN else
                         "그날을 소정대로 인정합니다(빼지 않음)." if dec == ABS_OUT else "결정을 지우고 '결근 확인 필요'로 되돌립니다."}
    if not confirm:
        return {"saved": False, "preview": preview}
    memo = str(body.get("memo") or "").strip()[:200]
    if dec is None:
        if ctx.repo.get(MARKS, key):
            ctx.repo.delete(MARKS, key)
    else:
        ctx.repo.put(MARKS, key, {"pk": B["pk"], "uid": uid, "root": B["root"], "day": day, "decision": dec, "by": viewer["id"],
                                  "at": ctx.clock.now().isoformat(), "memo": memo})
    record(ctx, viewer, "결근 확인", {"id": uid, "name": who}, f"{day} · " + (f"결근 {dec}" if dec else "결정 되돌림") + (f" · {memo}" if memo else ""))
    return {"saved": True, "preview": preview}


def _ext_contract(ctx, viewer, cid):
    guard_write(viewer)
    c = ctx.repo.get(CS.COLL, cid or "")
    if not c or c.get("uid") or c["kind"] != CF.FREE:
        raise not_found("외부 인력 프리랜서 계약서를 찾을 수 없습니다.")
    if c["status"] == CF.DRAFT:
        raise conflict("교부한 계약서에만 외근 기록을 남깁니다.", "contract_draft")
    return c


def add_ext_work(ctx, viewer, cid, body: dict, confirm: bool = False) -> dict:
    """외부 인력(계정 없음) 프리랜서의 외근 기록: 날짜·시작·끝·휴게(분)·장소·메모. 계약 기간 안의 지난 날짜만."""
    c = _ext_contract(ctx, viewer, cid)
    day, t_in, t_out = str(body.get("day") or ""), str(body.get("t_in") or ""), str(body.get("t_out") or "")
    brk = body.get("brk") or 0
    if not is_date(day):
        raise bad_request("날짜 형식을 확인하세요.")
    if not (CS.HM.match(t_in) and CS.HM.match(t_out)) or tmin(t_out) <= tmin(t_in):
        raise bad_request("시작·끝 시각(HH:MM)을 확인하세요. 끝이 시작보다 늦어야 합니다.")
    if isinstance(brk, bool) or not isinstance(brk, int) or brk < 0 or brk >= tmin(t_out) - tmin(t_in):
        raise bad_request("휴게(분)를 확인하세요.")
    root = CS.root_id(ctx, c)
    if not CS.on_day(CS.effective(ctx, cid=root), day):
        raise bad_request("계약 기간 밖의 날짜입니다.")
    if day > ctx.clock.today():
        raise bad_request("앞날의 외근은 기록하지 않습니다.")
    for x in ext_rows(ctx, root):
        if x["day"] == day and tmin(x["t_in"]) < tmin(t_out) and tmin(t_in) < tmin(x["t_out"]):
            raise conflict("같은 날 겹치는 외근 기록이 있습니다.", "ext_overlap")
    row = {"pk": _pk(None, root), "root": root, "day": day, "t_in": t_in, "t_out": t_out, "brk": brk, "net": tmin(t_out) - tmin(t_in) - brk,
           "place": str(body.get("place") or "").strip()[:120], "memo": str(body.get("memo") or "").strip()[:200], "kind": "field"}
    who = (c.get("ext") or {}).get("name") or ""
    if not confirm:
        return {"saved": False, "preview": {**row, "who": who}}
    row = ctx.repo.add(EXT, {**row, "by": viewer["id"], "t": ctx.clock.now().isoformat()}, prefix="xw_")
    record(ctx, viewer, "외부 인력 외근 기록", {"id": None, "name": f"프리랜서 · {who}"},
           f"{day} {t_in}~{t_out} 휴게 {brk}분" + (f" · {row['place']}" if row["place"] else ""))
    return {"saved": True, "row": row}


def del_ext_work(ctx, viewer, wid, confirm: bool = False) -> dict:
    guard_write(viewer)
    x = ctx.repo.get(EXT, wid or "")
    if not x:
        raise not_found("외근 기록을 찾을 수 없습니다.")
    if not confirm:
        return {"saved": False, "preview": x}
    ctx.repo.delete(EXT, wid)
    record(ctx, viewer, "외부 인력 외근 기록 삭제", {"id": None, "name": x["root"]}, f"{x['day']} {x['t_in']}~{x['t_out']}")
    return {"saved": True}


def ext_list(ctx, viewer, cid) -> list:
    c = _ext_contract(ctx, viewer, cid)
    return ext_rows(ctx, CS.root_id(ctx, c))
