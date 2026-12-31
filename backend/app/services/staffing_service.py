"""
v5.7d 상주·비상주 프로젝트 인원 모집.
- 근무 형태(work): 상주(근무지) / 비상주(원격 가능 여부) / 미지정. 프로젝트 구분(kind)과는 다른 항목이다. 예전 프로젝트는 미지정.
- 필요 인원(needs): 역할·인원 수·기간·필요 투입율. 이미 투입된 인력을 역할별로 세어 부족 인원을 보여 준다. 저장해도 사람을 넣지 않는다.
- 사내 후보: 재직 중인 직원 중 이 프로젝트에 없는 사람. 그 기간에 다른(진행 중) 프로젝트에 들어간 투입율의 가장 높은 합을 빼서
  남은 투입율이 필요 투입율 이상이면 후보. 역할·기술로 거르지 않는다(역량 항목이 없다). 남은 투입율 숫자는 관리자(PM·소유자·전사 관리자)만 본다.
- 투입 확정: PM 이 확인 카드에서만 한다(confirm=False 는 미리보기만, 저장 안 함). 넣는 값은 기존 투입 인력과 같다(역할·투입율·시작·종료 + 등급·기준 월 투입금).
- 모집 건(pjt_recruits): 사내 후보로 못 채운 인원. 상태 모집 중 / 후보 검토 / 마감. 외부 게시·연락·자동 수집은 하지 않는다.
- 외부 후보: 모집 건 안의 목록일 뿐이다. 계정·방 초대·투입 인력·발주를 만들지 않는다. 이름·메모는 관리자만 본다.
- 참고 링크: 사람이 붙인 http(s) 주소·출처·확인한 날짜. 서버는 그 주소를 열지 않는다.
"""
from urllib.parse import urlparse

from app.audit import record
from app.domain.dates import is_date
from app.domain.perms import role_error
from app.errors import bad_request, conflict, forbidden, not_found, unprocessable
from app.services import project_service as P

MODES = ("상주", "비상주", "미지정")
R_STATUS = ("모집 중", "후보 검토", "마감")
C_STATUS = ("검토 전", "적합", "제외")
MAX_NEEDS, MAX_COUNT, MAX_CANDS, MAX_LINKS = 20, 20, 50, 10
EPS = 1e-9


# ---------- 공통 ----------
def work_of(p) -> dict:
    w = p.get("work") or {}
    mode = w.get("mode") if w.get("mode") in MODES else "미지정"
    return {"mode": mode, "site": (w.get("site") or "") if mode == "상주" else "", "remote": bool(w.get("remote")) if mode == "비상주" else None}


def work_text(w) -> str:
    if w["mode"] == "상주":
        return f"상주 · 근무지 {w['site']}" if w["site"] else "상주"
    if w["mode"] == "비상주":
        return "비상주 · " + ("원격 가능" if w["remote"] else "원격 불가(방문 근무)")
    return "미지정"


def clean_work(body: dict) -> dict:
    """등록·수정에서 받은 근무 형태를 고르고 검사한다. 상주는 근무지가 있어야 한다."""
    mode = (body.get("mode") or body.get("work_mode") or "미지정").strip()
    if mode not in MODES:
        raise bad_request("근무 형태는 상주·비상주·미지정 중에서 고르세요.")
    site = (body.get("site") if "site" in body else body.get("work_site") or "") or ""
    site = site.strip()[:60] if isinstance(site, str) else ""
    remote = body.get("remote") if "remote" in body else body.get("remote_ok")
    if mode == "상주" and not site:
        raise unprocessable("상주 프로젝트는 근무지를 적으세요(고객사와 따로 적습니다).", "work_site")
    return {"mode": mode, "site": site if mode == "상주" else "", "remote": bool(remote) if mode == "비상주" else None}


def can_manage(p, user) -> bool:
    """PM(소유자는 PM 권한) 또는 전사 관리자·소유자."""
    return user["role"] in P.GLOBAL or P.acting_role(p, user) == "PM"


def guard_manage(ctx, pid, user, what="이 작업") -> dict:
    p = P.guard_view(ctx, pid, user)
    if p.get("closed"):
        raise conflict("완료된 프로젝트는 읽기 전용입니다.", "project_closed")
    if not can_manage(p, user):
        raise forbidden(f"{what}은(는) PM과 소유자·전사 관리자만 할 수 있습니다.", "staff_perm")
    return p


