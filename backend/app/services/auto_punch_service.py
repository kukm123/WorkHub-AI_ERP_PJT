"""자동 출퇴근 A안(개발 계획서 4.9): 설정 · 자동 기록 · 자동 기록 취소 · 알림 시점 계산(tick).
- 설정: 회사 기본값(rules/auto_punch, 관리자) + 개인(auto_punch/{uid}, 본인). /자동출퇴근 명령(자연어 → my AI → 제안 카드 [실행])으로 바꾼다.
- 자동 기록: 확인 구간 안 + 위치 판정 — 소속 사업장 반경 안 → 출근·퇴근, 등록 거래처 반경 안(허용 시) → 직출근·직퇴근(거래처 이름),
  그 밖 → 기록하지 않고 '수동으로 하세요'(422 auto_outside). 기록에는 auto="A" 를 남기고 본인이 취소할 때까지 유지한다.
- tick: 5분마다(Cloud Scheduler → /jobs/auto-punch-tick, 서버 안 스케줄러도 같이) 알림 시점에 든 사람에게 웹 푸시. 같은 알림은 하루 한 번.
구현 시점: v4.43 (Phase 10)
"""
from app.audit import record
from app.domain import auto_punch as ap
from app.domain import punch_rules as pr
from app.domain.dates import is_workday
from app.domain.geo import best_sample, hav
from app.domain.regime import radius_of, regime_of
from app.errors import bad_request, conflict, forbidden, not_found, unprocessable
from app.services import attendance_service as att
from app.services.settings_service import load_cfg
from app import push, realtime

PERSONAL, COMPANY, SENT = "auto_punch", ("rules", "auto_punch"), "auto_sent"
TICK_MIN = 5
ADMIN_ROLES = ("admin", "owner")


def _company(ctx) -> dict:
    d = ctx.repo.get(*COMPANY) or {}
    return {k: v for k, v in d.items() if k != "id"}


def _personal(ctx, uid) -> dict:
    d = ctx.repo.get(PERSONAL, uid) or {}
    return {k: v for k, v in d.items() if k not in ("id", "uid", "updated")}


def effective(ctx, user) -> dict:
    return ap.merge(_company(ctx), _personal(ctx, user["id"]))


def _now_min(ctx) -> int:
    n = ctx.clock.now()
    return n.hour * 60 + n.minute


def today_plan(ctx, user, cfg=None) -> dict:
    """오늘 대상 여부와 확인 구간. {'ok': bool, 'why': 이유, 'in': {...}, 'out': {...}}"""
    cfg = cfg or load_cfg(ctx.repo)
    eff = effective(ctx, user)
    rg = regime_of(cfg, user["hr"])
    day = ctx.clock.today()
    w = ap.windows(eff, rg["start"], rg["end"])
    out = {"on": eff["on"], "day": day, "regime": rg["name"],
           "in": {"from": ap.min_hm(w["in"][0]), "to": ap.min_hm(w["in"][1]), "every": w["in"][2]},
           "out": {"from": ap.min_hm(w["out"][0]), "to": ap.min_hm(w["out"][1]), "every": w["out"][2]}}
    why = None
    if not eff["on"]:
        why = "자동 출퇴근이 꺼져 있습니다."
    elif rg["type"] not in ("fixed", "flex"):
        why = f"{rg['name']}은 자동 출퇴근 대상이 아닙니다(일반·시차 근무만)."
    elif not is_workday(day, cfg["holidays"]):
        why = "오늘은 근무일이 아닙니다."
    else:
        lv = att.leave_map(ctx, user["id"]).get(day) or {}
        if lv.get("frac", 1 if lv.get("hours", 0) >= 8 else 0) >= 1 or (lv.get("am") and lv.get("pm")):   # v4.98 근로제도 1일 기준(주 35h 종일 = 7h)
            why = "오늘은 휴가입니다."
        else:
            out["skip"] = [k for k, f in (("in", lv.get("am")), ("out", lv.get("pm"))) if f]
    out["ok"], out["why"] = why is None, why
    return out


def view(ctx, user) -> dict:
    cfg = load_cfg(ctx.repo)
    rg = regime_of(cfg, user["hr"])
    eff = effective(ctx, user)
    ps = att.user_punches(ctx, user["id"])
    now = ctx.clock.now()
    day = ctx.clock.today()
    plan = today_plan(ctx, user, cfg)
    plan["now"] = ap.min_hm(_now_min(ctx))
    plan["punched_in"] = any(p["t"].date().isoformat() == day and p["kind"] in ("in", "dirIn") and p["status"] != "반려" for p in ps)
    plan["open"] = bool(pr.open_of(ps, now))
    return {"effective": eff, "company": _company(ctx), "personal": _personal(ctx, user["id"]), "lines": ap.describe(eff, rg["start"], rg["end"]),
            "today": plan, "is_admin": user.get("role") in ADMIN_ROLES, "devices": len(push.subs_of(ctx, user["id"])),
            "examples": EXAMPLES}


