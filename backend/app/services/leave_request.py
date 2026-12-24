"""휴가 신청·승인·취소(v4.98).
- 하루 길이는 근로제도를 따른다: 1일 = 주간 근무시간 ÷ 5(주 40h → 8h, 주 35h → 7h), 반차 = 그 절반.
  연차는 일수(종일 1, 반차 0.5)로, 보상휴가는 시간(종일 = 1일 근로시간, 반차 = 절반)으로 차감한다.
- 보상휴가는 30분 단위 시간 사용도 된다(하루 근로시간 미만). 위치: start = 출근을 늦춤, end = 일찍 퇴근(기본).
- 여러 날 연속 신청: 시작일 종일|오후반차 ~ 끝일 종일|오전반차, 사이의 평일(공휴일 제외)은 종일. 같은 묶음(group)으로 저장하고
  승인·반려·취소는 묶음 단위로 한다.
- 취소: 본인은 대기 건은 언제든, 승인 건은 오늘 이후 날짜만. 관리자는 마감 전이면 지난 날짜도. 마감된 주는 누구도 못 바꾼다.
  승인 건을 취소하면 원장에 되돌림 기록(음수 사용)을 더한다(원장은 추가 전용).
- 신청·승인·반려·취소는 상대방에게 알린다(notify_service).
"""
import uuid

from app.audit import record
from app.auth.roles import guard_uid
from app.domain import annual_leave as al
from app.domain import comp_ledger as cl
from app.domain.dates import add_days, is_date, is_workday, monday_of
from app.domain.regime import regime_of
from app.domain.worktime import daily_minutes
from app.errors import bad_request, conflict, forbidden, not_found, unprocessable
from app.services import leave_accrual_service as acc
from app.services import notify_service as nt
from app.services.settings_service import load_cfg

TYPES = ("연차", "보상휴가")
UNITS = ("day", "am", "pm", "hours")
LIVE = ("대기", "승인")
MAX_SPAN = 62                     # 한 번에 신청할 수 있는 기간(달력 일수)
WD = "일월화수목금토"


def _week_closed(ctx, uid, day) -> bool:
    return ctx.repo.get("weeks", f"{uid}_{monday_of(day)}") is not None


def day_hours(cfg, user) -> float:
    """그 직원 근로제도의 1일 근로시간(시간)."""
    return daily_minutes(regime_of(cfg, user.get("hr") or {}), cfg) / 60


def frac_of(l: dict) -> float:
    """하루 중 휴가 비중(종일 1, 반차 0.5, 시간 단위는 시간 ÷ 1일 근로시간). 예전 기록은 8h 기준."""
    u = l.get("unit")
    if u == "day":
        return 1.0
    if u in ("am", "pm"):
        return 0.5
    if u == "hours":
        return float(l.get("frac") or 0)
    return 1.0 if float(l.get("hours") or 0) >= 8 else 0.5


def unit_of(l: dict) -> str:
    if l.get("unit") in UNITS:
        return l["unit"]
    return "day" if float(l.get("hours") or 0) >= 8 else (l.get("half") or "pm")


def amount_of(l: dict) -> float:
    """원장에서 빠지는 양: 연차는 일수, 보상휴가는 시간."""
    return frac_of(l) if l["type"] == "연차" else float(l["hours"])


def md(d: str, today: str | None = None) -> str:
    """'12/24(목)'. today 를 주면 올해가 아닌 날짜에 연도를 붙인다('2027년 1/5(화)')."""
    from datetime import date
    y, m, dd = map(int, d.split("-"))
    return ("" if not today or d[:4] == today[:4] else f"{y}년 ") + f"{m}/{dd}({WD[(date(y, m, dd).weekday() + 1) % 7]})"


def label_of(l: dict) -> str:
    u = unit_of(l)
    if u == "hours":
        return f"{float(l['hours']):g}시간({'출근 늦춤' if l.get('pos') == 'start' else '일찍 퇴근'})"
    return {"day": "종일", "am": "오전반차", "pm": "오후반차"}[u]