def _span(p, r) -> tuple[str, str]:
    return r.get("from") or p["period"]["start"], r.get("to") or p["period"]["end"]


def _need(p, nid) -> dict:
    n = next((x for x in p.get("needs") or [] if x["id"] == nid), None)
    if not n:
        raise not_found("필요 인원 줄을 찾을 수 없습니다.")
    return n


def _key(s) -> str:
    return "".join(str(s or "").split()).lower()


# ---------- 근무 형태 ----------
def set_work(ctx, pid, user, body: dict) -> dict:
    p = guard_manage(ctx, pid, user, "근무 형태 변경")
    old, w = work_of(p), clean_work(body)
    ctx.repo.update("projects", pid, {"work": w})
    if old != w:
        record(ctx, user, "PJT 근무 형태 변경", P.target(p), f"{work_text(old)} → {work_text(w)}")
        P.sys(ctx, pid, f"근무 형태 변경 · {work_text(old)} → {work_text(w)}")
    return w


# ---------- 필요 인원 ----------
def clean_needs(p, rows) -> list:
    if not isinstance(rows, list) or len(rows) > MAX_NEEDS:
        raise bad_request(f"필요 인원은 {MAX_NEEDS}줄까지 넣을 수 있습니다.")
    old = {x["id"]: x for x in p.get("needs") or []}
    out, n = [], max([int(x["id"][1:]) for x in old.values() if x["id"][1:].isdigit()] or [0])
    for i, x in enumerate(rows, 1):
        role = (x.get("role") or "").strip() if isinstance(x.get("role"), str) else ""
        e = role_error(role)
        if e:
            raise unprocessable(f"{i}번째 줄: {e}", "need_invalid")
        if role == "PM":
            raise unprocessable(f"{i}번째 줄: PM은 한 명이라 필요 인원으로 모집하지 않습니다.", "need_invalid")
        cnt, rate = x.get("count"), x.get("rate")
        if not isinstance(cnt, int) or isinstance(cnt, bool) or not (1 <= cnt <= MAX_COUNT):
            raise unprocessable(f"{i}번째 줄: 인원 수는 1~{MAX_COUNT}명으로 적으세요.", "need_invalid")
        if not isinstance(rate, (int, float)) or isinstance(rate, bool) or not (0.05 <= rate <= 1):
            raise unprocessable(f"{i}번째 줄: 필요 투입율은 5~100% 사이로 적으세요.", "need_invalid")
        f, t = x.get("from") or p["period"]["start"], x.get("to") or p["period"]["end"]
        if not is_date(f) or not is_date(t) or t < f:
            raise unprocessable(f"{i}번째 줄: 기간(시작·종료)을 확인하세요.", "need_invalid")
        nid = x.get("id") if x.get("id") in old else None
        if not nid:
            n += 1
            nid = f"n{n}"
        out.append({"id": nid, "role": role, "count": cnt, "from": f, "to": t, "rate": round(float(rate), 2)})
    return out


def set_needs(ctx, pid, user, rows) -> list:
    p = guard_manage(ctx, pid, user, "필요 인원 저장")
    needs = clean_needs(p, rows)
    ctx.repo.update("projects", pid, {"needs": needs})
    record(ctx, user, "PJT 필요 인원 저장", P.target(p), " · ".join(f"{x['role']} {x['count']}명" for x in needs) or "없음")
    return needs


def need_rows(p) -> list:
    """필요 인원 + 역할별 투입 인원(이름 공백·대소문자 무시)을 앞 줄부터 채운 수 + 부족 인원."""
    have = {}
    for r in p["roster"]:
        have[_key(r["role"])] = have.get(_key(r["role"]), 0) + 1
    out = []
    for x in p.get("needs") or []:
        k = _key(x["role"])
        got = min(x["count"], have.get(k, 0))
        have[k] = have.get(k, 0) - got
        out.append({**x, "filled": got, "short": x["count"] - got})
    return out


# ---------- 사내 후보 ----------
def peak_load(ctx, uid, a: str, b: str, skip_pid: str) -> float:
    """a~b 사이에 다른 진행 중 프로젝트에 들어간 투입율의 가장 높은 합(겹치는 날 기준)."""
    spans = []
    for q in ctx.repo.find("projects"):
        if q["id"] == skip_pid or q.get("closed"):
            continue
        for r in q["roster"]:
            if r["uid"] != uid:
                continue
            f, t = _span(q, r)
            f, t = max(f, a), min(t, b)
            if f <= t:
                spans.append((f, t, float(r["rate"])))
    return max([sum(rt for f, t, rt in spans if f <= d <= t) for d, _, _ in spans] or [0.0])


