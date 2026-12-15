"""가입 승인(필수 인사항목 검증)·반려·정지, 관리자 지정·해제(토큰 폐기), 인사정보 수정.
근무제는 '근로제도(regime)' 하나로 통일(프로토타입의 workType·기준 출퇴근 필드 폐기, 계획서 D-2 5번).
구현 시점: Phase 1
"""
from app.audit import record
from app.auth.roles import guard_uid, scope_uids
from app.auth.bootstrap import public_user
from app.domain.dates import is_date
from app.domain.regime import org_path
from app.services.settings_service import company_ranks, load_cfg
from app.errors import bad_request, conflict, forbidden, not_found, unprocessable

EMP_TYPES = ("정규직", "계약직", "파견", "인턴")
REQUIRED = {"empNo": "사번", "rank": "직급", "hire": "입사일", "org": "소속 조직", "site": "근무지"}


def clean_hr(ctx, hr: dict, uid: str) -> dict:
    hr = dict(hr or {})
    missing = [n for k, n in REQUIRED.items() if not str(hr.get(k) or "").strip()]
    if missing:
        raise bad_request("필수 항목을 채우세요: " + ", ".join(missing), "hr_missing")
    out = {k: str(hr[k]).strip() for k in REQUIRED}
    if not is_date(out["hire"]):
        raise bad_request("입사일 형식이 올바르지 않습니다.")
    org = ctx.repo.get("orgs", out["org"])
    if not org:
        raise bad_request("존재하지 않는 조직입니다.")
    out["dept"] = str(org.get("name") or "").strip()          # 부서는 소속 조직 이름. 따로 적지 않는다.
    ranks = company_ranks(ctx.repo)
    prev = ((ctx.repo.get("users", uid) or {}).get("hr") or {}).get("rank")
    if out["rank"] not in ranks and out["rank"] != str(prev or ""):
        raise bad_request("직급은 회사 기준에 등록된 값만 고를 수 있습니다.", "rank_unknown")
    if not ctx.repo.get("sites", out["site"]):
        raise bad_request("존재하지 않는 사업장입니다.")
    reg = hr.get("regime") or None
    if reg and not ctx.repo.get("regimes", reg):
        raise bad_request("존재하지 않는 근로제도입니다.")
    out["regime"] = reg
    rs = str(hr.get("rankSince") or "").strip()                 # 현 직급 발령일(비우면 입사일로 본다)
    if rs and (not is_date(rs) or rs < out["hire"]):
        raise bad_request("현 직급 발령일은 입사일 이후 날짜여야 합니다.")
    out["rankSince"] = rs
    out["type"] = hr.get("type") or "정규직"
    if out["type"] not in EMP_TYPES:
        raise bad_request("고용형태가 올바르지 않습니다.")
    try:
        out["wage"] = float(hr.get("wage") or 0)
        out["leave"] = float(hr.get("leave") if hr.get("leave") not in (None, "") else 0)   # 기초 이월 연차(시스템 도입 시 잔여)
    except (TypeError, ValueError):
        raise bad_request("시급·연차 값이 올바르지 않습니다.")
    if out["wage"] < 0 or out["leave"] < 0:
        raise bad_request("시급·연차는 0 이상이어야 합니다.")
    if any(u["hr"].get("empNo") == out["empNo"] and u["id"] != uid for u in ctx.repo.find("users")):
        raise conflict("이미 사용 중인 사번입니다.")
    return out


def list_users(ctx, status=None, actor=None):
    where = {"status": status} if status else None
    cfg = load_cfg(ctx.repo)
    out, sc = [], (scope_uids(ctx, actor) if actor else None)
    for u in sorted(ctx.repo.find("users", where), key=lambda x: x.get("requested_at", "")):
        if sc is not None and u["id"] not in sc:
            continue
        p = public_user(u)
        p["org_path"] = org_path(cfg, u["hr"]["org"]) if u["hr"].get("org") else ""
        if u["status"] in ("active", "suspended") and u["hr"].get("org"):
            p["detail"] = _detail(ctx, cfg, u)
        out.append(p)
    return out