def summary(items: list, today: str | None = None) -> str:
    """'12/23(수) 오후반차 ~ 12/26(토)… 연차 3일' 같은 한 줄."""
    if not items:
        return ""
    t = items[0]["type"]
    tot = sum(amount_of(i) for i in items)
    amt = f"{tot:g}일" if t == "연차" else f"{tot:g}시간"
    if len(items) == 1:
        one = items[0]
        return f"{md(one['date'], today)} {t} {label_of(one)}" + ("" if unit_of(one) == "hours" else f" ({amt})")
    a, b = items[0], items[-1]
    ends = lambda l: "" if unit_of(l) == "day" else " " + label_of(l)
    return f"{md(a['date'], today)}{ends(a)} ~ {md(b['date'], today)}{ends(b)} {t} {len(items)}일간 ({amt})"


def _live(ls):
    return [l for l in ls if l.get("status", "승인") in LIVE]


def _members(ctx, leave) -> list:
    if not leave.get("group"):
        return [leave]
    return sorted(ctx.repo.find("leaves", {"uid": leave["uid"], "group": leave["group"]}), key=lambda l: l["date"])


# ---------- 계획(검증만, 저장 안 함) ----------
def plan(ctx, user, ltype, start, end=None, start_part="day", end_part="day", hours=None, pos=None) -> list:
    if ltype not in TYPES:
        raise bad_request("사용 구분은 연차 또는 보상휴가입니다.")
    end = end or start
    if not is_date(start) or not is_date(end):
        raise bad_request("휴가일을 확인하세요.")
    if end < start:
        raise bad_request("끝 날짜가 시작 날짜보다 앞입니다.")
    if end > add_days(start, MAX_SPAN - 1):
        raise bad_request(f"한 번에 {MAX_SPAN}일 이내로 신청하세요.")
    cfg = load_cfg(ctx.repo)
    dh = day_hours(cfg, user)
    hol = cfg["holidays"]
    base = {"uid": user["id"], "type": ltype}
    if hours not in (None, ""):
        try:
            h = float(hours)
        except (TypeError, ValueError):
            raise bad_request("시간을 숫자로 입력하세요.")
        if ltype != "보상휴가":
            raise bad_request("시간 단위 사용은 보상휴가만 됩니다. 연차는 종일·반차로 신청하세요.")
        if end != start:
            raise bad_request("시간 단위 보상휴가는 하루씩 신청합니다.")
        if h <= 0 or abs(h * 2 - round(h * 2)) > 1e-9:
            raise bad_request("보상휴가 시간은 30분(0.5시간) 단위입니다.")
        if h >= dh - 1e-9:
            raise bad_request(f"1일 근로시간({dh:g}시간) 이상이면 종일로 신청하세요.")
        pos = pos or "end"
        if pos not in ("start", "end"):
            raise bad_request("시간 단위 위치는 출근 늦춤(start) 또는 일찍 퇴근(end)입니다.")
        if not is_workday(start, hol):
            raise unprocessable("휴일(주말·공휴일)에는 휴가를 등록할 수 없습니다.", "non_workday")
        return [{**base, "date": start, "unit": "hours", "hours": round(h, 2), "frac": round(h / dh, 4), "half": None, "pos": pos}]
    single = start == end
    if single:
        if start_part not in ("day", "am", "pm"):
            raise bad_request("종일·오전반차·오후반차 중에서 고르세요.")
        if not is_workday(start, hol):
            raise unprocessable("휴일(주말·공휴일)에는 휴가를 등록할 수 없습니다.", "non_workday")
        parts = {start: start_part}
    else:
        if start_part not in ("day", "pm"):
            raise bad_request("여러 날 휴가의 첫날은 종일 또는 오후반차입니다.")
        if end_part not in ("day", "am"):
            raise bad_request("여러 날 휴가의 마지막 날은 종일 또는 오전반차입니다.")
        if start_part == "pm" and not is_workday(start, hol):
            raise unprocessable(f"첫날 {md(start)}은 휴일이라 오후반차를 쓸 수 없습니다.", "non_workday")
        if end_part == "am" and not is_workday(end, hol):
            raise unprocessable(f"마지막 날 {md(end)}은 휴일이라 오전반차를 쓸 수 없습니다.", "non_workday")
        parts, d = {}, start
        while d <= end:
            if is_workday(d, hol):
                parts[d] = start_part if d == start else end_part if d == end else "day"
            d = add_days(d, 1)
        if not parts:
            raise unprocessable("기간 안에 평일이 없습니다(주말·공휴일만).", "non_workday")
    return [{**base, "date": d, "unit": u, "hours": round(dh if u == "day" else dh / 2, 2), "frac": 1.0 if u == "day" else 0.5,
             "half": None if u == "day" else u, "pos": None} for d, u in parts.items()]