def candidates(ctx, pid, nid, user) -> dict:
    p = P.guard_view(ctx, pid, user)
    n = _need(p, nid)
    from app.domain.regime import org_path
    from app.services.settings_service import load_cfg
    cfg, inside, show = load_cfg(ctx.repo), {r["uid"] for r in p["roster"]}, can_manage(p, user)
    rows = []
    for u in ctx.repo.find("users", order_by="name"):
        if u.get("status") != "active" or u["id"] in inside:
            continue
        free = round(1 - peak_load(ctx, u["id"], n["from"], n["to"], pid), 2)
        if free + EPS < n["rate"]:
            continue
        hr = u.get("hr") or {}
        rows.append({"uid": u["id"], "name": u["name"], "rank": hr.get("rank", ""), "org": org_path(cfg, hr.get("org")) or "소속 없음", "free": free})
    rows.sort(key=lambda x: (-x["free"], x["name"]))
    for i, x in enumerate(rows, 1):
        x["n"] = i
        if not show:
            x.pop("free")
    need = next(x for x in need_rows(p) if x["id"] == nid)
    return {"need": need, "rows": rows, "show_free": show, "can_assign": not p.get("closed") and P.acting_role(p, user) == "PM",
            "basis": "같은 기간 다른 진행 중 프로젝트 투입율의 최고 합을 뺀 남은 투입율 ≥ 필요 투입율 · 역할·기술로는 거르지 않음"}


def assign(ctx, pid, nid, user, uid: str, confirm: bool = False) -> dict:
    """확인 카드: confirm=False 는 넣을 값과 예상 인건비만 돌려준다(저장 안 함). confirm=True 일 때만 투입 인력에 넣는다."""
    p = P.guard_write(ctx, pid, user)
    if P.acting_role(p, user) != "PM":
        raise forbidden("투입 확정은 PM이 확인 카드에서 합니다.", "staff_perm")
    n = _need(p, nid)
    u = ctx.repo.get("users", uid)
    if not u or u.get("status") != "active":
        raise unprocessable("재직 중인 직원만 투입할 수 있습니다.", "not_active")
    if P.member(p, uid):
        raise conflict("이미 이 프로젝트의 투입 인력입니다.")
    free = round(1 - peak_load(ctx, uid, n["from"], n["to"], pid), 2)
    if free + EPS < n["rate"]:
        raise conflict(f"{u['name']}님은 그 기간 남은 투입율이 {round(free * 100)}%라 필요 투입율 {round(n['rate'] * 100)}%에 모자랍니다.", "no_capacity")
    from app.domain.labor import cost
    base = P.monthly_of(ctx, uid)
    row = {"uid": uid, "role": n["role"], "rate": n["rate"], "from": n["from"], "to": None if n["to"] == p["period"]["end"] else n["to"], **base}
    mm = n["rate"] * P.months_between(n["from"], n["to"])
    card = {"name": u["name"], "role": n["role"], "rate": n["rate"], "from": n["from"], "to": n["to"], "mm": round(mm, 2), "cost": cost(base["monthly"], mm),
            "grade": base["grade"], "monthly": base["monthly"], "work": work_text(work_of(p))}
    if not confirm:
        return {"saved": False, "card": card}
    ctx.repo.update("projects", pid, {"roster": p["roster"] + [row]})
    P.sys(ctx, pid, f"투입 인력 추가 · {u['name']} ({n['role']} {round(n['rate'] * 100)}%, {n['from']} ~ {n['to']}) · PM 확인")
    record(ctx, user, "PJT 투입 인력 추가", P.target(p), f"{u['name']} · {n['role']} {round(n['rate'] * 100)}% · {n['from']}~{n['to']} · 필요 인원 {nid}")
    return {"saved": True, "card": card}


# ---------- 모집 건 ----------
def _recruit(ctx, rid) -> dict:
    r = ctx.repo.get("pjt_recruits", rid)
    if not r:
        raise not_found("모집 건을 찾을 수 없습니다.")
    return r


def _guard_recruit(ctx, rid, user, write=True) -> tuple[dict, dict]:
    r = _recruit(ctx, rid)
    p = guard_manage(ctx, r["pid"], user, "모집 건 관리") if write else P.guard_view(ctx, r["pid"], user)
    return r, p


