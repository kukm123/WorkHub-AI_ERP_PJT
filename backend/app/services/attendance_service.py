"""출퇴근 기록(서버 시각), 확인 큐, 직출·직퇴 자동 승인, 일·주 조회.
기록 시각은 항상 서버 Clock 이다(클라이언트 시각 무시). 의심 태그는 punch_flags(관리자 전용)에 따로 저장.
구현 시점: Phase 2
"""
import re

from app.audit import record
from app.auth.roles import guard_uid, scope_uids
from app.domain import punch_rules as pr
from app.domain.dates import add_days, dow_of, is_date, monday_of, parse_dt, ymd
from app.domain.geo import best_sample, hav, nearest_within
from app.domain.regime import pay_mode_of, radius_of, regime_of, regime_source, site_of
from app.domain.weekcalc import week_calc
from app.errors import bad_request, conflict, not_found, unprocessable
from app.services.settings_service import load_cfg


# ---------- 조회 보조 ----------
def _dom(p: dict) -> dict:
    d = dict(p)
    d["t"] = parse_dt(p["t"])
    return d


def user_punches(ctx, uid) -> list:
    return [_dom(p) for p in ctx.repo.find("punches", {"uid": uid}, order_by="t")]


def user_otreqs(ctx, uid) -> list:
    return ctx.repo.find("ot_requests", {"uid": uid})


def leave_map(ctx, uid) -> dict:
    """{일자: {hours, frac, am, pm, front, back}} — 승인된 휴가만. 종일은 오전·오후 모두, 반차는 해당 반일만,
    시간 단위 보상휴가는 front(출근 늦춤)·back(일찍 퇴근) 분. frac = 1일 근로시간 대비 비중(v4.98 근로제도 기준)."""
    from app.services.leave_request import frac_of, unit_of
    m = {}
    for l in ctx.repo.find("leaves", {"uid": uid}):
        if l.get("status", "승인") != "승인":
            continue
        e = m.setdefault(l["date"], {"hours": 0, "frac": 0.0, "am": False, "pm": False, "front": 0, "back": 0})
        e["hours"] += l["hours"]
        e["frac"] = round(min(1.0, e["frac"] + frac_of(l)), 4)
        u = unit_of(l)
        if u == "day":
            e["am"] = e["pm"] = True
        elif u == "am":
            e["am"] = True
        elif u == "hours":
            e["front" if l.get("pos") == "start" else "back"] += int(round(float(l["hours"]) * 60))
        else:                       # 오후반차(또는 구분이 없던 예전 반차)
            e["pm"] = True
    return m


def calc_week(ctx, cfg, user, mon) -> dict:
    return week_calc(cfg, user["hr"], mon, user_punches(ctx, user["id"]), user_otreqs(ctx, user["id"]),
                     leave_map(ctx, user["id"]))


def _pub(p: dict) -> dict:
    pos = p.get("pos") or {}
    return {"id": p["id"], "t": p["t"] if isinstance(p["t"], str) else p["t"].isoformat(), "kind": p["kind"],
            "kind_name": pr.KIND_NAME[p["kind"]], "status": "취소" if p.get("cancelled") else p["status"], "site": p["site_name"], "dist": p.get("dist"),
            "time_only": bool(p.get("time_only")), "client": p.get("client_name"), "auto": p.get("auto"), "fix": bool(p.get("fix")),
            "lat": pos.get("lat"), "lng": pos.get("lng")}


def match_client(cfg, pos):
    """등록된 거래처(외근지) 중 pos 가 반경 안에 드는 가장 가까운 곳: (client, dist) 또는 None."""
    return nearest_within([c for c in cfg.get("clients", []) if c.get("active", True)], pos)


