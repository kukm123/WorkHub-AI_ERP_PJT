"""투두 지시 대상: 같은 팀 동료, 팀장, 대표."""
from app.domain.todo_assign import assignable_ids
from app.seed.demo_seed import ORGS


def _u(uid, org, rank, role="member"):
    return {"id": uid, "status": "active", "role": role, "hr": {"org": org, "rank": rank}}


USERS = [
    _u("u_owner", "o6", "대표", "owner"),
    _u("u_fm", "o7", "과장", "admin"),
    _u("u_tl", "o2", "팀장", "org_admin"),
    _u("u_me", "o4", "차장"),
    _u("u_jh", "o2", "과장"),
    {"id": "u_new1", "status": "pending", "role": "member", "hr": {}},
]


def test_peer_in_same_team_includes_parent_team():
    ids = set(assignable_ids(USERS[3], USERS, ORGS))
    assert ids == {"u_tl", "u_jh"}


def test_team_lead_assigns_team_members():
    ids = set(assignable_ids(USERS[2], USERS, ORGS))
    assert ids == {"u_me", "u_jh"}


def test_owner_assigns_everyone_active():
    ids = set(assignable_ids(USERS[0], USERS, ORGS))
    assert ids == {"u_fm", "u_tl", "u_me", "u_jh"}


def test_lone_team_member_has_no_peer():
    assert assignable_ids(USERS[1], USERS, ORGS) == []


def test_api_lists_labels(client, auth):
    r = client.get("/todo/assignees", headers=auth("u_me"))
    assert r.status_code == 200
    labels = [x["label"] for x in r.json()]
    assert labels == ["박지훈 과장", "이한솔 팀장"]