def _detail(ctx, cfg, u) -> dict:
    """직원 목록에 함께 보여 줄 계산값: 적용 근로제도(출처)·근무지 이름·재직 기간·올해 배정 연차·잔여·내년 배정 예정."""
    from app.domain import annual_leave as al
    from app.domain.dates import add_years
    from app.domain.regime import regime_of, regime_source, site_of
    from app.services import leave_accrual_service as acc
    hr, today = u["hr"], ctx.clock.today()
    rg, site = regime_of(cfg, hr), site_of(cfg, hr)
    out = {"regime": rg["name"], "regime_type": rg["type"], "regime_source": regime_source(cfg, hr), "site": site["name"] if site else "-"}
    hire = hr.get("hire")
    if not hire:
        return out
    years = al.full_years(hire, today)
    anniv = add_years(hire, years)
    months = (int(today[:4]) - int(anniv[:4])) * 12 + int(today[5:7]) - int(anniv[5:7]) - (int(today[8:10]) < int(anniv[8:10]))
    out["tenure"] = {"years": years, "months": max(0, months)}
    rs = hr.get("rankSince") or hire
    ry = al.full_years(rs, today)
    ra = add_years(rs, ry)
    rm = (int(today[:4]) - int(ra[:4])) * 12 + int(today[5:7]) - int(ra[5:7]) - (int(today[8:10]) < int(ra[8:10]))
    out["rank_tenure"] = {"years": ry, "months": max(0, rm), "since": rs, "assumed": not hr.get("rankSince")}
    r = acc.rules(ctx)
    if u["status"] == "active":
        acc.ensure_accrued(ctx, u)
    ev = acc.events(ctx, u["id"])
    y = today[:4]
    out["this_year"] = round(sum(e["days"] for e in ev if e["kind"] == "grant" and e["date"][:4] == y), 2)
    out["balance"] = al.balance(ev, today, r["carryYears"])
    nxt = [c for c in al.candidates(hire, f"{int(y) + 1}-12-31", r) if c["date"][:4] == str(int(y) + 1)]
    out["next_year"] = {"annual": sum(c["days"] for c in nxt if c["kind"] == "annual"),
                        "monthly": sum(1 for c in nxt if c["kind"] == "monthly"),
                        "items": [{"date": c["date"], "days": c["days"], "kind": c["kind"], "label": c["label"]} for c in nxt[:12]]}
    up = al.upcoming(hire, today, r)
    out["next"] = {"date": up["date"], "days": up["days"], "kind": up["kind"], "label": up["label"]} if up else None
    return out


def _get(ctx, uid):
    u = ctx.repo.get("users", uid)
    if not u:
        raise not_found("사용자를 찾을 수 없습니다.")
    return u


def _clean_name(name, current):
    """표시 이름(실명). None 이면 바꾸지 않는다. Google 계정 이름 대신 관리자가 본명을 적는다."""
    if name is None:
        return current
    name = " ".join(str(name).split())
    if not name or len(name) > 40:
        raise bad_request("이름(실명)을 입력하세요(40자 이하).", "name_invalid")
    return name


def approve(ctx, actor, uid, hr, name=None):
    u = _get(ctx, uid)
    if u["status"] != "pending":
        raise conflict("승인 대기 상태가 아닙니다.")
    hr = clean_hr(ctx, hr, uid)
    new_name = _clean_name(name, u["name"])
    with ctx.repo.atomic():
        u0 = u
        u = ctx.repo.update("users", uid, {"hr": hr, "name": new_name, "status": "active", "role": "member", "approved_by": actor["name"],
                                           "tv": u.get("tv", 0) + 1})
        record(ctx, actor, "가입 승인", u, f"{hr['dept']} {hr['rank']}" + (f" · 이름 {u0['name']} → {new_name}" if new_name != u0["name"] else ""))
    return public_user(u)


def create_user(ctx, actor, name, email, hr):
    """관리자가 직원을 직접 등록한다(바로 활성). 같은 이메일로 처음 로그인하면 이 계정으로 연결된다."""
    import re
    name, email = str(name or "").strip(), str(email or "").strip().lower()
    if not name or len(name) > 40:
        raise bad_request("이름을 입력하세요(40자 이하).")
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise bad_request("이메일 형식이 올바르지 않습니다.")
    if ctx.repo.find("users", {"email": email}):
        raise conflict("이미 등록된 이메일입니다.")
    uid = ctx.repo.new_id("users", email=email)
    hr = clean_hr(ctx, hr, uid)
    with ctx.repo.atomic():
        u = ctx.repo.put("users", uid, {"name": name, "email": email, "status": "active", "role": "member", "hr": hr,
                                        "requested_at": ctx.clock.now().isoformat(), "approved_by": actor["name"], "tv": 0})
        record(ctx, actor, "직원 등록", u, f"{hr['dept']} {hr['rank']}")
    return public_user(u)


