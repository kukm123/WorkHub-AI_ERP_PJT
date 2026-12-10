"""캘린더에서 골라 볼 수 있는 조직원.
활성 사용자만 포함하고 본인은 빼며, 본부 id 를 함께 준다. 일정 저장은 아직 프런트다.
"""


def division_id(orgs, org_id):
    """조직이 속한 본부. 본부가 없으면 그 조직 id."""
    by_id = {o["id"]: o for o in orgs}
    o, guard, found = by_id.get(org_id), 0, org_id or ""
    while o and guard < 20:
        found = o["id"]
        if o.get("kind") == "본부":
            return o["id"]
        o = by_id.get(o.get("parent"))
        guard += 1
    return found or ""


def member_rows(me, users, orgs):
    me_id = (me or {}).get("id")
    out = []
    for u in users:
        if u.get("status") != "active" or u.get("id") == me_id:
            continue
        hr = u.get("hr") or {}
        rank = hr.get("rank") or ""
        name = u.get("name") or ""
        out.append({
            "id": u["id"],
            "name": name,
            "rank": rank,
            "label": (name + (" " + rank if rank else "")).strip(),
            "division": division_id(orgs, hr.get("org")),
        })
    return sorted(out, key=lambda x: x["label"])