def _check_days(ctx, uid, items, exclude=()):
    """마감·같은 날 겹침 확인."""
    for it in items:
        if _week_closed(ctx, uid, it["date"]):
            raise conflict(f"{md(it['date'])}은 이미 마감된 주라 휴가를 등록할 수 없습니다.", "week_closed")
        same = [l for l in _live(ctx.repo.find("leaves", {"uid": uid, "date": it["date"]})) if l["id"] not in exclude]
        if not same:
            continue
        taken = {unit_of(l) if unit_of(l) != "hours" else ("am" if l.get("pos") == "start" else "pm") for l in same}
        mine = it["unit"] if it["unit"] != "hours" else ("am" if it.get("pos") == "start" else "pm")
        if sum(frac_of(l) for l in same) + it["frac"] > 1 + 1e-9 or "day" in taken or it["unit"] == "day" or mine in taken:
            raise conflict(f"{md(it['date'])}에 이미 휴가가 등록되어 있습니다.")


def _room(ctx, user, ltype, items, exclude=()):
    """대기 중인 다른 신청까지 잡아 두고 잔여가 되는지 확인한다. 원장에는 쓰지 않는다."""
    uid = user["id"]
    pend = sorted((l for l in ctx.repo.find("leaves", {"uid": uid, "type": ltype})
                   if l.get("status") == "대기" and l["id"] not in exclude), key=lambda l: l["date"])
    try:
        if ltype == "보상휴가":
            months = load_cfg(ctx.repo)["ot"]["expireMonths"]
            ev = list(ctx.repo.find("comp_ledger", {"uid": uid}))
            for x in pend + list(items):
                for lot, h in cl.plan_use(ev, amount_of(x), x["date"], months):
                    ev.append({"kind": "use", "lot": lot, "date": x["date"], "hours": h})
            return
        acc.ensure_accrued(ctx, user)
        r = acc.rules(ctx)
        ev = list(acc.events(ctx, uid))
        for x in pend + list(items):
            p, adv = al.plan_use(ev, amount_of(x), x["date"], r["carryYears"], r["advanceMax"])
            ev += [{"kind": "use", "lot": lot, "date": x["date"], "days": d} for lot, d in p]
            if adv:
                ev.append({"kind": "use", "lot": None, "date": x["date"], "days": adv})
    except ValueError as e:
        raise unprocessable(str(e), "insufficient_comp" if ltype == "보상휴가" else "insufficient_leave")


def balance_note(ctx, user, ltype, items, exclude=()) -> dict:
    """지금 잔여(승인 기준) · 대기 중 다른 신청 · 이번 신청 · 모두 승인된 뒤 잔여."""
    uid, today = user["id"], ctx.clock.today()
    if ltype == "보상휴가":
        now = cl.balance(ctx.repo.find("comp_ledger", {"uid": uid}), today, load_cfg(ctx.repo)["ot"]["expireMonths"])
    else:
        now = acc.view(ctx, user, today)["balance"]
    pend = sum(amount_of(l) for l in ctx.repo.find("leaves", {"uid": uid, "type": ltype})
               if l.get("status") == "대기" and l["id"] not in exclude)
    this = sum(amount_of(i) for i in items)
    r = lambda x: round(x, 2)
    return {"type": ltype, "unit": "일" if ltype == "연차" else "시간", "now": r(now), "pending": r(pend), "this": r(this),
            "after": r(now - pend - this)}


def _pub(it: dict) -> dict:
    return {"date": it["date"], "unit": it["unit"], "label": label_of(it), "hours": it["hours"], "frac": it["frac"],
            **({"pos": it["pos"]} if it.get("pos") else {}), **({"id": it["id"], "status": it.get("status")} if it.get("id") else {})}


