"""사업장·조직·근로제도·초과 규칙·공휴일·최저시급 관리. 변경마다 감사 로그.
쓰기 권한: 소유자(공휴일은 관리자도). 조회: 관리자·소유자 (라우터에서 선언)
구현 시점: Phase 2~3
"""
from app.audit import record
from app.domain.dates import is_date, is_time, tmin
from app.domain.regime import ORG_KINDS, chain, org_of, org_path, org_tree_order
from app.errors import bad_request, conflict, not_found, unprocessable

REG_TYPES = ("fixed", "flex", "field", "free")


def _fill_kinds(orgs: list) -> None:
    """구분(kind)이 없는 예전 데이터는 깊이로 추정(0=본부, 1=팀, 2=파트)."""
    by = {o["id"]: o for o in orgs}
    for o in orgs:
        if not o.get("kind"):
            d, p, g = 0, o.get("parent"), 0
            while p and p in by and g < 10:
                d, p, g = d + 1, by[p].get("parent"), g + 1
            o["kind"] = ORG_KINDS[min(d, 2)]


def ensure_org_kinds(repo) -> None:
    orgs = repo.find("orgs")
    before = {o["id"]: o.get("kind") for o in orgs}
    _fill_kinds(orgs)
    for o in orgs:
        if not before[o["id"]]:
            repo.update("orgs", o["id"], {"kind": o["kind"]})


def labor_cfg(repo) -> dict:
    """PJT 인건비 기준(직급 등급별 기준 월 투입금). 저장된 값이 없으면 기본값."""
    from app.domain.labor import DEFAULT
    import copy
    return repo.get("rules", "labor") or copy.deepcopy(DEFAULT)


def update_labor(ctx, actor, f: dict) -> dict:
    from app.domain.labor import validate
    try:
        v = validate(f)
    except ValueError as e:
        raise bad_request(str(e))
    old = labor_cfg(ctx.repo)
    ctx.repo.put("rules", "labor", v)
    changes = [f"{g['name']} {o['monthly']:,}→{g['monthly']:,}" for g, o in zip(v["grades"], old["grades"]) if g["monthly"] != o["monthly"]]
    record(ctx, actor, "PJT 인건비 기준 수정", None, ", ".join(changes) or "직급 구성 변경")
    return v


PJT_KINDS_DEFAULT = ["제안", "CRM", "구축", "유지보수", "생산"]
KIND_MAX, KINDS_MAX = 12, 30
RANK_MAX, RANKS_MAX = 20, 40


def default_ranks() -> list[str]:
    """회사 직급 기본값. PJT 인건비 등급에 들어 있는 직급을 등급 순서대로 펼친다."""
    from app.domain.labor import DEFAULT
    out = []
    for g in DEFAULT["grades"]:
        for r in g["ranks"]:
            if r not in out:
                out.append(r)
    return out


def company_ranks(repo) -> list[str]:
    """회사 기준 직급 목록. 저장된 값이 없으면 기본값."""
    v = repo.get("rules", "ranks")
    return list(v["ranks"]) if v and isinstance(v.get("ranks"), list) and v["ranks"] else default_ranks()


def update_ranks(ctx, actor, f: dict) -> dict:
    raw = f.get("ranks")
    if not isinstance(raw, list):
        raise bad_request("직급 목록 형식이 올바르지 않습니다.")
    ranks = []
    for r in raw:
        r = str(r or "").strip()
        if not r:
            continue
        if len(r) > RANK_MAX:
            raise bad_request(f"직급 이름은 {RANK_MAX}자까지 입력할 수 있습니다: {r}")
        if r in ranks:
            raise bad_request(f"같은 직급이 두 번 있습니다: {r}")
        ranks.append(r)
    if not ranks:
        raise bad_request("직급을 한 개 이상 두세요.")
    if len(ranks) > RANKS_MAX:
        raise bad_request(f"직급은 {RANKS_MAX}개까지 둘 수 있습니다.")
    old = company_ranks(ctx.repo)
    ctx.repo.put("rules", "ranks", {"ranks": ranks})
    add, gone = [r for r in ranks if r not in old], [r for r in old if r not in ranks]
    note = ", ".join([*(f"+{r}" for r in add), *(f"-{r}" for r in gone)]) or "순서 변경"
    record(ctx, actor, "회사 직급 수정", None, note)
    return {"ranks": ranks}