# ---------- 일·주 ----------
def day_view(ctx, user, day):
    cfg = load_cfg(ctx.repo)
    hr = user["hr"]
    rg, site = regime_of(cfg, hr), site_of(cfg, hr)
    ps = user_punches(ctx, user["id"])
    now = ctx.clock.now()
    op = pr.open_of(ps, now)
    today = sorted((p for p in ps if ymd(p["t"]) == day), key=lambda p: p["t"])
    return {
        "date": day, "server_now": now.isoformat(),
        "regime": rg, "regime_source": regime_source(cfg, hr), "pay_mode": pay_mode_of(cfg, hr),
        "site": {"id": site["id"], "name": site["name"], "lat": site["lat"], "lng": site["lng"], "r": radius_of(cfg, hr)} if site else None,
        "gated": rg["type"] in ("fixed", "flex"),
        "open": _pub(op) if op else None,
        "has_field": any(p["kind"] == "field" for p in today),
        "punches": [_pub(p) for p in today],
        "fix": _fix_pub(pr.fix_target(ps, now, ctx.clock.today(), ymd), rg.get("end")),
    }


def week_view(ctx, user, mon):
    cfg = load_cfg(ctx.repo)
    if dow_of(mon) != 1:
        raise bad_request("주 시작일은 월요일이어야 합니다.")
    wc = calc_week(ctx, cfg, user, mon)
    closed = ctx.repo.get("weeks", f"{user['id']}_{mon}")
    wc["closed"] = bool(closed)
    wc["threshold_min"] = int(cfg["ot"]["thr"] * 60)
    return wc


# ---------- 기록 ----------
def _clean_samples(samples):
    if not isinstance(samples, list) or len(samples) != 3:
        raise bad_request("위치는 3회 측정값이 필요합니다.")
    out = []
    for s in samples:
        try:
            x = {"lat": float(s["lat"]), "lng": float(s["lng"]), "acc": float(s["acc"])}
        except (KeyError, TypeError, ValueError):
            raise bad_request("위치 측정값 형식이 올바르지 않습니다.")
        if not (-90 <= x["lat"] <= 90 and -180 <= x["lng"] <= 180 and x["acc"] >= 0):
            raise bad_request("위치 측정값 범위가 올바르지 않습니다.")
        out.append(x)
    return out


def _need_site(cfg, hr):
    """GPS 판정에는 기준 사업장이 필요하다(운영 첫 기동 직후엔 없음)."""
    site = site_of(cfg, hr)
    if not site:
        raise unprocessable("등록된 사업장이 없어 위치를 판정할 수 없습니다. 관리자가 설정 › 관리 › 사업장·거래처에서 사업장(좌표·반경)을 먼저 등록해야 합니다.", "no_site")
    return site


def locate(ctx, user, samples):
    """GPS 측정값으로 현재 위치를 등록된 사업장·거래처 이름으로 바꿔 알려 준다(기록은 하지 않음)."""
    samples = _clean_samples(samples)
    cfg = load_cfg(ctx.repo)
    hr = user["hr"]
    rg, site, rad = regime_of(cfg, hr), _need_site(cfg, hr), radius_of(cfg, hr)
    best = best_sample(samples)
    dist = round(hav(best, site))
    # 이름 치환 우선순위: 내 사업장 반경 안 → 등록 거래처(외근지) → 다른 등록 사업장
    hit = None
    if dist <= rad:
        hit = (site, dist, "site")
    else:
        c = match_client(cfg, best)
        if c:
            hit = (c[0], c[1], "client")
        else:
            o = nearest_within([s for s in cfg["sites"] if s["id"] != site["id"]], best)
            hit = (o[0], o[1], "site") if o else None
    return {"name": user["name"], "rank": hr.get("rank", ""), "regime_type": rg["type"], "regime_name": rg["name"],
            "own_site": {"name": site["name"], "r": rad, "dist": dist, "inside": dist <= rad},
            "place": {"type": hit[2], "name": hit[0]["name"], "dist": round(hit[1])} if hit else None}


