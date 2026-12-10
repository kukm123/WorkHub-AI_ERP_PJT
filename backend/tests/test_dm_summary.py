"""1:1 요약: 하이쿠가 화자별 300자와 정리 요약을 만든다. 원문은 저장하지 않는다."""
import dataclasses

from app.agent import usage
from app.agent.client import AIError


SECRET = "비밀원문표식XYZ"


class SumAI:
    def __init__(self, payload=None, text="", err=False):
        self.payload, self.text, self.err, self.calls = payload, text, err, []

    def complete(self, system, messages, tools=None, max_tokens=600, tool_choice=None):
        self.calls.append({"system": system, "messages": messages, "tools": tools, "max_tokens": max_tokens, "tool_choice": tool_choice})
        if self.err:
            raise AIError("boom", 500)
        tool = {"name": "submit_summary", "input": self.payload} if self.payload is not None else None
        return {"text": self.text, "tool": tool, "usage": {"input_tokens": 11, "output_tokens": 7}}


def lines():
    return [
        {"name": "김서연", "text": f"내일 베란다에서 검토하자. {SECRET}"},
        {"name": "박지훈", "text": "자료는 내가 가져갈게."},
        {"name": "김서연", "text": "오전 10시로 하자."},
    ]


def test_haiku_summary_caps_speakers_and_does_not_store_raw(client, auth, ctx):
    ai = SumAI({
        "speakers": [
            {"name": "박지훈", "text": "자료를 가져가겠다고 했다."},
            {"name": "김서연", "text": "가" * 350},
        ],
        "brief": "내일 오전 검토 회의를 잡았고 자료는 박지훈이 준비한다.",
    })
    ctx.ai = ai
    r = client.post("/bot/dm-summary", json={"lines": lines()}, headers=auth("u_me"))
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["model"]                       # 답한 연결의 모델(가짜 클라이언트는 "AI")
    assert [s["name"] for s in j["speakers"]] == ["김서연", "박지훈"]
    me, peer = j["speakers"]
    assert me["n"] == 2 and me["src"] == len(f"내일 베란다에서 검토하자. {SECRET}") + len("오전 10시로 하자.") and len(me["text"]) == 300 and me["cut"] is True
    assert peer["text"] == "자료를 가져가겠다고 했다." and peer["cut"] is False and peer["n"] == 1 and peer["src"] == len("자료는 내가 가져갈게.")
    assert j["brief"].startswith("내일 오전") and j["count"] == 3
    assert j["usage"]["used"] == 1
    assert ai.calls[0]["tool_choice"]["name"] == "submit_summary"
    sent = ai.calls[0]["messages"][0]["content"]
    assert SECRET in sent and "김서연:" in sent
    assert "말하지 않은 내용은 쓰지" in ai.calls[0]["system"]
    assert "대화에 올린 내역" in ai.calls[0]["system"]
    dumped = str(ctx.repo._data)
    assert SECRET not in dumped
    usage = ctx.repo.get("ai_usage", "u_me_2026-11-27")
    assert usage["by"]["dm_summary"]["n"] == 1


def test_json_text_is_accepted_when_tool_is_missing(client, auth, ctx):
    ctx.ai = SumAI(text='{"speakers":[{"name":"김서연","text":"회의를 제안했다."}],"brief":"김서연이 회의를 제안했다."}')
    r = client.post("/bot/dm-summary", json={"lines": [{"name": "김서연", "text": "회의 하자"}]}, headers=auth("u_me"))
    assert r.status_code == 200, r.text
    assert r.json()["speakers"][0]["text"] == "회의를 제안했다."


def test_no_key_does_not_count(client, auth, ctx):
    assert ctx.ai is None
    r = client.post("/bot/dm-summary", json={"lines": lines()}, headers=auth("u_me"))
    assert r.status_code == 503 and r.json()["error"]["code"] == "ai_off"
    assert client.get("/bot/usage", headers=auth("u_me")).json()["used"] == 0


def test_over_limit_does_not_call(client, auth, ctx):
    ctx.settings = dataclasses.replace(ctx.settings, ai_daily_out_tokens=0)
    ai = SumAI({"speakers": [{"name": "김서연", "text": "요약"}], "brief": "정리"})
    ctx.ai = ai
    assert usage.reserve(ctx, "u_me") == (False, True)
    r = client.post("/bot/dm-summary", json={"lines": [{"name": "김서연", "text": "회의"}]}, headers=auth("u_me"))
    assert r.status_code == 429 and "출력 토큰" in r.json()["error"]["message"] and "보관하지 않았습니다" in r.json()["error"]["message"]
    assert ai.calls == []


def test_failed_call_counts_and_saves_nothing(client, auth, ctx):
    ctx.ai = SumAI(err=True)
    r = client.post("/bot/dm-summary", json={"lines": lines()}, headers=auth("u_me"))
    assert r.status_code == 502
    assert client.get("/bot/usage", headers=auth("u_me")).json()["used"] == 1
    assert SECRET not in str(ctx.repo._data)


def test_missing_speaker_is_rejected(client, auth, ctx):
    ctx.ai = SumAI({"speakers": [{"name": "김서연", "text": "회의를 제안했다."}], "brief": "정리"})
    r = client.post("/bot/dm-summary", json={"lines": lines()}, headers=auth("u_me"))
    assert r.status_code == 502
    assert SECRET not in r.text


def test_empty_lines_are_400(client, auth, ctx):
    ctx.ai = SumAI({"speakers": [], "brief": "x"})
    r = client.post("/bot/dm-summary", json={"lines": [{"name": "김서연", "text": "  "}]}, headers=auth("u_me"))
    assert r.status_code == 400
    assert ctx.ai.calls == []