def pjt_kinds(repo) -> list[str]:
    """PJT 구분 목록(v4.56): 관리자가 회사에 맞게 정한다. 저장된 값이 없으면 기본값."""
    v = repo.get("rules", "pjt_kinds")
    return list(v["kinds"]) if v and isinstance(v.get("kinds"), list) else list(PJT_KINDS_DEFAULT)


def update_pjt_kinds(ctx, actor, f: dict) -> dict:
    raw = f.get("kinds")
    if not isinstance(raw, list):
        raise bad_request("구분 목록 형식이 올바르지 않습니다.")
    kinds = []
    for k in raw:
        k = str(k or "").strip()
        if not k:
            continue
        if len(k) > KIND_MAX:
            raise bad_request(f"구분 이름은 {KIND_MAX}자까지 입력할 수 있습니다: {k}")
        if any(c in k for c in "[]"):
            raise bad_request("구분 이름에 대괄호([ ])는 쓸 수 없습니다.")
        if k in kinds:
            raise bad_request(f"같은 구분이 두 번 있습니다: {k}")
        kinds.append(k)
    if not kinds:
        raise bad_request("구분을 한 개 이상 두세요.")
    if len(kinds) > KINDS_MAX:
        raise bad_request(f"구분은 {KINDS_MAX}개까지 둘 수 있습니다.")
    old = pjt_kinds(ctx.repo)
    ctx.repo.put("rules", "pjt_kinds", {"kinds": kinds})
    add, gone = [k for k in kinds if k not in old], [k for k in old if k not in kinds]
    note = ", ".join([*(f"+{k}" for k in add), *(f"-{k}" for k in gone)]) or "순서 변경"
    record(ctx, actor, "PJT 구분 수정", None, note)
    return {"kinds": kinds}


def load_cfg(repo) -> dict:
    cfg = {
        "orgs": repo.find("orgs"), "regimes": repo.find("regimes"), "sites": repo.find("sites"),
        "clients": repo.find("clients"),
        "ot": repo.get("rules", "ot"), "holidays": sorted(h["d"] for h in repo.find("holidays")),
    }
    _fill_kinds(cfg["orgs"])
    return cfg


def all_settings(ctx) -> dict:
    cfg = load_cfg(ctx.repo)
    cfg["labor"] = labor_cfg(ctx.repo)
    cfg["pjt_kinds"] = pjt_kinds(ctx.repo)
    cfg["ranks"] = company_ranks(ctx.repo)
    users = [u for u in ctx.repo.find("users") if u["status"] == "active"]
    for s in cfg["sites"]:
        s["assigned"] = sum(1 for u in users if u["hr"].get("site") == s["id"])
    ordered = org_tree_order(cfg["orgs"])
    today = ctx.clock.today()
    present = {p["uid"] for p in ctx.repo.find("punches") if p["t"][:10] == today and p["status"] != "반려" and p["kind"] in ("in", "dirIn", "field")}
    person = lambda u: {"id": u["id"], "name": u["name"], "rank": u["hr"].get("rank", ""), "present": u["id"] in present}
    by_id = {u["id"]: u for u in users}
    for o, depth in ordered:
        o["depth"] = depth
        o["path"] = org_path(cfg, o["id"])
        own = [u for u in users if u["hr"].get("org") == o["id"]]
        o["members"] = [u["name"] for u in own]
        o["members_info"] = [person(u) for u in own]
        o["children"] = sum(1 for x in cfg["orgs"] if x.get("parent") == o["id"])
        h = by_id.get(o.get("head"))
        o["head_info"] = person(h) if h else None
    # 하위 조직까지 합친 인원·오늘 출근 현황(조직도 카드의 "N명 · 출근 · 기록 없음")
    for o, _ in ordered:
        ids = {u["id"] for u in users if any(c["id"] == o["id"] for c in chain(cfg, u["hr"].get("org")))}
        o["stat"] = {"total": len(ids), "present": len(ids & present), "none": len(ids - present)}
    cfg["orgs"] = [o for o, _ in ordered]
    cfg["execs"] = [person(u) for u in users if u["role"] == "owner"]                   # 조직도 맨 위(경영진)
    cfg["people"] = [{"id": u["id"], "name": u["name"], "rank": u["hr"].get("rank", "")} for u in users]
    cfg["holidays"] = sorted(ctx.repo.find("holidays"), key=lambda h: h["d"])
    return cfg