def _past_warn(ctx, uid, items) -> str:
    """지난 날짜 휴가는 막지 않고 알린다(관리자가 판단). 그날 출근 기록이 있으면 함께 적는다."""
    past = [i["date"] for i in items if i["date"] < ctx.clock.today()]
    if not past:
        return ""
    worked = {str(p["t"])[:10] for p in ctx.repo.find("punches", {"uid": uid}) if p.get("status") not in ("반려", "취소")}
    hit = [md(d) for d in past if d in worked]
    return "지난 날짜 휴가입니다." + (f" {', '.join(hit)}에는 출근 기록이 있습니다." if hit else "") + " 관리자가 확인합니다."


def preview(ctx, user, **kw) -> dict:
    items = plan(ctx, user, **kw)
    _check_days(ctx, user["id"], items)
    _room(ctx, user, items[0]["type"], items)
    return {"items": [_pub(i) for i in items], "summary": summary(items, ctx.clock.today()), "warn": _past_warn(ctx, user["id"], items), "day_hours": day_hours(load_cfg(ctx.repo), user),
            "balance": balance_note(ctx, user, items[0]["type"], items)}


def request(ctx, user, **kw) -> dict:
    """휴가 신청(승인 대기). 같은 신청의 날들은 group 으로 묶는다."""
    items = plan(ctx, user, **kw)
    uid, ltype = user["id"], items[0]["type"]
    bal = balance_note(ctx, user, ltype, items)
    gid = "lg_" + uuid.uuid4().hex[:10]
    with ctx.repo.atomic():
        _check_days(ctx, uid, items)
        _room(ctx, user, ltype, items)
        now = ctx.clock.now().isoformat()
        saved = [ctx.repo.add("leaves", {**i, "group": gid, "status": "대기", "created_at": now}, prefix="lv_") for i in items]
    text, warn = summary(saved, ctx.clock.today()), _past_warn(ctx, uid, saved)
    nt.send(ctx, nt.approvers_of(ctx, uid), "휴가 신청", f"{user['name']} · {text} · 승인 대기" + (f" · {warn}" if warn else ""))
    return {"group": gid, "summary": text, "warn": warn, "items": [_pub(s) for s in saved], "balance": bal, "first": saved[0]}


# ---------- 승인·반려 ----------
def _consume(ctx, user, leave):
    """승인된 휴가를 원장에서 차감한다(사용 기록에 휴가 id 를 남겨 취소 때 되돌린다)."""
    if leave["type"] == "연차":
        acc.ensure_accrued(ctx, user)
        acc.use(ctx, user, leave["date"], frac_of(leave), leave["id"])
        return
    months = load_cfg(ctx.repo)["ot"]["expireMonths"]
    try:
        p = cl.plan_use(ctx.repo.find("comp_ledger", {"uid": user["id"]}), float(leave["hours"]), leave["date"], months)
    except ValueError as e:
        raise unprocessable(str(e), "insufficient_comp")
    for lot, h in p:
        ctx.repo.add("comp_ledger", {"uid": user["id"], "kind": "use", "lot": lot, "date": leave["date"], "hours": h,
                                     "leave": leave["id"]}, prefix="cl_")


def decide(ctx, admin, lid, ok: bool) -> dict:
    """휴가 승인·반려. 여러 날 신청이면 묶음의 대기 건 전체를 함께 처리한다. 승인할 때만 잔여를 차감한다."""
    leave = ctx.repo.get("leaves", lid)
    if not leave:
        raise not_found()
    guard_uid(ctx, admin, leave["uid"])
    if leave.get("status") != "대기":
        raise conflict("이미 처리된 신청입니다.")
    user = ctx.repo.get("users", leave["uid"])
    with ctx.repo.atomic():
        ms = [m for m in _members(ctx, ctx.repo.get("leaves", lid)) if m.get("status") == "대기"]
        if not any(m["id"] == lid for m in ms):
            raise conflict("이미 처리된 신청입니다.")
        if ok and any(_week_closed(ctx, m["uid"], m["date"]) for m in ms):
            raise conflict("이미 마감된 주입니다. 반려만 할 수 있습니다.", "week_closed")
        if ok:
            _room(ctx, user, leave["type"], ms, exclude={m["id"] for m in ms})
            for m in ms:
                _consume(ctx, user, m)
        st = "승인" if ok else "반려"
        done = [ctx.repo.update("leaves", m["id"], {"status": st, "decided_by": admin["name"]}) for m in ms]
    text = summary(done, ctx.clock.today())
    record(ctx, admin, "휴가 " + st, user, text)
    nt.send(ctx, [user["id"]], f"휴가 {st}", f"{text} · {admin['name']}")
    cur = next(d for d in done if d["id"] == lid)
    return {**cur, "count": len(done), "summary": text}