def recruit_view(r, manage: bool) -> dict:
    """관리자가 아니면 외부 후보 이름·메모를 빼고 상태별 수만 준다."""
    cands = r.get("cands") or []
    out = {k: r.get(k) for k in ("id", "pid", "need_id", "mode", "site", "remote", "role", "count", "from", "to", "rate", "status", "by", "t", "links")}
    out["cand_n"] = {s: sum(1 for c in cands if c["status"] == s) for s in C_STATUS}
    out["cands"] = cands if manage else None
    return out


def create_recruit(ctx, pid, user, nid: str, count=None) -> dict:
    p = guard_manage(ctx, pid, user, "모집 건 올리기")
    w = work_of(p)
    if w["mode"] == "미지정":
        raise unprocessable("모집 건에는 근무 형태(상주 또는 비상주)가 있어야 합니다. 먼저 근무 형태를 정하세요.", "work_unset")
    need = next((x for x in need_rows(p) if x["id"] == nid), None)
    if not need:
        raise not_found("필요 인원 줄을 찾을 수 없습니다.")
    if need["short"] < 1:
        raise unprocessable("이 줄은 부족 인원이 없습니다.", "no_shortage")
    if any(x["need_id"] == nid and x["status"] != "마감" for x in ctx.repo.find("pjt_recruits", where={"pid": pid})):
        raise conflict("이 필요 인원 줄로 올린 모집 건이 아직 마감되지 않았습니다.")
    cnt = need["short"] if count is None else count
    if not isinstance(cnt, int) or isinstance(cnt, bool) or not (1 <= cnt <= need["short"]):
        raise unprocessable(f"모집 인원은 1~{need['short']}명(부족 인원)으로 적으세요.", "recruit_invalid")
    r = ctx.repo.add("pjt_recruits", {"pid": pid, "need_id": nid, "mode": w["mode"], "site": w["site"], "remote": w["remote"], "role": need["role"],
                                      "count": cnt, "from": need["from"], "to": need["to"], "rate": need["rate"], "status": "모집 중",
                                      "by": user["id"], "t": P.now(ctx), "links": [], "cands": []}, prefix="rc_")
    P.sys(ctx, pid, f"인원 모집 · {need['role']} {cnt}명 ({work_text(w)}, {need['from']} ~ {need['to']}, {round(need['rate'] * 100)}%) · 사내 공지·외부 게시 없음")
    record(ctx, user, "PJT 인원 모집 등록", P.target(p), f"{need['role']} {cnt}명 · {work_text(w)}")
    return recruit_view(r, True)


def list_recruits(ctx, pid, user) -> list:
    p = P.guard_view(ctx, pid, user)
    m = can_manage(p, user)
    return [recruit_view(r, m) for r in ctx.repo.find("pjt_recruits", where={"pid": pid}, order_by="t", desc=True)]


def set_recruit_status(ctx, rid, user, status: str) -> dict:
    r, p = _guard_recruit(ctx, rid, user)
    if status not in R_STATUS:
        raise bad_request("모집 상태는 모집 중·후보 검토·마감 중에서 고르세요.")
    r = ctx.repo.update("pjt_recruits", rid, {"status": status})
    record(ctx, user, "PJT 모집 상태 변경", P.target(p), f"{r['role']} · {status}")
    return recruit_view(r, True)


def open_recruits(ctx, user) -> list:
    """모집 중·후보 검토 건 모아 보기: 소유자·전사 관리자는 전부, PM 은 자기가 PM 인 프로젝트만. 그 밖은 403."""
    glob = user["role"] in P.GLOBAL
    mine = {p["id"]: p for p in ctx.repo.find("projects") if not p.get("closed") and (glob or P.acting_role(p, user) == "PM")}
    if not glob and not mine:
        raise forbidden("모집 목록은 PM과 소유자·전사 관리자만 볼 수 있습니다.", "staff_perm")
    out = []
    for r in ctx.repo.find("pjt_recruits", order_by="t", desc=True):
        if r["pid"] in mine and r["status"] != "마감":
            p = mine[r["pid"]]
            out.append({**recruit_view(r, True), "code": p["code"], "title": P.title_of(p)})
    return out