# ---- 사업장 ----
def _site_fields(f: dict, partial=False) -> dict:
    out = {}
    if "name" in f or not partial:
        n = str(f.get("name", "")).strip()
        if not n:
            raise bad_request("사업장명을 입력하세요.")
        out["name"] = n
    if "addr" in f:
        out["addr"] = str(f.get("addr") or "").strip()[:200]
    for k in ("lat", "lng"):
        if k in f or not partial:
            try:
                out[k] = float(f[k])
            except (KeyError, TypeError, ValueError):
                raise bad_request(f"{k} 값이 올바르지 않습니다.")
    if "lat" in out and not -90 <= out["lat"] <= 90:
        raise bad_request("위도 범위가 올바르지 않습니다.")
    if "lng" in out and not -180 <= out["lng"] <= 180:
        raise bad_request("경도 범위가 올바르지 않습니다.")
    if "r" in f or not partial:
        try:
            out["r"] = int(f["r"])
        except (KeyError, TypeError, ValueError):
            raise bad_request("반경 값이 올바르지 않습니다.")
        if out["r"] < 30:
            raise unprocessable("반경은 30m 이상이어야 합니다.")
        if out["r"] > 5000:
            raise unprocessable("반경은 5000m 이하여야 합니다.")
    return out


def create_site(ctx, actor, f):
    d = _site_fields(f)
    if any(s["name"] == d["name"] for s in ctx.repo.find("sites")):
        raise conflict("같은 이름의 사업장이 있습니다.")
    s = ctx.repo.add("sites", d, prefix="s_")
    record(ctx, actor, "사업장 추가", None, d["name"])
    return s


def update_site(ctx, actor, sid, f):
    if not ctx.repo.get("sites", sid):
        raise not_found()
    d = _site_fields(f, partial=True)
    if "name" in d and any(s["name"] == d["name"] and s["id"] != sid for s in ctx.repo.find("sites")):
        raise conflict("같은 이름의 사업장이 있습니다.")
    s = ctx.repo.update("sites", sid, d)
    record(ctx, actor, "사업장 수정", None, f"{s['name']} {','.join(d)}")
    return s


def delete_site(ctx, actor, sid):
    s = ctx.repo.get("sites", sid)
    if not s:
        raise not_found()
    if len(ctx.repo.find("sites")) < 2:
        raise unprocessable("사업장은 최소 1곳이 필요합니다.")
    if any(u["hr"].get("site") == sid for u in ctx.repo.find("users") if u["status"] in ("active", "suspended", "pending")):
        raise conflict("직원이 배정된 사업장은 삭제할 수 없습니다.")
    ctx.repo.delete("sites", sid)
    record(ctx, actor, "사업장 삭제", None, s["name"])