def reject(ctx, actor, uid, reason):
    u = _get(ctx, uid)
    if u["status"] != "pending":
        raise conflict("승인 대기 상태가 아닙니다.")
    reason = (reason or "").strip()
    if len(reason) < 2:
        raise bad_request("반려 사유를 입력하세요.")
    u = ctx.repo.update("users", uid, {"status": "rejected", "reason": reason})
    record(ctx, actor, "가입 반려", u, reason)
    return public_user(u)


def update_hr(ctx, actor, uid, hr, name=None):
    u = _get(ctx, uid)
    if u["status"] not in ("active", "suspended"):
        raise conflict("승인된 직원만 수정할 수 있습니다.")
    hr = clean_hr(ctx, hr, uid)
    old = u.get("hr") or {}
    if old.get("rank") and hr["rank"] != old["rank"] and hr.get("rankSince") in ("", old.get("rankSince", "")):
        hr["rankSince"] = ctx.clock.today()                     # 직급이 바뀌었는데 발령일을 안 주면 오늘로 기록
    new_name = _clean_name(name, u["name"])
    with ctx.repo.atomic():
        if new_name != u["name"]:
            record(ctx, actor, "이름 변경", u, f"{u['name']} → {new_name}")
        u = ctx.repo.update("users", uid, {"hr": hr, "name": new_name})
        record(ctx, actor, "인사정보 수정", u, f"{hr['dept']} {hr['rank']}")
    return public_user(u)


def suspend(ctx, actor, uid, on: bool):
    u = _get(ctx, uid)
    if u["role"] == "owner" or u["id"] == actor["id"]:
        raise forbidden("소유자와 본인은 정지할 수 없습니다.")
    if on and u["status"] != "active":
        raise conflict("활성 상태가 아닙니다.")
    if not on and u["status"] != "suspended":
        raise conflict("정지 상태가 아닙니다.")
    u = ctx.repo.update("users", uid, {"status": "suspended" if on else "active", "tv": u.get("tv", 0) + 1})
    record(ctx, actor, "퇴사·정지" if on else "정지 해제", u, "세션 토큰 폐기" if on else "")
    return public_user(u)


def grant_admin(ctx, actor, uid, on: bool, level: str = "admin", orgs: list | None = None):
    """관리자 지정·해제. level='admin' 은 전사 관리자, level='org' 는 조직 관리자(orgs = 담당 본부·팀·파트 id, 하위 조직 포함)."""
    u = _get(ctx, uid)
    if u["status"] != "active":
        raise unprocessable("활성 직원만 지정할 수 있습니다.")
    if u["role"] == "owner":
        raise forbidden("소유자의 권한은 변경할 수 없습니다(마지막 소유자 보호).")
    scope = []
    if not on:
        role = "member"
    elif level == "org":
        role = "org_admin"
        known = {o["id"] for o in load_cfg(ctx.repo)["orgs"]}
        scope = sorted({str(o) for o in (orgs or [])})
        if not scope:
            raise bad_request("담당 조직(본부·팀·파트)을 한 곳 이상 선택하세요.")
        if any(o not in known for o in scope):
            raise bad_request("존재하지 않는 조직이 포함되어 있습니다.")
    elif level == "admin":
        role = "admin"
    else:
        raise bad_request("관리자 구분이 올바르지 않습니다.")
    if u["role"] == role and sorted(u.get("scope") or []) == scope:
        return public_user(u)
    upd = {"role": role, "scope": scope}
    if u["role"] != role:
        upd["tv"] = u.get("tv", 0) + 1                      # 권한 종류가 바뀌면 기존 로그인 무효화
    u = ctx.repo.update("users", uid, upd)
    what = "관리자 해제" if not on else ("조직 관리자 지정" if role == "org_admin" else "전사 관리자 지정")
    paths = ", ".join(org_path(load_cfg(ctx.repo), o) for o in scope)
    record(ctx, actor, what, u, (paths + " · " if paths else "") + ("토큰 폐기(revoke)" if "tv" in upd else "담당 조직 변경"))
    return public_user(u)