# ---------- 외부 후보 ----------
def _clean_cand(body: dict, old: dict | None = None) -> dict:
    old = old or {}
    name = (body.get("name", old.get("name")) or "").strip()[:30]
    if not name:
        raise bad_request("외부 후보의 이름 또는 표시명을 적으세요.")
    role = (body.get("role", old.get("role")) or "").strip()[:20]
    f, t = body.get("avail_from", old.get("avail_from")) or "", body.get("avail_to", old.get("avail_to")) or ""
    if (f and not is_date(f)) or (t and not is_date(t)) or (f and t and t < f):
        raise bad_request("가능 기간(시작·종료)을 확인하세요.")
    onsite = body.get("onsite_ok", old.get("onsite_ok"))
    status = body.get("status", old.get("status") or "검토 전")
    if status not in C_STATUS:
        raise bad_request("후보 상태는 검토 전·적합·제외 중에서 고르세요.")
    return {"name": name, "role": role, "avail_from": f, "avail_to": t, "onsite_ok": None if onsite is None else bool(onsite),
            "memo": (body.get("memo", old.get("memo")) or "").strip()[:300], "status": status}


def add_cand(ctx, rid, user, body: dict) -> dict:
    r, p = _guard_recruit(ctx, rid, user)
    if r["status"] == "마감":
        raise conflict("마감된 모집 건에는 후보를 넣을 수 없습니다.")
    cands = r.get("cands") or []
    if len(cands) >= MAX_CANDS:
        raise unprocessable(f"외부 후보는 한 모집 건에 {MAX_CANDS}명까지 둘 수 있습니다.", "too_many")
    n = max([int(c["id"][1:]) for c in cands if c["id"][1:].isdigit()] or [0]) + 1
    c = {"id": f"c{n}", **_clean_cand(body), "by": user["id"], "t": P.now(ctx)}
    patch = {"cands": cands + [c]}
    if r["status"] == "모집 중":
        patch["status"] = "후보 검토"
    r = ctx.repo.update("pjt_recruits", rid, patch)
    record(ctx, user, "PJT 외부 후보 등록", P.target(p), f"{r['role']} 모집 · 외부 후보 1명(계정·방 초대 없음)")
    return recruit_view(r, True)


def update_cand(ctx, rid, cid, user, body: dict) -> dict:
    r, p = _guard_recruit(ctx, rid, user)
    cands = r.get("cands") or []
    i = next((i for i, c in enumerate(cands) if c["id"] == cid), None)
    if i is None:
        raise not_found("외부 후보를 찾을 수 없습니다.")
    cands = [*cands]
    cands[i] = {**cands[i], **_clean_cand(body, cands[i])}
    r = ctx.repo.update("pjt_recruits", rid, {"cands": cands})
    return recruit_view(r, True)


# ---------- 참고 링크 ----------
def add_link(ctx, rid, user, body: dict) -> dict:
    """사람이 확인한 외부 공고·자료 주소를 붙인다. 서버는 이 주소를 열거나 가져오지 않는다."""
    r, p = _guard_recruit(ctx, rid, user)
    url = (body.get("url") or "").strip()[:500]
    u = urlparse(url)
    if u.scheme not in ("http", "https") or not u.netloc:
        raise bad_request("링크는 http:// 또는 https:// 로 시작하는 주소를 넣으세요.")
    checked = body.get("checked") or ctx.clock.today()
    if not is_date(checked):
        raise bad_request("확인한 날짜 형식을 확인하세요.")
    links = r.get("links") or []
    if len(links) >= MAX_LINKS:
        raise unprocessable(f"참고 링크는 {MAX_LINKS}개까지 붙일 수 있습니다.", "too_many")
    n = max([int(x["id"][1:]) for x in links if x["id"][1:].isdigit()] or [0]) + 1
    links = links + [{"id": f"l{n}", "url": url, "src": (body.get("src") or u.netloc).strip()[:40], "checked": checked, "by": user["id"]}]
    return recruit_view(ctx.repo.update("pjt_recruits", rid, {"links": links}), True)


def del_link(ctx, rid, lid, user) -> dict:
    r, p = _guard_recruit(ctx, rid, user)
    links = [x for x in r.get("links") or [] if x["id"] != lid]
    return recruit_view(ctx.repo.update("pjt_recruits", rid, {"links": links}), True)


# ---------- 화면 한 번에 ----------
def staffing(ctx, pid, user) -> dict:
    p = P.guard_view(ctx, pid, user)
    m = can_manage(p, user)
    return {"work": work_of(p), "work_text": work_text(work_of(p)), "needs": need_rows(p), "manage": m and not p.get("closed"),
            "can_assign": not p.get("closed") and P.acting_role(p, user) == "PM", "recruits": list_recruits(ctx, pid, user)}