# ---- 조직 (본부 / 팀 / 파트) ----
# 상위 규칙: 본부는 최상위, 팀은 본부 아래, 파트는 본부 또는 팀 아래 → 본부-팀-파트, 본부-팀, 본부-파트, 본부 단독 모두 가능
PARENT_KINDS = {"본부": (), "팀": ("본부",), "파트": ("본부", "팀")}


def _check_parent(cfg, kind, parent_id, self_id=None):
    if kind == "본부":
        if parent_id:
            raise unprocessable("본부는 상위 조직을 둘 수 없습니다.", "org_parent")
        return
    if not parent_id:
        raise unprocessable(f"{kind}은(는) 상위 조직(" + "·".join(PARENT_KINDS[kind]) + ")이 필요합니다.", "org_parent")
    p = org_of(cfg, parent_id)
    if not p:
        raise bad_request("존재하지 않는 상위 조직입니다.")
    if p["kind"] not in PARENT_KINDS[kind]:
        raise unprocessable(f"{kind}의 상위 조직은 " + "·".join(PARENT_KINDS[kind]) + "이어야 합니다.", "org_parent")
    g, x = 0, p
    while x and g < 20:          # 순환 방지
        if self_id and x["id"] == self_id:
            raise unprocessable("자기 하위 조직 아래로 옮길 수 없습니다.", "org_parent")
        x, g = org_of(cfg, x.get("parent")) if x.get("parent") else None, g + 1


def _org_name(f, cfg, parent_id, self_id=None):
    n = str(f.get("name", "")).strip()
    if not n:
        raise bad_request("조직 이름을 입력하세요.")
    if any(o["name"] == n and (o.get("parent") or None) == (parent_id or None) and o["id"] != self_id for o in cfg["orgs"]):
        raise conflict("같은 상위 조직 아래에 같은 이름이 있습니다.")
    return n


def _check_head(ctx, uid):
    """조직장(본부장·팀장·파트장): 활성 직원 한 명 또는 미지정(None)."""
    uid = uid or None
    if uid and not any(u["id"] == uid and u["status"] == "active" for u in ctx.repo.find("users")):
        raise bad_request("조직장은 활성 직원이어야 합니다.")
    return uid


def create_org(ctx, actor, f: dict):
    cfg = load_cfg(ctx.repo)
    kind = f.get("kind")
    if kind not in ORG_KINDS:
        raise bad_request("구분은 본부·팀·파트 중 하나입니다.")
    parent = f.get("parent") or None
    _check_parent(cfg, kind, parent)
    name = _org_name(f, cfg, parent)
    head = _check_head(ctx, f.get("head"))
    o = ctx.repo.add("orgs", {"name": name, "kind": kind, "parent": parent, "regime": None, "pay": None, "head": head}, prefix="o_")
    record(ctx, actor, "조직 추가", None, f"{kind} {name}")
    return o


def update_org(ctx, actor, oid, f: dict):
    cfg = load_cfg(ctx.repo)
    o = org_of(cfg, oid)
    if not o:
        raise not_found()
    upd = {}
    if "parent" in f:
        parent = f["parent"] or None
        _check_parent(cfg, o["kind"], parent, oid)
        upd["parent"] = parent
    if "name" in f:
        upd["name"] = _org_name(f, cfg, upd.get("parent", o.get("parent")), oid)
    if "regime" in f:
        r = f["regime"] or None
        if r and not ctx.repo.get("regimes", r):
            raise bad_request("존재하지 않는 근로제도입니다.")
        upd["regime"] = r
    if "head" in f:
        upd["head"] = _check_head(ctx, f["head"])
    if "pay" in f:
        p = f["pay"] or None
        if p not in (None, "comp", "pay"):
            raise bad_request("초과 처리 값이 올바르지 않습니다.")
        upd["pay"] = p
    if not o.get("kind") or "kind" not in ctx.repo.get("orgs", oid):
        upd["kind"] = o["kind"]
    o = ctx.repo.update("orgs", oid, upd)
    record(ctx, actor, "조직 설정 변경", None, f"{o['name']} {','.join(k for k in upd if k != 'kind')}")
    return o