EXAMPLES = [
    {"say": "자동 출퇴근 켜줘", "cmd": "켜기"},
    {"say": "출근 30분 전부터 5분마다 확인해서 자동 출근해줘", "cmd": "켜기 출근=-30~0/5"},
    {"say": "나는 8시 30분부터 10분 단위로 확인해줘", "cmd": "출근=08:30~/10"},
    {"say": "퇴근은 퇴근 시간 앞뒤 30분 동안 10분마다 확인해줘", "cmd": "퇴근=-30~+30/10"},
    {"say": "거래처에서는 자동 출근하지 마", "cmd": "거래처제외"},
    {"say": "자동 기록은 하지 말고 알림만 줘", "cmd": "알림만"},
    {"say": "자동 출퇴근 설정 보여줘", "cmd": ""},
    {"say": "자동 출퇴근 꺼줘", "cmd": "끄기"},
    {"say": "(관리자) 회사 기본값을 출근 40분 전부터 10분마다로 바꿔줘", "cmd": "회사 출근=-40~0/10"},
]


def preview(ctx, user, args: str) -> dict:
    """저장하지 않고 바뀔 내용(전 → 후). 제안 카드에 쓴다. 잘못된 인자면 ValueError."""
    scope, patch = ap.parse(args)
    cfg = load_cfg(ctx.repo)
    rg = regime_of(cfg, user["hr"])
    if scope == "company":
        if user.get("role") not in ADMIN_ROLES:
            raise ValueError("회사 기본값은 관리자만 바꿀 수 있습니다. 본인 설정으로 말씀해 주세요.")
        cur, nxt = _company(ctx), ap.apply(_company(ctx), patch)
        before, after = ap.merge(cur, None), ap.merge(nxt, None)
    else:
        cur, nxt = _personal(ctx, user["id"]), ap.apply(_personal(ctx, user["id"]), patch)
        before, after = ap.merge(_company(ctx), cur), ap.merge(_company(ctx), nxt)
    ap.validate(after, rg["start"], rg["end"])
    return {"scope": scope, "patch": patch, "next": nxt, "before": ap.describe(before, rg["start"], rg["end"]),
            "after": ap.describe(after, rg["start"], rg["end"]), "changed": before != after}


def apply_settings(ctx, user, args: str) -> dict:
    try:
        pv = preview(ctx, user, args)
    except ValueError as e:
        raise bad_request(str(e), "auto_args")
    if not pv["patch"]:
        return {**view(ctx, user), "saved": False}
    now = ctx.clock.now().isoformat(timespec="seconds")
    if pv["scope"] == "company":
        ctx.repo.put(*COMPANY, {"id": "auto_punch", **pv["next"]})
        record(ctx, user, "자동 출퇴근 회사 기본값", None, " / ".join(pv["after"]))
    else:
        ctx.repo.put(PERSONAL, user["id"], {"id": user["id"], "uid": user["id"], **pv["next"], "updated": now})
        record(ctx, user, "자동 출퇴근 설정", None, " / ".join(pv["after"]))
    realtime.bump(user["id"])
    return {**view(ctx, user), "saved": True, "scope": pv["scope"], "before": pv["before"], "after": pv["after"]}


def auto_punch(ctx, user, kind: str, samples) -> dict:
    """알림을 누르거나 화면이 열려 있을 때 부른다. 기록 또는 422(구간 밖·위치 밖·대상 아님)."""
    if kind not in ("in", "out"):
        raise bad_request("자동 기록은 출근(in)·퇴근(out)만 됩니다.")
    cfg = load_cfg(ctx.repo)
    eff = effective(ctx, user)
    plan = today_plan(ctx, user, cfg)
    name = ap.KIND_NAME[kind]
    if not plan["ok"]:
        raise unprocessable(plan["why"], "auto_off")
    if not eff["record"]:
        raise unprocessable(f"자동 기록을 끄고 알림만 받도록 설정돼 있습니다. {name}은 직접 기록해 주세요.", "auto_notify_only")
    if kind in plan.get("skip", []):
        raise unprocessable(f"오늘은 반차라 자동 {name}하지 않습니다.", "auto_off")
    rg = regime_of(cfg, user["hr"])
    if not ap.in_window(eff, rg["start"], rg["end"], kind, _now_min(ctx)):
        w = plan[kind]
        raise unprocessable(f"자동 {name} 확인 시간({w['from']}~{w['to']})이 아닙니다. 직접 기록해 주세요.", "auto_window")
    samples = att._clean_samples(samples)
    best = best_sample(samples)
    site = att._need_site(cfg, user["hr"])
    rad, dist = radius_of(cfg, user["hr"]), round(hav(best, site))
    if dist <= rad:
        rec, extra = kind, {"auto_place": "site"}
    else:
        hit = att.match_client(cfg, best) if eff["client"] else None
        if not hit:
            raise unprocessable(f"자동 {name}이 안 되는 위치입니다(사업장 {site['name']} 반경 {rad}m 밖, 등록된 거래처도 아님). "
                                f"직{name} 등으로 직접 기록해 주세요.", "auto_outside")
        rec = "dirIn" if kind == "in" else "dirOut"
        extra = {"auto_place": "client", "client_id": hit[0]["id"], "client_name": hit[0]["name"], "client_dist": round(hit[1])}
    saved = att.punch(ctx, user, rec, samples)
    ctx.repo.update("punches", saved["id"], {"auto": "A", **extra})
    record(ctx, user, f"자동 {name}", None, f"{saved['kind_name']} · " + (extra.get("client_name") or site["name"]))
    realtime.bump(user["id"])
    return {**att._pub(ctx.repo.get("punches", saved["id"])), "place": extra.get("client_name") or site["name"]}


