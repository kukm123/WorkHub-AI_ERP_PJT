"""조직 상속(개인 > 파트 > 팀 > 본부 > 회사 기본), 적용 근로제도·초과 처리 방식·사업장·시급 결정.
cfg = {"orgs": [...], "regimes": [...], "sites": [...], "ot": {...}, "holidays": ["YYYY-MM-DD", ...]}
hr  = 직원 인사정보 dict (org, regime(개별 지정), site(사업장 id), wage, leave ...)
출처: chain/regimeOf/regSrc/payModeOf/wageOf/siteOf 1048~1057행
구현 시점: Phase 2
"""


def org_of(cfg, org_id):
    return next((o for o in cfg["orgs"] if o["id"] == org_id), None)


def chain(cfg, org_id) -> list:
    out, o, guard = [], org_of(cfg, org_id), 0
    while o and guard < 20:
        out.append(o)
        o = org_of(cfg, o["parent"]) if o.get("parent") else None
        guard += 1
    return out


def org_level(cfg, org_id) -> int:
    return len(chain(cfg, org_id)) - 1


def _first(cfg, hr, key):
    return next((o for o in chain(cfg, hr.get("org")) if o.get(key)), None)


def regime_of(cfg, hr) -> dict:
    rid = hr.get("regime") or (_first(cfg, hr, "regime") or {}).get("regime") or "R1"
    return next((r for r in cfg["regimes"] if r["id"] == rid), cfg["regimes"][0])


def base_regime(cfg) -> dict:
    """외근직이 따르는 기준 직군(회사의 일반 근무). 일반(fixed) 제도가 없으면 첫 제도."""
    return next((r for r in cfg["regimes"] if r["type"] == "fixed"), cfg["regimes"][0])


def weekly_target(cfg, rg) -> float:
    """주간 근무시간(시간). 외근직은 자체 값 대신 기준 직군(일반 근무)의 주간 근무시간을 쓴다."""
    src = base_regime(cfg) if rg["type"] == "field" else rg
    return float(src.get("target") or 40)


def regime_source(cfg, hr) -> str:
    if hr.get("regime"):
        return "개별 지정"
    o = _first(cfg, hr, "regime")
    return (o["name"] + " 설정") if o else "기본 설정"


def pay_mode_of(cfg, hr) -> str:
    return (_first(cfg, hr, "pay") or {}).get("pay") or "comp"


def site_of(cfg, hr) -> dict | None:
    """직원 근무지(없으면 첫 사업장). 운영 첫 기동처럼 사업장이 하나도 없으면 None."""
    sites = cfg.get("sites") or []
    return next((s for s in sites if s["id"] == hr.get("site")), sites[0] if sites else None)


def radius_of(cfg, hr) -> int:
    return int((site_of(cfg, hr) or {}).get("r") or 300)


def wage_of(cfg, hr, day: str) -> dict:
    w = hr.get("wage") or 0
    if w > 0:
        return {"w": float(w), "min": False}
    mw = {str(k): v for k, v in cfg["ot"]["minWage"].items()}
    return {"w": float(mw.get(day[:4]) or max(mw.values())), "min": True}


ORG_KINDS = ("본부", "팀", "파트")


def org_path(cfg, org_id) -> str:
    """본부 › 팀 › 파트 형태의 전체 경로. 본부 직속 파트·본부 단독도 그대로 표시된다."""
    return " › ".join(o["name"] for o in reversed(chain(cfg, org_id)))


def org_tree_order(orgs: list) -> list:
    """트리 순서(상위 다음에 하위)로 정렬한 [(org, depth)]."""
    ids = {o["id"] for o in orgs}
    kids = {}
    for o in orgs:
        kids.setdefault(o.get("parent") if o.get("parent") in ids else None, []).append(o)
    out, seen = [], set()

    def walk(pid, depth):
        for o in kids.get(pid, []):
            if o["id"] in seen:
                continue
            seen.add(o["id"])
            out.append((o, depth))
            walk(o["id"], depth + 1)

    walk(None, 0)
    return out