def delete_org(ctx, actor, oid):
    cfg = load_cfg(ctx.repo)
    o = org_of(cfg, oid)
    if not o:
        raise not_found()
    if any(x.get("parent") == oid for x in cfg["orgs"]):
        raise conflict("하위 조직이 있는 조직은 삭제할 수 없습니다.")
    if any(u["hr"].get("org") == oid for u in ctx.repo.find("users")):
        raise conflict("소속 직원이 있는 조직은 삭제할 수 없습니다.")
    ctx.repo.delete("orgs", oid)
    record(ctx, actor, "조직 삭제", None, f"{o['kind']} {o['name']}")


# ---- 거래처(외근지) ----
def _client_fields(f: dict, partial=False) -> dict:
    out = {}
    if "name" in f or not partial:
        n = str(f.get("name", "")).strip()
        if not n:
            raise bad_request("거래처명을 입력하세요.")
        out["name"] = n
    for k in ("lat", "lng"):
        if k in f or not partial:
            try:
                out[k] = float(f[k])
            except (KeyError, TypeError, ValueError):
                raise bad_request(f"{k} 값이 올바르지 않습니다.")
    if "lat" in out and not -90 <= out["lat"] <= 90:
        raise bad_request("위도 범위가 올바르지 않습니다.")
    if "lng" in out and not -180 <= out["lng"] <= 180:
        raise bad_request("경도 범위가 올바르지 않습니다.")
    if "r" in f or not partial:
        try:
            out["r"] = int(f.get("r", 200))
        except (TypeError, ValueError):
            raise bad_request("반경 값이 올바르지 않습니다.")
        if not 30 <= out["r"] <= 5000:
            raise unprocessable("반경은 30m 이상 5000m 이하여야 합니다.")
    if "addr" in f:
        out["addr"] = str(f.get("addr") or "").strip()[:200]
    if "active" in f:
        out["active"] = bool(f["active"])
    return out


def create_client(ctx, actor, f: dict):
    d = _client_fields(f)
    d.setdefault("active", True)
    if any(c["name"] == d["name"] for c in ctx.repo.find("clients")):
        raise conflict("같은 이름의 거래처가 있습니다.")
    c = ctx.repo.add("clients", d, prefix="c_")
    record(ctx, actor, "거래처 추가", None, d["name"])
    return c


def update_client(ctx, actor, cid, f: dict):
    if not ctx.repo.get("clients", cid):
        raise not_found()
    d = _client_fields(f, partial=True)
    if "name" in d and any(c["name"] == d["name"] and c["id"] != cid for c in ctx.repo.find("clients")):
        raise conflict("같은 이름의 거래처가 있습니다.")
    c = ctx.repo.update("clients", cid, d)
    record(ctx, actor, "거래처 수정", None, f"{c['name']} {','.join(d)}")
    return c


def delete_client(ctx, actor, cid):
    c = ctx.repo.get("clients", cid)
    if not c:
        raise not_found()
    ctx.repo.delete("clients", cid)
    record(ctx, actor, "거래처 삭제", None, c["name"])


