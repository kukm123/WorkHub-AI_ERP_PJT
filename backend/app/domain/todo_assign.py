"""투두를 지시할 수 있는 사람.
같은 팀(파트는 상위 팀)의 동료, 팀장·파트장은 그 조직, 본부장은 본부, 대표·부사장·소유자는 전사.
"""

TOP_RANKS = ("대표", "부사장")


def _kids(orgs):
    kids = {}
    for o in orgs:
        kids.setdefault(o.get("parent"), []).append(o["id"])
    return kids


def _descendants(orgs, root):
    kids, out, stack = _kids(orgs), set(), [root]
    while stack:
        i = stack.pop()
        if not i or i in out:
            continue
        out.add(i)
        stack.extend(kids.get(i, []))
    return out


def _team_id(by_id, org_id):
    o, guard = by_id.get(org_id), 0
    while o and guard < 20:
        if o.get("kind") == "팀":
            return o["id"]
        o = by_id.get(o.get("parent"))
        guard += 1
    return org_id


def assignable_ids(me: dict, users: list, orgs: list) -> list:
    """me 가 지시할 수 있는 활성 사용자 id. 본인은 제외."""
    hr = me.get("hr") or {}
    rank = hr.get("rank") or ""
    active = [u for u in users if u.get("status") == "active" and u.get("id") != me.get("id")]
    if rank in TOP_RANKS or me.get("role") == "owner":
        return [u["id"] for u in active]
    by_id = {o["id"]: o for o in orgs}
    scope = set()
    team = _team_id(by_id, hr.get("org"))
    if team:
        scope |= _descendants(orgs, team)
    mine = by_id.get(hr.get("org"))
    if mine and ((rank == "팀장" and mine.get("kind") == "팀") or (rank == "본부장" and mine.get("kind") == "본부")):
        scope |= _descendants(orgs, mine["id"])
    for o in orgs:
        if o.get("head") != me.get("id"):
            continue
        if o.get("kind") in ("본부", "팀", "파트"):
            scope |= _descendants(orgs, o["id"])
    return [u["id"] for u in active if (u.get("hr") or {}).get("org") in scope]