# ---------- 취소 ----------
def _restore(ctx, leave):
    """승인 휴가 취소: 사용 기록을 음수로 되돌린다(추가 전용 원장)."""
    uid, lid = leave["uid"], leave["id"]
    note = {"leave": lid, "label": "휴가 취소 복원", "created_at": ctx.clock.now().isoformat()}
    if leave["type"] == "연차":
        for e in [e for e in acc.events(ctx, uid) if e["kind"] == "use" and e.get("leave") == lid and e["days"] > 0]:
            ctx.repo.add(acc.COLL, {"uid": uid, "kind": "use", "lot": e.get("lot"), "date": e["date"], "days": -e["days"], **note}, prefix="ll_")
        return
    ev = ctx.repo.find("comp_ledger", {"uid": uid})
    uses = [e for e in ev if e["kind"] == "use" and e.get("leave") == lid and e["hours"] > 0]
    if not uses:                       # 휴가 id 가 없던 예전 사용 기록: 같은 날 사용분에서 그 시간만큼
        left = float(leave["hours"])
        for e in sorted((e for e in ev if e["kind"] == "use" and e["date"] == leave["date"] and not e.get("leave") and e["hours"] > 0),
                        key=lambda e: e["id"], reverse=True):
            k = min(left, e["hours"])
            uses.append({**e, "hours": k})
            left -= k
            if left <= 1e-9:
                break
    for e in uses:
        ctx.repo.add("comp_ledger", {"uid": uid, "kind": "use", "lot": e["lot"], "date": e["date"], "hours": -e["hours"], **note}, prefix="cl_")


def cancel(ctx, actor, lid, as_admin=False) -> dict:
    """휴가 취소(묶음 단위). 본인: 대기 건 전부 + 오늘 이후의 승인 건. 관리자: 마감 전이면 지난 승인 건도."""
    leave = ctx.repo.get("leaves", lid)
    if not leave:
        raise not_found()
    if as_admin:
        guard_uid(ctx, actor, leave["uid"])
    elif leave["uid"] != actor["id"]:
        raise forbidden("본인 휴가만 취소할 수 있습니다.")
    today = ctx.clock.today()
    user = ctx.repo.get("users", leave["uid"])
    with ctx.repo.atomic():
        live = _live(_members(ctx, ctx.repo.get("leaves", lid)))
        ok = [m for m in live if not _week_closed(ctx, m["uid"], m["date"])
              and (as_admin or m.get("status") == "대기" or m["date"] >= today)]
        if not ok:
            raise conflict("취소할 수 있는 휴가가 없습니다. 지난 날짜의 승인 휴가는 관리자가, 마감된 주는 누구도 바꿀 수 없습니다.", "not_cancellable")
        for m in ok:
            if m.get("status", "승인") == "승인":
                _restore(ctx, m)
        now = ctx.clock.now().isoformat(timespec="seconds")
        done = [ctx.repo.update("leaves", m["id"], {"status": "취소", "cancelled_by": actor["name"], "cancelled_at": now}) for m in ok]
    text = summary(done, ctx.clock.today())
    record(ctx, actor, "휴가 취소", user, text)
    if as_admin and actor["id"] != user["id"]:
        nt.send(ctx, [user["id"]], "휴가 취소(관리자)", f"{text} · {actor['name']}")
    else:
        nt.send(ctx, nt.approvers_of(ctx, user["id"]), "휴가 취소", f"{user['name']} · {text}")
    return {"cancelled": len(done), "kept": len(live) - len(done), "summary": text, "items": [_pub(d) for d in done]}