# ---- 근로제도 ----
FREE_BRK = (30, 60, 90, 120)            # 외근·자율 근무의 휴게시간 선택지(분)
def update_regime(ctx, actor, rid, f: dict):
    r = ctx.repo.get("regimes", rid)
    if not r:
        raise not_found()
    upd = {}
    if "name" in f:
        if not str(f["name"]).strip():
            raise bad_request("이름을 입력하세요.")
        upd["name"] = str(f["name"]).strip()
    if "type" in f:
        if f["type"] not in REG_TYPES:
            raise bad_request("유형이 올바르지 않습니다.")
        upd["type"] = f["type"]
    for k in ("start", "end", "brkAt"):
        if k in f:
            if not is_time(f[k]) or tmin(f[k]) % 15:
                raise bad_request("시각은 15분 단위(00·15·30·45분)로 입력하세요.")
            upd[k] = f[k]
    if "brk" in f:
        try:
            v = int(f["brk"])
        except (TypeError, ValueError):
            v = -1
        if not 0 <= v <= 240:
            raise bad_request("휴게시간은 0~240분이어야 합니다.")
        upd["brk"] = v
    new = {**r, **upd}
    if new["type"] in ("field", "free"):
        # 외근·자율: 휴게는 30·60·90·120분 중 택1(시작 시각 없음 = 자율 휴게)
        if "brk" not in f and int(new.get("brk") or 0) not in FREE_BRK:
            upd["brk"] = 60
        elif "brk" in f and upd["brk"] not in FREE_BRK:
            raise bad_request("외근·자율 근무의 휴게시간은 30·60·90·120분 중에서 고르세요.")
        new = {**r, **upd}
    if new["type"] == "free":
        # 자율 근무: 출근·퇴근·휴게 시각이 의미 없다. 주간 근무시간만 입력한다(1 이상 52 미만).
        try:
            t = float(f["target"]) if "target" in f else float(new.get("target") or 40)
        except (TypeError, ValueError):
            raise bad_request("주간 근무시간 값이 올바르지 않습니다.")
        if not 1 <= t < 52:
            raise unprocessable("주간 근무시간은 1시간 이상 52시간 미만이어야 합니다(주 52시간 설정 불가).")
        upd.update(target=round(t, 2), start="00:00", end="24:00", brkAt="12:00")
        span = t
    else:
        if new["type"] == "field":
            # 외근직: 시작~끝은 GPS 인정 시간대일 뿐이고, 1일 근무시간은 기준 직군(일반 근무)과 같다
            if new["start"] >= new["end"]:
                raise unprocessable("GPS 인정 시간대의 시작은 끝보다 빨라야 합니다.")
            span = (tmin(new["end"]) - tmin(new["start"]) - int(new["brk"])) * 5 / 60
            if span >= 52:                                    # (인정 끝 - 인정 시작 - 휴게) × 5 가 52시간 이상이면 설정 불가
                raise unprocessable(f"외근 설정시간이 주 {span:g}시간((끝-시작-휴게)×5)으로 52시간 이상이라 저장할 수 없습니다. 시간대나 휴게를 조정하세요.", "over_52")
            from app.domain.regime import base_regime
            upd["target"] = float(base_regime(load_cfg(ctx.repo)).get("target") or 40)
            before = dict(r)
            r = ctx.repo.update("regimes", rid, upd)
            LAB = {"name": "이름", "type": "유형", "start": "인정 시작", "end": "인정 끝", "brk": "휴게(분)", "brkAt": "휴게 시작", "target": "주간 근무(h)"}
            changed = [f"{LAB.get(k, k)} {before.get(k)}→{v}" for k, v in upd.items() if before.get(k) != v]
            record(ctx, actor, "근로제도 수정", None, f"{r['name']}: " + (", ".join(changed) or "변경 없음"))
            return r
        if r["type"] == "free" and "start" not in f and "end" not in f:       # 자율 → 다른 제도로 바꿀 때 기본 시각
            upd.update(start="09:00", end="18:00", brk=60 if "brk" not in f else upd["brk"])
            new = {**r, **upd}
        if new["start"] >= new["end"]:
            raise unprocessable("출근 시각은 퇴근 시각보다 빨라야 합니다." if new["type"] != "field" else "GPS 인정 시간대의 시작은 끝보다 빨라야 합니다.")
        # 주간 근무시간은 입력값이 아니라 (퇴근-출근-휴게) × 평일 5일(외근직은 인정 시간대)로 자동 계산. 52시간을 넘으면 저장 불가
        span = (tmin(new["end"]) - tmin(new["start"]) - int(new.get("brk") or 0)) * 5 / 60
        if span <= 0:
            raise unprocessable("휴게시간이 근무 시간보다 깁니다. 시간을 조정하세요.")
        upd["target"] = round(span, 2)
    if span >= 52 and new["type"] != "free":        # 주 52시간 이상 설정 불가(자율과 같은 기준)
        raise unprocessable(f"총 주간 근무시간(퇴근-출근-휴게 × 평일)이 {span:g}시간으로 52시간 이상입니다. 시간을 조정하세요."
                            if new["type"] != "field" else f"GPS 인정 시간대 기준 총 주간 근무시간이 {span:g}시간으로 52시간 이상입니다. 시간을 조정하세요.")
    before = dict(r)
    r = ctx.repo.update("regimes", rid, upd)
    LAB = {"name": "이름", "type": "유형", "start": "출근", "end": "퇴근", "brk": "휴게(분)", "brkAt": "휴게 시작", "target": "주간 근무(h)"}
    changed = [f"{LAB.get(k, k)} {before.get(k)}→{v}" for k, v in upd.items() if before.get(k) != v]
    record(ctx, actor, "근로제도 수정", None, f"{r['name']}: " + (", ".join(changed) or "변경 없음"))
    return r


