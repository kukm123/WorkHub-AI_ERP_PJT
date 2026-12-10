"""v4.82 일정·투두 서버 저장(문서 번호 이메일_문서유형_YYMMDD_####, v4.84) + my AI 서버 조회 허용·다른 사람 조회 권한."""
import re

from app.services import my_info


def test_events_saved_on_server_with_doc_id(client, auth, ctx):
    me = auth("u_me")
    r = client.post("/calendar/events", json={"events": [{"date": "2026-12-01", "title": "고객 미팅", "vis": "전사"},
                                                         {"date": "2026-12-02", "title": "개인 병원", "vis": "개인"}]}, headers=me)
    assert r.status_code == 200, r.text
    ids = [e["id"] for e in r.json()]
    assert ids == ["seoyeon.kim@company.kr_event_261127_0001", "seoyeon.kim@company.kr_event_261127_0002"]   # 이메일_문서유형_YYMMDD_####
    assert all(re.fullmatch(r".+@.+_[a-z]+_\d{6}_\d{4}", i) for i in ids)
    got = client.get("/calendar/events?start=2026-12-01&end=2026-12-31", headers=me).json()
    assert [e["title"] for e in got] == ["고객 미팅", "개인 병원"] and "uid" not in got[0]
    other = client.get("/calendar/events?start=2026-12-01&end=2026-12-31&uid=u_me", headers=auth("u_jh")).json()
    assert [e["title"] for e in other] == ["고객 미팅"]                                                  # 개인 일정은 남에게 숨김
    assert client.delete(f"/calendar/events/{ids[0]}", headers=auth("u_jh")).status_code == 404           # 남의 일정 삭제 불가
    s = client.post("/calendar/events", json={"events": [{"date": d, "title": "출장", "series": "s1"} for d in ("2026-12-07", "2026-12-08")]}, headers=me).json()
    assert client.delete(f"/calendar/events/{s[0]['id']}", headers=me).json()["removed"] == 2                # 연속 일정은 한 번에


def test_todo_assign_copy_toggle_and_delete(client, auth, ctx):
    me, jh = auth("u_me"), auth("u_jh")
    t = client.post("/todos", json={"title": "API 문서 정리", "due": "2026-12-05", "to": "u_jh", "toName": "박지훈 과장"}, headers=me).json()
    assert t["kind"] == "mine" and t["to"] == "u_jh" and t["copy"]
    got = client.get("/todos", headers=jh).json()
    cp = next(x for x in got if x["title"] == "API 문서 정리")
    assert cp["kind"] == "assigned" and cp["from"] == "김서연 차장" and cp["id"].startswith("jihoon.park@company.kr_")
    assert client.delete(f"/todos/{cp['id']}", headers=jh).status_code == 403                             # 지시받은 투두는 삭제 불가
    assert client.patch(f"/todos/{cp['id']}", json={"title": "x"}, headers=jh).status_code == 403
    client.post(f"/todos/{cp['id']}/toggle", headers=jh)
    assert next(x for x in client.get("/todos", headers=me).json() if x["id"] == t["id"])["done"] is True   # 지시한 쪽도 완료
    assert client.post("/todos", json={"title": "x", "to": "u_owner"}, headers=me).status_code == 403      # 지시 범위 밖
    w = client.post("/todos", json={"title": "기록", "wbs": 2, "wbsFrom": "ai"}, headers=me).json()
    assert w["wbs"] == 2 and client.patch(f"/todos/{w['id']}", json={"wbs": 5}, headers=me).status_code == 409
    client.delete(f"/todos/{t['id']}", headers=me)
    assert not any(x["title"] == "API 문서 정리" for x in client.get("/todos", headers=jh).json())            # 원본을 지우면 사본도


def test_import_local_from_each_device_without_duplicates(client, auth, ctx):
    me = auth("u_me")
    body = {"cal": [{"date": "2026-10-01", "title": "지난 일정"}], "todo": [{"title": "옛 투두", "done": True}, {"title": "시연", "kind": "assigned"}]}
    assert client.post("/calendar/import-local", json=body, headers=me).json() == {"events": 1, "todos": 1}
    phone = {"cal": body["cal"] + [{"date": "2026-10-02", "title": "휴대폰에만"}], "todo": body["todo"]}
    assert client.post("/calendar/import-local", json=phone, headers=me).json() == {"events": 1, "todos": 0}  # 다른 기기: 새것만
    assert any(x["title"] == "옛 투두" for x in client.get("/todos", headers=me).json())


