"""운영 모니터링: 오류 코드, 접속 시간(일 최초·마지막), 사용자별 AI 토큰(일간). 전사 관리자·소유자만 조회."""
from tests.test_bot import FakeAI, say          # noqa: F401  (ai 픽스처는 test_bot 의 것을 쓴다)
from tests.test_bot import ai                  # noqa: F401


def test_access_first_last_and_devices(client, auth, ctx):
    me = auth("u_me")
    assert client.get("/attendance/day", headers=me).status_code == 200
    client.get("/attendance/day", headers={**me, "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile/15E148"})
    v = client.get("/admin/monitor/access", headers=auth("u_fm")).json()
    row = next(r for r in v["rows"] if r["name"] == "김서연")
    assert row["first"] and row["last"] and row["first"] <= row["last"] and {"PC", "모바일"} <= set(row["devices"])
    assert v["connected"] >= 1 and any(r["first"] is None for r in v["rows"])                 # 접속 없는 직원은 '-'


def test_error_codes_are_recorded_with_user(client, auth):
    me = auth("u_me")
    assert client.get("/admin/users", headers=me).status_code == 403
    assert client.post("/attendance/punch", headers=me, json={"kind": "zz", "samples": []}).status_code == 400
    v = client.get("/admin/monitor/errors", headers=auth("u_fm")).json()
    codes = {c["code"]: c for c in v["codes"]}
    assert "forbidden" in codes and codes["forbidden"]["status"] == 403 and codes["forbidden"]["users"] == 1
    assert any(r["name"] == "김서연" and r["path"] == "/admin/users" and r["status"] == 403 for r in v["rows"])
    assert v["total"] >= 2 and v["server_errors"] == 0
    assert "authorization" not in str(v).lower()                                                # 토큰·헤더는 저장하지 않음


def test_ai_tokens_per_user_per_day(client, auth, ai):
    ai.route_general = True
    say(client, auth("u_me"), "삼성전자 주가는?")                    # 판단 30/1 + 검색 답변 300/80
    ai.route_general = False
    say(client, auth("u_me"), "내일 연차 쓸래")                       # 판단 30/1 (v4.61: 항상 LLM) + 시스템 200/40
    say(client, auth("u_jh"), "안녕")                                 # 인사: 판단 호출 없이 기타 답변 50/…
    v = client.get("/admin/monitor/ai", headers=auth("u_fm")).json()
    me = next(r for r in v["rows"] if r["name"] == "김서연")
    assert (me["in"], me["out"], me["calls"]) == (560, 122, 2)
    assert me["by"]["classify"] == {"n": 2, "in": 60, "out": 2} and me["by"]["general"]["in"] == 300 and me["by"]["system"]["out"] == 40
    assert v["total"]["calls"] == 3 and v["total"]["in"] == 560 + 50 and v["rows"][0]["name"] == "김서연"   # 토큰 많은 순


def test_monitor_is_global_admin_only(client, auth):
    for who in ("u_me", "u_tl"):
        for p in ("errors", "access", "ai"):
            assert client.get(f"/admin/monitor/{p}", headers=auth(who)).status_code == 403
    assert client.get("/admin/monitor/ai", params={"day": "x"}, headers=auth("u_fm")).status_code == 400
    assert client.get("/admin/monitor/ai", params={"day": "2020-01-01"}, headers=auth("u_owner")).json()["rows"] == []


def test_regime_audit_note_shows_before_after(client, auth):
    own = auth("u_owner")
    client.patch("/admin/regimes/R1", json={"start": "09:15"}, headers=own)
    a = client.get("/admin/audit", headers=own).json()[0]
    assert a["what"] == "근로제도 수정" and "출근 09:00→09:15" in a["note"] and "주간 근무(h)" in a["note"]
