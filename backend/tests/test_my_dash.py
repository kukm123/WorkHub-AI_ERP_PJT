"""my AI 맞춤 대시보드: 본인 것만, 기간·주제 고르기, AI 없이도 동작, 해설은 허용한 사람만·근거 있는 숫자만. 오늘 = 2026-11-27(금)."""
import json

from app.agent.client import AIError
from app.services import my_dash as MD

T = "2026-11-27"


class DashAI:
    def __init__(self, pick=None, text="", err=False):
        self.pick, self.text, self.err, self.calls = pick, text, err, []

    def complete(self, system, messages, tools=None, max_tokens=500):
        self.calls.append({"system": system, "messages": messages, "tools": tools})
        if self.err:
            raise AIError("boom", 500)
        return {"text": self.text, "tool": {"name": "make_dashboard", "input": self.pick} if tools and self.pick else None, "usage": {"input_tokens": 100, "output_tokens": 20}}


def ask(client, h, text):
    r = client.post("/bot/stream", headers=h, json={"text": text, "history": [], "dashboard": True})
    assert r.status_code == 200, r.text
    return [json.loads(x[6:]) for x in r.text.split("\n\n") if x.startswith("data: ")]


def spec_of(ev):
    return next(e["spec"] for e in ev if e["type"] == "dashboard")


def test_periods_and_clean_spec():
    r = lambda p: MD.period_range(p, T)
    assert r("month") == ("2026-11-01", "2026-11-30") and r("last_month") == ("2026-10-01", "2026-10-31")
    assert r("week") == ("2026-11-23", "2026-11-29") and r("next_week") == ("2026-11-30", "2026-12-06") and r("last_week") == ("2026-11-16", "2026-11-22")
    assert r("quarter") == ("2026-09-01", "2026-11-30") and MD.period_range("quarter", "2027-01-31") == ("2026-11-01", "2027-01-31")
    s = MD.clean_spec({"topics": ["pjt", "x", "pjt", 3], "period": "custom", "from": "2026-01-01", "to": "2026-12-31", "uid": "u_jh"}, T)
    assert s["topics"] == ["pjt"] and s["period"] == "month" and "uid" not in s                 # 너무 긴 기간·모르는 주제·남의 id 는 버림
    assert MD.clean_spec(None, T)["topics"] == list(MD.TOPICS)


def test_choose_follows_words_in_text():
    s = MD.choose("지난달 근태랑 PJT 대시보드", {"topics": ["attendance"], "period": "week", "title": "이번 주 근태"}, T)
    assert s["period"] == "last_month" and s["topics"][0] == "attendance" and "pjt" in s["topics"] and "이번 주" not in s["title"]
    assert MD.choose("내 현황 대시보드", None, T)["topics"] == list(MD.TOPICS)


def test_stream_uses_ai_pick_and_falls_back_to_rules(client, auth, ctx):
    h = auth("u_me")
    ev = ask(client, h, "이번 주 일정이랑 투두 대시보드 만들어줘")                                  # AI 없음
    assert ev[0]["mode"] == "fallback" and spec_of(ev)["topics"] == ["schedule", "todo"] and spec_of(ev)["period"] == "week"
    ctx.ai = DashAI({"topics": ["pjt", "todo"], "period": "month", "title": "프로젝트 점검"})
    ev = ask(client, h, "요즘 내 일 돌아가는 거 대시보드로")
    assert ev[0]["mode"] == "claude" and spec_of(ev)["title"] == "프로젝트 점검" and spec_of(ev)["topics"] == ["pjt", "todo"]
    assert client.get("/bot/usage", headers=h).json()["used"] == 1
    ctx.ai = DashAI(err=True)
    ev = ask(client, h, "경비 대시보드")
    assert ev[0]["reason"] == "unavailable" and spec_of(ev)["topics"] == ["expense"]


def test_data_is_mine_only(client, auth, ctx):
    me, jh = auth("u_me"), auth("u_jh")
    client.post("/todos", headers=me, json={"title": "내 투두", "due": "2026-11-20"})
    client.post("/todos", headers=jh, json={"title": "남의 투두", "due": T})
    client.post("/calendar/events", headers=me, json={"events": [{"date": "2026-11-30", "time": "10:00", "title": "내 회의", "kind": "사내미팅"}]})
    client.post("/calendar/events", headers=jh, json={"events": [{"date": "2026-11-30", "time": "10:00", "title": "남의 회의", "kind": "사내미팅"}]})
    client.post("/ot-requests", headers=me, json={"date": T, "start": "19:00", "end": "22:30", "reason": "배포"})
    client.post("/leaves", headers=me, json={"date": "2026-11-30", "type": "연차"})
    d = client.post("/me/dashboard", headers=me, json={"period": "month", "uid": "u_jh", "person": "박지훈"}).json()
    raw = json.dumps(d, ensure_ascii=False)
    assert "내 투두" in raw and "내 회의" in raw and "남의" not in raw
    x = d["data"]
    assert x["todo"]["late"] == 1 and x["schedule"]["count"] == 1 and x["ot"]["waiting_hours"] == 3.5 and x["leave"]["waiting"] == 1
    assert x["pjt"]["count"] >= 1 and all(p["role"] for p in x["pjt"]["items"]) and "cost" not in raw and "monthly" not in raw
    assert client.post("/me/dashboard", json={}).status_code == 401


def test_attendance_matches_week_api(client, auth):
    h = auth("u_me")
    w = client.get("/attendance/week?mon=2026-11-16", headers=h).json()
    x = client.post("/me/dashboard", headers=h, json={"topics": ["attendance"], "period": "last_week"}).json()["data"]["attendance"]
    assert x["unit"] == "day" and x["hours"] == round(w["worked"] / 60, 1) > 0
    m = client.post("/me/dashboard", headers=h, json={"topics": ["attendance"], "period": "month"}).json()["data"]["attendance"]
    bar = next(b for b in m["bars"] if b["d"] == "2026-11-16")
    assert m["unit"] == "week" and bar["v"] == x["hours"] and bar["goal"] == round(w["sched"] / 60, 1)


def test_insight_needs_consent_and_keeps_only_given_numbers(client, auth, ctx):
    h = auth("u_me")
    client.post("/todos", headers=h, json={"title": "비밀 투두 제목", "due": "2026-11-20"})
    ctx.ai = DashAI(text="- 기한이 지난 투두가 1건 있습니다.\n근무 효율이 87.3% 올랐습니다.\n승인 대기부터 확인해 주세요.")
    spec = {"topics": ["todo"], "period": "month"}
    client.post("/me/ai-share", headers=h, json={"on": False})
    r = client.post("/me/dashboard/insight", headers=h, json=spec).json()
    assert r["lines"] == [] and "서버 조회 허용" in r["why"] and not ctx.ai.calls                   # 끈 사람 것은 보내지 않음
    client.post("/me/ai-share", headers=h, json={"on": True})
    r = client.post("/me/dashboard/insight", headers=h, json=spec).json()
    assert r["lines"] == ["기한이 지난 투두가 1건 있습니다.", "승인 대기부터 확인해 주세요."], r
    assert "비밀 투두 제목" not in json.dumps(ctx.ai.calls, ensure_ascii=False)