def _share(client, h):
    assert client.post("/me/ai-share", json={"on": True}, headers=h).json()["ai_share"]


def test_lookup_others_needs_both_consent_and_scope(client, auth, ctx):
    me, jh, fm, owner = auth("u_me"), auth("u_jh"), auth("u_fm"), auth("u_owner")
    client.post("/calendar/events", json={"events": [{"date": "2026-11-30", "title": "배포 리허설"}]}, headers=jh)
    today = ctx.clock.today()
    q = {"topic": "schedule", "from": "2026-11-30", "to": "2026-11-30", "person": "박지훈"}
    u = lambda i: ctx.repo.get("users", i)
    assert "본인이 먼저" in my_info.lookup(ctx, u("u_me"), q, {}, today)["error"]                       # 내가 허용 안 함
    _share(client, me)
    assert "켜지 않아" in my_info.lookup(ctx, u("u_me"), q, {}, today)["error"]                          # 상대가 허용 안 함
    _share(client, jh)
    r = my_info.lookup(ctx, u("u_me"), q, {}, today)
    assert r["person"] == "박지훈 과장" and r["items"][0]["title"] == "배포 리허설"                       # 같은 팀(파트 → 개발1팀)
    assert any(a["what"] == "my AI 다른 사람 조회" for a in ctx.repo.find("audit"))
    _share(client, fm)
    assert "같은 팀원만" in my_info.lookup(ctx, u("u_fm"), q, {}, today)["error"]                       # 재무팀 → 개발1팀 불가
    _share(client, owner)
    assert my_info.lookup(ctx, u("u_owner"), q, {}, today)["items"]                                         # 대표·수퍼관리자는 전체
    assert "본인 것만" in my_info.lookup(ctx, u("u_me"), {**q, "topic": "expense"}, {}, today)["error"]
    assert "찾지 못했습니다" in my_info.lookup(ctx, u("u_me"), {**q, "person": "없는사람"}, {}, today)["error"]
    client.post("/me/ai-share", json={"on": False}, headers=jh)
    assert "error" in my_info.lookup(ctx, u("u_me"), q, {}, today)                                          # 철회하면 바로 막힘


def test_briefing_today_leave_schedule_todo_pjt_v483(client, auth, ctx):
    me = auth("u_me")
    today = ctx.clock.today()
    client.post("/calendar/events", json={"events": [{"date": today, "time": "14:00", "end": "15:00", "title": "고객 미팅", "client": "대성건설"},
                                                     {"date": today, "title": "보고서 마감", "allDay": True}]}, headers=me)
    client.post("/todos", json={"title": "오늘 할 일", "due": today}, headers=me)
    ctx.repo.add("leaves", {"uid": "u_me", "date": today, "type": "annual", "hours": 4, "half": "pm", "status": "승인"}, prefix="lv_")
    b = client.get("/me/briefing", headers=me).json()
    assert b["date"] == today and b["name"] == "김서연" and b["rank"] == "차장"
    assert b["leaves"][0]["label"] == "오후 반차" and b["leaves"][0]["time"] == "13:00 퇴근 · 13:00~19:00 휴가" and not b["off"]   # 시차 근무(10~19, 휴게 13시)
    assert [(e["time"], e["title"]) for e in b["schedule"]] == [("종일", "보고서 마감"), ("14:00~15:00", "고객 미팅")]
    assert b["schedule"][1]["place"] == "대성건설"
    assert any(t["title"] == "오늘 할 일" and t["today"] for t in b["todos"]) and b["todo_count"] >= 3      # 시드의 지시받은 투두 2개 포함
    p = next(x for x in b["pjts"] if x["code"] == "PJT-2026-014")
    assert p["role"] == "PM" and p["approvals"] >= 1 and "pct" in p                                         # PM: 발주 승인 대기
    assert all(not x["title"].startswith("[구축] 사내 포털") for x in b["pjts"])                              # 완료 PJT 제외
    ctx.repo.add("leaves", {"uid": "u_jh", "date": today, "type": "comp", "hours": 8, "half": None, "status": "승인"}, prefix="lv_")
    j = client.get("/me/briefing", headers=auth("u_jh")).json()
    assert j["off"] and j["leaves"][0]["label"] == "보상휴가(종일)"