def cancel(ctx, user, pid: str) -> dict:
    """본인의 자동 기록을 취소한다(사용자가 취소할 때까지 유지). 기록은 남기고 산정에서 뺀다. 마감된 주·이후 기록이 있는 출근은 막는다."""
    p = ctx.repo.get("punches", pid)
    if not p or p["uid"] != user["id"]:
        raise not_found("기록을 찾을 수 없습니다.")
    if p.get("cancelled") or p.get("status") == "반려":
        raise conflict("이미 취소·반려된 기록입니다.", "already_cancelled")
    if not p.get("auto"):
        raise forbidden("자동 기록만 취소할 수 있습니다. 수동 기록 정정은 관리자에게 요청하세요.", "not_auto")
    from app.domain.dates import monday_of
    day = str(p["t"])[:10]
    if ctx.repo.get("weeks", f"{user['id']}_{monday_of(day)}"):
        raise conflict("이미 마감된 주의 기록이라 취소할 수 없습니다. 관리자에게 요청하세요.", "week_closed")
    later = [q for q in att.user_punches(ctx, user["id"]) if q["id"] != pid and q["t"].isoformat() > str(p["t"]) and q["status"] != "반려"]
    if p["kind"] in ("in", "dirIn") and later:
        raise conflict("이 출근 뒤에 다른 기록이 있어 취소할 수 없습니다. 나중 기록부터 정리하세요.", "has_later")
    # 근태 기록은 지우지 않는다(감사). 반려와 같이 산정에서 빼고, 화면에는 '취소'로 보인다.
    ctx.repo.update("punches", pid, {"status": "반려", "cancelled": ctx.clock.now().isoformat(timespec="seconds"), "by": "본인 취소(자동 기록)", "reviewed": True})
    record(ctx, user, "자동 기록 취소", None, f"{pr.KIND_NAME[p['kind']]} {str(p['t'])[11:16]}")
    realtime.bump(user["id"])
    return {"ok": True}


# ---------- 알림 시점(tick) ----------
MSG = {
    "in_start": ("출근 확인 시간입니다", "눌러서 위치를 확인하면 자동으로 출근을 기록합니다."),
    "in_last": ("곧 출근 시각입니다", "아직 출근 기록이 없습니다. 눌러서 위치 확인 후 출근하세요."),
    "out_start": ("퇴근 확인 시간입니다", "눌러서 위치를 확인하면 자동으로 퇴근을 기록합니다."),
    "out_end": ("퇴근 기록이 없습니다", "자동 퇴근 확인 시간이 끝났습니다. 퇴근·직퇴근을 직접 기록해 주세요."),
}


def tick(ctx) -> dict:
    """알림 시점에 든 사람에게 웹 푸시(하루 한 번씩). {'checked','sent'}"""
    cfg = load_cfg(ctx.repo)
    now = ctx.clock.now()
    nm, day = now.hour * 60 + now.minute, ctx.clock.today()
    n = sent = 0
    for u in ctx.repo.find("users"):
        if u.get("status") != "active":
            continue
        eff = effective(ctx, u)
        if not (eff["on"] and eff["notify"]):
            continue
        plan = today_plan(ctx, u, cfg)
        if not plan["ok"] or not push.subs_of(ctx, u["id"]):
            continue
        n += 1
        rg = regime_of(cfg, u["hr"])
        ps = att.user_punches(ctx, u["id"])
        is_open = bool(pr.open_of(ps, now))
        did_in = any(p["t"].date().isoformat() == day and p["kind"] in ("in", "dirIn") and p["status"] != "반려" for p in ps)
        for key, at, kind in ap.notify_points(eff, rg["start"], rg["end"]):
            if not (at <= nm < at + TICK_MIN):
                continue
            k = "out" if kind == "out_miss" else kind
            if k in plan.get("skip", []):
                continue
            if (k == "in" and (did_in or is_open)) or (k == "out" and not is_open):
                continue
            sid = f"{u['id']}_{day}_{key}"
            if ctx.repo.get(SENT, sid):
                continue
            title, body = MSG[key]
            url = "./?auto=" + k if kind != "out_miss" else "./?page=att"
            if push.send(ctx, u["id"], {"title": title, "body": body, "url": url, "tag": f"auto-{k}"}):
                sent += 1
            ctx.repo.put(SENT, sid, {"id": sid, "uid": u["id"], "day": day, "key": key})
    return {"checked": n, "sent": sent}