def punch(ctx, user, kind, samples):
    if kind not in pr.KINDS:
        raise bad_request("기록 구분이 올바르지 않습니다.")
    time_only = not samples
    if time_only and kind == "field":
        raise bad_request("외근은 위치 측정이 필요합니다.")
    if not time_only:
        samples = _clean_samples(samples)
    cfg = load_cfg(ctx.repo)
    hr = user["hr"]
    now = ctx.clock.now()
    rg, rad = regime_of(cfg, hr), radius_of(cfg, hr)
    site = site_of(cfg, hr) if time_only else _need_site(cfg, hr)       # 시간만 기록은 사업장 없이도 가능
    if rg["type"] == "field" and kind != "field":
        raise unprocessable("외근직은 출근·퇴근이 없습니다. 외근으로 기록을 남기세요.", "field_regime")
    best = None if time_only else best_sample(samples)
    dist = None if time_only else round(hav(best, site))
    inside = True if time_only else dist <= rad
    with ctx.repo.atomic():
        ps = user_punches(ctx, user["id"])
        op = pr.open_of(ps, now)
        if kind in ("in", "dirIn") and op:
            raise conflict("이미 출근 상태입니다. 먼저 퇴근하세요.", "already_in")
        if kind in ("out", "dirOut") and not op:
            raise conflict("출근 기록이 없습니다.", "no_open_in")
        hit = None if time_only else match_client(cfg, best)
        if kind in ("in", "out") and rg["type"] in ("fixed", "flex") and not inside:
            if hit:
                raise unprocessable(f"사업장 반경 밖이지만 등록된 외근지 '{hit[0]['name']}' 안입니다. 외근으로 기록하세요.", "in_client_site")
            raise unprocessable(f"사업장 반경({rad}m) 밖입니다({dist}m). 직출근/직퇴근을 사용하세요.", "out_of_radius")
        prev = max((p for p in ps if p["t"] < now), key=lambda p: p["t"], default=None)
        pn = {"uid": user["id"], "t": now.isoformat(), "kind": kind, "samples": samples, "pos": best, "site": site["id"] if site else None,
              "site_name": site["name"] if site else "", "dist": dist, "time_only": time_only,
              "status": "확인대기" if kind in ("dirIn", "dirOut") else "정상", "by": None, "reviewed": False}
        if kind == "field" and hit:     # 등록 외근지 안의 외근 → 거래처로 기록
            pn.update(client_id=hit[0]["id"], client_name=hit[0]["name"], client_dist=round(hit[1]))
        flags = [] if time_only else pr.flags_of(rad, {**pn, "t": now}, prev)
        if kind == "field" and not hit:
            flags.append("미등록 외근지")
        saved = ctx.repo.add("punches", pn, prefix="p_")
        if flags:
            ctx.repo.put("punch_flags", saved["id"], {"uid": user["id"], "tags": flags})
        _auto_settle(ctx, user["id"])
        saved = ctx.repo.get("punches", saved["id"])
    return _pub(saved)


# ---------- 퇴근 정정(지난 날 퇴근 누락 · v4.51) ----------
def _fix_pub(tg, end=None):
    if not tg:
        return None
    return {"in": _pub(tg["in"]), "next": _pub(tg["next"]) if tg["next"] else None, "end": end or "18:00"}   # end: 입력 기본값(근로제도 퇴근 시각)


def fix_view(ctx, user) -> dict | None:
    """정정할 수 있는 지난 출근(퇴근이 없거나 다음 날로 넘어간 퇴근). 없으면 None."""
    rg = regime_of(load_cfg(ctx.repo), user["hr"])
    return _fix_pub(pr.fix_target(user_punches(ctx, user["id"]), ctx.clock.now(), ctx.clock.today(), ymd), rg.get("end"))


