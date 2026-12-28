"""v4.96 my AI 일정·투두 등록: propose_entry → 빠진 항목은 되묻고, 다 갖춰지면 등록 양식 카드(저장은 사용자가 [입력])."""
from app.services import entry_service as E
from test_bot import FakeAI, say

TODAY = "2026-11-27"   # 금요일(DEV_CLOCK)


def _me(ctx, uid="u_me"):
    return next(u for u in ctx.repo.find("users") if u["id"] == uid)


def test_schedule_missing_fields_are_asked_not_carded(ctx):
    r = E.propose(ctx, _me(ctx), {"type": "schedule", "date": "내일"}, TODAY)
    assert "entry" not in r and set(r["missing"]) == {"title", "time"}      # v5.0 구분·종류는 내부·일반 기본값
    res = E.tool_result(r)
    assert res["ok"] is False and "제목" in res["missing"] and "한두 개" in res["note"]


def test_schedule_complete_fills_defaults_and_scope_from_kind(ctx):
    r = E.propose(ctx, _me(ctx), {"type": "schedule", "date": "2026-11-30", "start_time": "14", "event_kind": "방문점검",
                                  "title": "설치 점검", "client": "부산 고객사", "room": "그린룸"}, TODAY)
    e = r["entry"]
    assert e["scope"] == "외부" and e["startTime"] == "14:00" and e["endTime"] == "15:00"     # 끝을 말하지 않으면 1시간
    assert e["room"] == "" and e["vis"] == "전사"                                              # 점검은 회의실 없음 · 공개 기본 전사
    assert E.summary(e) == "일정 등록: 11/30 14:00~15:00 설치 점검"


def test_schedule_rules(ctx):
    me = _me(ctx)
    base = {"type": "schedule", "date": "2026-11-30", "scope": "내부", "event_kind": "사내미팅", "title": "주간회의", "start_time": "09:00"}
    assert E.propose(ctx, me, {**base, "event_kind": "거래처 미팅"}, TODAY)["missing"] == ["client"]
    assert "30분" in E.propose(ctx, me, {**base, "start_time": "09:15"}, TODAY)["error"]
    assert "지난 날짜" in E.propose(ctx, me, {**base, "date": "2026-11-20"}, TODAY)["error"]
    assert "10일" in E.propose(ctx, me, {**base, "all_day": True, "start_time": "", "end_date": "2026-12-15"}, TODAY)["error"]
    assert "일정 종류" in E.propose(ctx, me, {**base, "scope": "외부", "event_kind": "사내미팅"}, TODAY)["error"]
    assert E.propose(ctx, me, {**base, "room": "11층 1호기"}, TODAY)["entry"]["room"] == "11층 1호기"


def test_room_clash_blocks_card_and_server_save(client, auth, ctx):
    h = auth("u_me")
    ev = {"date": "2026-11-30", "time": "10:00", "end": "11:00", "title": "A", "scope": "내부", "kind": "사내미팅", "room": "10층 라라"}
    assert client.post("/calendar/events", headers=h, json={"events": [ev]}).status_code == 200
    r = client.post("/calendar/events", headers=auth("u_fm"), json={"events": [{**ev, "time": "10:30", "end": "11:30"}]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "room_taken"                          # v4.96 서버도 회의실 중복을 막는다
    assert client.post("/calendar/events", headers=h, json={"events": [{**ev, "time": "11:00", "end": "12:00"}]}).status_code == 200
    got = E.propose(ctx, _me(ctx), {"type": "schedule", "date": "2026-11-30", "scope": "내부", "event_kind": "사내미팅",
                                    "title": "B", "start_time": "10:00", "room": "10층 라라"}, TODAY)
    assert "이미 예약" in got["error"]


def test_todo_defaults_assignee_and_permission(client, auth, ctx):
    me = _me(ctx)
    t = E.propose(ctx, me, {"type": "todo", "title": "회의록 정리", "wbs_hours": 1}, TODAY)["entry"]
    assert (t["date"], t["due"], t["to"], t["wbs"]) == (TODAY, TODAY, "", 1.0)
    assert E.propose(ctx, me, {"type": "todo"}, TODAY)["missing"] == ["title"]
    ok = client.get("/todo/assignees", headers=auth("u_me")).json()
    assert ok, "seed 에 지시 가능한 사람이 있어야 함"
    who = ok[0]
    t2 = E.propose(ctx, me, {"type": "todo", "title": "견적 비교", "due": "2026-12-04", "assignee": who["name"]}, TODAY)["entry"]
    assert t2["to"] == who["id"] and t2["toName"] == who["label"] and t2["due"] == "2026-12-04"
    allow = {x["id"] for x in ok}
    other = next((u for u in ctx.repo.find("users") if u.get("status") == "active" and u.get("name")
                  and u["id"] not in allow and u["id"] != "u_me" and sum(1 for v in ctx.repo.find("users") if v.get("name") == u["name"]) == 1), None)
    if other:
        assert "지시·요청할 수 없습니다" in E.propose(ctx, me, {"type": "todo", "title": "x", "assignee": other["name"]}, TODAY)["error"]
    assert "찾지 못했습니다" in E.propose(ctx, me, {"type": "todo", "title": "x", "assignee": "없는사람"}, TODAY)["error"]


def test_bot_emits_entry_card_only_when_complete(client, auth, ctx):
    ctx.ai = FakeAI(text="아래 양식을 확인하고 [입력]을 눌러 주세요.")
    h = auth("u_me")
    ctx.ai.tool = {"name": "propose_entry", "input": {"type": "todo", "title": "회의록 정리"}}
    j = say(client, h, "회의록 정리 투두로 남겨줘")
    assert j["proposal"]["entry"]["title"] == "회의록 정리" and j["proposal"]["summary"] == "투두 등록: 회의록 정리"
    assert not client.get("/todos", headers=h).json() or all(x["title"] != "회의록 정리" for x in client.get("/todos", headers=h).json())   # 저장은 아직
    sent = ctx.ai.calls[-1]["messages"][-1]["content"]                                       # 도구 결과가 모델에 돌아감
    assert any(b.get("type") == "tool_result" and '"ok": true' in b["content"] for b in sent)

    ctx.ai.tool = {"name": "propose_entry", "input": {"type": "schedule", "date": "내일"}}
    j = say(client, h, "내일 일정 등록하자")
    assert j["proposal"]["form"] is True and "제목" in j["proposal"]["missing"]     # v5.5 완성 카드가 아니라 빈칸 양식
    sent = ctx.ai.calls[-1]["messages"][-1]["content"]
    assert any(b.get("type") == "tool_result" and "missing" in b["content"] for b in sent)


def test_dates():
    assert E.norm_date("내일", TODAY) == "2026-11-28" and E.norm_date("12/3", TODAY) == "2026-12-03"
    assert E.norm_date("1월 5일", TODAY) == "2027-01-05" and E.norm_date("뭔가", TODAY) is None
    assert E.norm_time("9:30") == ("09:30", None) and E.norm_time("25")[1]