# ---- 초과 규칙·최저시급 ----
def update_rules(ctx, actor, f: dict):
    ot = ctx.repo.get("rules", "ot")
    upd = {}
    try:
        if "thr" in f:
            upd["thr"] = float(f["thr"])
            if not 1 <= upd["thr"] <= 168:
                raise ValueError
        if "mult" in f:
            upd["mult"] = float(f["mult"])
            if upd["mult"] < 1:
                raise ValueError
        if "expireMonths" in f:
            upd["expireMonths"] = int(f["expireMonths"])
            if not 1 <= upd["expireMonths"] <= 120:
                raise ValueError
        if "holDays" in f:
            days = sorted({int(x) for x in f["holDays"]})
            if any(x < 0 or x > 6 for x in days):
                raise ValueError
            upd["holDays"] = days
        if "reqBand" in f:
            b = f["reqBand"]
            if not (is_time(b["from"]) and is_time(b["to"])) or tmin(b["from"]) % 15 or tmin(b["to"]) % 15:
                raise ValueError
            upd["reqBand"] = {"from": b["from"], "to": b["to"]}
        if "band" in f:
            b = f["band"]
            if not (is_time(b["from"]) and is_time(b["to"])) or tmin(b["from"]) % 15 or tmin(b["to"]) % 15 or float(b["mult"]) < 1:
                raise ValueError
            upd["band"] = {"from": b["from"], "to": b["to"], "mult": float(b["mult"])}
        if "minWage" in f:
            mw = {str(k): int(v) for k, v in f["minWage"].items()}
            if not mw or any(len(k) != 4 or not k.isdigit() or v <= 0 for k, v in mw.items()):
                raise ValueError
            upd["minWage"] = mw
    except (ValueError, TypeError, KeyError):
        raise bad_request("규칙 값이 올바르지 않습니다.")
    ot = ctx.repo.update("rules", "ot", upd)
    record(ctx, actor, "초과 규칙 수정", None, ",".join(upd))
    return ot


# ---- 공휴일 ----
def add_holiday(ctx, actor, d, n):
    n = (n or "").strip()
    if not is_date(d) or not n:
        raise bad_request("날짜와 이름을 입력하세요.")
    if ctx.repo.get("holidays", d):
        raise conflict("이미 등록된 날짜입니다.")
    h = ctx.repo.put("holidays", d, {"d": d, "n": n})
    record(ctx, actor, "공휴일 추가", None, f"{d} {n}")
    return h


def delete_holiday(ctx, actor, d):
    if not ctx.repo.get("holidays", d):
        raise not_found()
    ctx.repo.delete("holidays", d)
    record(ctx, actor, "공휴일 삭제", None, d)
