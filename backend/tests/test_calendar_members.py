"""캘린더 조직원 목록: 활성 사용자, 본인 제외, 본부 id."""
from app.domain.calendar_view import division_id, member_rows
from app.seed.demo_seed import ORGS


def _u(uid, name, org, rank, status="active"):
    return {"id": uid, "name": name, "status": status, "role": "member", "hr": {"org": org, "rank": rank}}


USERS = [
    _u("u_owner", "한대표", "o6", "대표"),
    _u("u_me", "김서연", "o4", "차장"),
    _u("u_jh", "박지훈", "o2", "과장"),
    _u("u_new", "대기자", "o2", "사원", "pending"),
]


def test_division_walks_up_to_bonbu():
    assert division_id(ORGS, "o4") == "o1"
    assert division_id(ORGS, "o6") == "o6"


def test_members_skip_self_and_pending():
    rows = member_rows(USERS[1], USERS, ORGS)
    assert [r["label"] for r in rows] == ["박지훈 과장", "한대표 대표"]
    assert rows[0]["division"] == "o1"
    assert rows[1]["division"] == "o6"


def test_api_for_kim(client, auth):
    r = client.get("/calendar/members", headers=auth("u_me"))
    assert r.status_code == 200
    body = r.json()
    assert body["division"] == "o1"
    labels = [x["label"] for x in body["members"]]
    assert "김서연 차장" not in labels
    assert "박지훈 과장" in labels
    assert "한대표 대표" in labels