def fix_out(ctx, user, in_id: str, day: str, hhmm: str) -> dict:
    """지난 출근의 실제 퇴근 시각을 본인이 입력 → '확인대기' 퇴근 정정 기록(fix). 관리자가 확정해야 근무시간에 들어간다(자동 승인 없음).
    기존 기록은 지우거나 바꾸지 않는다(정정 기록을 더할 뿐). 정정 기록의 시각은 본인이 입력한 시각, 요청 시각은 req_at 에 남긴다."""
    if not is_date(day) or not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", hhmm or ""):
        raise bad_request("퇴근 날짜·시각 형식이 올바르지 않습니다(예: 17:00).")
    now = ctx.clock.now()
    with ctx.repo.atomic():
        ps = user_punches(ctx, user["id"])
        tg = pr.fix_target(ps, now, ctx.clock.today(), ymd)
        if not tg or tg["in"]["id"] != in_id:
            raise conflict("정정할 수 있는 출근 기록이 아닙니다(이미 정정 요청했거나 퇴근이 정상 기록된 경우).", "no_fix_target")
        p_in, nxt = tg["in"], tg["next"]
        d0 = ymd(p_in["t"])
        if day not in (d0, add_days(d0, 1)):
            raise bad_request("퇴근 날짜는 출근한 날 또는 그다음 날이어야 합니다.")
        t = parse_dt(f"{day}T{hhmm}:00+09:00")
        if t <= p_in["t"]:
            raise unprocessable(f"퇴근 시각은 출근({p_in['t'].strftime('%m/%d %H:%M')})보다 뒤여야 합니다.", "fix_before_in")
        if t >= now or (nxt and t >= nxt["t"]):
            lim = nxt["t"] if nxt else now
            raise unprocessable(f"퇴근 시각은 {lim.strftime('%m/%d %H:%M')} 보다 앞이어야 합니다.", "fix_after")
        pn = {"uid": user["id"], "t": t.isoformat(), "kind": "out", "samples": [], "pos": None, "site": p_in.get("site"),
              "site_name": p_in.get("site_name", ""), "dist": None, "time_only": True, "status": "확인대기", "by": None, "reviewed": False,
              "fix": True, "fix_in": p_in["id"], "req_at": now.isoformat()}
        saved = ctx.repo.add("punches", pn, prefix="p_")
        record(ctx, user, "퇴근 정정 요청", user, f"출근 {p_in['t'].strftime('%m/%d %H:%M')} → 퇴근 {t.strftime('%m/%d %H:%M')}")
    return _pub(saved)


def _auto_settle(ctx, uid) -> int:
    ids = pr.auto_settle_ids(user_punches(ctx, uid))
    for pid in ids:
        ctx.repo.update("punches", pid, {"status": "자동승인", "by": "시스템"})
    return len(ids)


def run_auto_settle(ctx) -> int:
    """배치용: 모든 직원의 확인 대기 기록 중 짝이 생긴 것을 자동 승인."""
    n = 0
    for u in ctx.repo.find("users", {"status": "active"}):
        n += _auto_settle(ctx, u["id"])
    return n


# ---------- 관리자 확인 ----------
def _admin_row(ctx, p, users):
    fl = ctx.repo.get("punch_flags", p["id"])
    u = users.get(p["uid"], {})
    return {"id": p["id"], "uid": p["uid"], "name": u.get("name", "-"), "t": p["t"], "kind": p["kind"],
            "kind_name": pr.KIND_NAME[p["kind"]], "dist": p.get("dist"), "time_only": bool(p.get("time_only")), "status": p["status"],
            "flags": fl["tags"] if fl else [], "client": p.get("client_name"), "reviewed": bool(p.get("reviewed")), "by": p.get("by"),
            "fix": bool(p.get("fix")), "req_at": p.get("req_at")}


def records_view(ctx, actor, start: str, end: str):
    """기간(이번 주·이번 달 등)의 모든 출퇴근 기록(최신순) + 구분별 건수. 조직 관리자는 담당 직원만."""
    if not (is_date(start) and is_date(end)) or start > end:
        raise bad_request("기간이 올바르지 않습니다.")
    users = {u["id"]: u for u in ctx.repo.find("users")}
    sc = scope_uids(ctx, actor)
    ps = [p for p in ctx.repo.find("punches") if (start <= p["t"][:10] <= end or (p.get("fix") and p["status"] == "확인대기"))   # 확인 대기 퇴근 정정은 기간과 무관하게 보인다
          and (sc is None or p["uid"] in sc)]
    rows = [_admin_row(ctx, p, users) for p in sorted(ps, key=lambda p: p["t"], reverse=True)]
    cnt = lambda f: sum(1 for r in rows if f(r))
    return {"from": start, "to": end, "rows": rows, "counts": {
        "all": len(rows), "in": cnt(lambda r: r["kind"] in ("in", "dirIn")), "out": cnt(lambda r: r["kind"] in ("out", "dirOut")),
        "field": cnt(lambda r: r["kind"] == "field"), "wait": cnt(lambda r: r["status"] == "확인대기"),
        "flag": cnt(lambda r: r["flags"] and not r["reviewed"] and r["status"] != "반려"), "flag_all": cnt(lambda r: bool(r["flags"]))}}


def ot_view(ctx, actor, start: str, end: str):
    """기간의 초과근무 신청 전체(대기·승인·반려) + 기간과 무관한 대기 건수."""
    if not (is_date(start) and is_date(end)) or start > end:
        raise bad_request("기간이 올바르지 않습니다.")
    users = {u["id"]: u for u in ctx.repo.find("users")}
    sc = scope_uids(ctx, actor)
    mine = [r for r in ctx.repo.find("ot_requests") if sc is None or r["uid"] in sc]
    rows = sorted((r for r in mine if start <= r["date"] <= end), key=lambda r: (r["status"] != "대기", r["date"]), reverse=False)
    return {"from": start, "to": end, "pending_total": sum(1 for r in mine if r["status"] == "대기"),
            "rows": [{**r, "name": users.get(r["uid"], {}).get("name", "-")} for r in rows]}


def pending_view(ctx, actor=None):
    users = {u["id"]: u for u in ctx.repo.find("users")}
    pend = sorted(ctx.repo.find("punches", {"status": "확인대기"}), key=lambda p: p["t"])
    flagged = []
    for f in ctx.repo.find("punch_flags"):
        p = ctx.repo.get("punches", f["id"])
        if p and not p["reviewed"] and p["status"] not in ("확인대기", "반려"):
            flagged.append(p)
    flagged = sorted(flagged, key=lambda p: p["t"], reverse=True)[:30]
    ots = [{**r, "name": users.get(r["uid"], {}).get("name", "-")}
           for r in sorted(ctx.repo.find("ot_requests", {"status": "대기"}), key=lambda r: r["date"])]
    sc = scope_uids(ctx, actor) if actor else None           # 조직 관리자는 담당 직원 것만
    if sc is not None:
        pend, flagged, ots = ([x for x in xs if x["uid"] in sc] for xs in (pend, flagged, ots))
    return {"pending": [_admin_row(ctx, p, users) for p in pend], "flagged": [_admin_row(ctx, p, users) for p in flagged],
            "ot_requests": ots}


def review(ctx, admin, pid, ok: bool):
    p = ctx.repo.get("punches", pid)
    if not p:
        raise not_found()
    guard_uid(ctx, admin, p["uid"])
    if p["status"] == "반려":
        raise conflict("이미 반려된 기록입니다.")
    with ctx.repo.atomic():
        upd = {"reviewed": True, "by": admin["name"]}
        if not ok:
            upd["status"] = "반려"
        elif p["status"] == "확인대기":
            upd["status"] = "확정"
        p = ctx.repo.update("punches", pid, upd)
        u = ctx.repo.get("users", p["uid"])
        fl = ctx.repo.get("punch_flags", pid)
        record(ctx, admin, ("퇴근 정정 " if p.get("fix") else "근태 ") + ("확정" if ok else "반려"), u,
               f"{pr.KIND_NAME[p['kind']]} {parse_dt(p['t']).strftime('%m/%d %H:%M' if p.get('fix') else '%H:%M')}" + (" · " + ",".join(fl["tags"]) if fl else ""))
        _auto_settle(ctx, p["uid"])
    return _pub(ctx.repo.get("punches", pid))
