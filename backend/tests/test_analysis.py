"""내부 데이터 분석: 기본 통계, 역할 범위, 최소 집계 인원(5명), 이름·원본 미노출, 도구 왕복(my AI)."""
import json

from app.domain import stats
from app.services import analysis_service as an


def test_basic_statistics_match_textbook_values():
    d = stats.describe([1, 2, 3, 4, 5])
    assert (d["n"], d["sum"], d["mean"], d["median"], d["min"], d["max"]) == (5, 15, 3, 3, 1, 5)
    assert (d["q1"], d["q3"], d["iqr"], d["df"]) == (2, 4, 2, 4)                        # 4분위범위 = Q3 − Q1, 자유도 n−1
    assert d["variance"] == 2.5 and d["stdev"] == 1.5811                              # 표본 분산(n−1)
    assert "variance" not in stats.describe([7])                                       # 1개뿐이면 분산 없음
    assert stats.describe([])["n"] == 0


def test_correlation_and_difference():
    assert stats.pearson([(1, 2), (2, 4), (3, 6)])["r"] == 1.0
    assert stats.pearson([(1, 6), (2, 4), (3, 2)])["r"] == -1.0
    c = stats.pearson([(1, 2), (2, 2), (3, 2)])
    assert c["r"] is None and "계산할 수 없" in c["note"]                               # 변동 없음
    assert stats.pearson([(1, 2), (2, 3)])["r"] is None                                  # 표본 3개 미만
    assert stats.diff([1, 2, 3], [2, 3, 4])["diff"] == -1.0


def test_admin_weekly_summary_has_stats_but_no_names(client, auth):
    body = json.dumps(an.analyze(client.app.state.ctx, _user(client, "u_fm"),
                                 {"op": "describe", "metric": "work_hours", "group_by": "week", "from": "2026-11-16", "to": "2026-11-22"}), ensure_ascii=False)
    out = json.loads(body)
    assert out["stats"]["n"] == 1 and out["by_week"][0]["n"] == 5                          # 전사 5명(K 충족)
    for name in ("김서연", "박지훈", "오지원", "한대표", "이한솔"):
        assert name not in body                                                             # 개인 이름 없음


def test_member_gets_only_summary_no_series(client, auth):
    out = an.analyze(client.app.state.ctx, _user(client, "u_me"),
                     {"op": "describe", "metric": "work_hours", "group_by": "week", "from": "2026-11-02", "to": "2026-11-29"})
    assert "by_week" not in out and "stats" in out and out["stats"]["n"] == 4


def test_minimum_group_size_blocks_small_orgs(client, auth):
    ctx = client.app.state.ctx
    # 조직별: 직접 소속이 5명 미만인 조직은 결과에서 빠진다(시드 기준 모두 5명 미만) → 대상 없음
    out = an.analyze(ctx, _user(client, "u_fm"), {"op": "describe", "metric": "work_hours", "group_by": "org", "from": "2026-11-16", "to": "2026-11-22"})
    assert "error" in out and "5명" in out["error"]
    # 조직 관리자는 담당 3명뿐이라 주 단위 집계도 막힌다
    out = an.analyze(ctx, _user(client, "u_tl"), {"op": "describe", "metric": "work_hours", "group_by": "week", "from": "2026-11-16", "to": "2026-11-22"})
    assert "error" in out and "5명 미만" in out["error"]


def test_sales_is_reported_unavailable_and_period_limits(client, auth):
    ctx = client.app.state.ctx
    out = an.analyze(ctx, _user(client, "u_owner"), {"op": "describe", "metric": "sales", "from": "2026-11-01", "to": "2026-11-29"})
    assert "매출 데이터가 아직" in out["error"]
    out = an.analyze(ctx, _user(client, "u_owner"), {"op": "describe", "metric": "work_hours", "from": "2020-01-01", "to": "2026-11-29"})
    assert "최대 26주" in out["error"]
    out = an.analyze(ctx, _user(client, "u_owner"), {"op": "median", "metric": "work_hours", "from": "2026-11-01", "to": "2026-11-29"})
    assert "error" in out


def test_correlate_and_diff_outputs(client, auth):
    ctx = client.app.state.ctx
    out = an.analyze(ctx, _user(client, "u_owner"), {"op": "correlate", "metric": "work_hours", "metric_y": "present_days", "group_by": "week",
                                                     "from": "2026-11-02", "to": "2026-11-29"})
    assert out["correlation"]["n"] == 4 and "r" in out["correlation"] and out["correlation"]["note"]
    out = an.analyze(ctx, _user(client, "u_owner"), {"op": "diff", "metric": "work_hours", "group_by": "week",
                                                     "from": "2026-11-16", "to": "2026-11-22", "from_b": "2026-11-23", "to_b": "2026-11-29"})
    assert "difference" in out and out["difference"]["a"]["n"] == 1 and out["difference"]["b"]["n"] == 1      # 주 단위 n = 비교 주 수
    assert out["difference"]["diff"] is not None


def _user(client, uid):
    return client.app.state.ctx.repo.get("users", uid)


class ScriptedAI:
    """분류는 INTERNAL 로 답하고, 분석 단계는 미리 정한 응답을 순서대로 돌려준다."""

    def __init__(self, script):
        self.script, self.calls = list(script), []

    def complete(self, system, messages, tools=None, max_tokens=500):
        if "질문 분류기" in system:
            return {"text": "INTERNAL", "tool": None, "tool_uses": [], "blocks": [], "usage": {"input_tokens": 5, "output_tokens": 1}}
        self.calls.append({"messages": json.loads(json.dumps(messages)), "tools": tools})
        return self.script.pop(0)

    def stream(self, *a, **k):
        raise AssertionError("분석 경로는 스트리밍하지 않는다")


def _tool(name, inp, tid):
    return {"text": "", "tool": {"name": name, "input": inp}, "tool_uses": [{"id": tid, "name": name, "input": inp}],
            "blocks": [{"type": "tool_use", "id": tid, "name": name, "input": inp}], "usage": {"input_tokens": 100, "output_tokens": 20}}


def _final(text):
    return {"text": text, "tool": None, "tool_uses": [], "blocks": [{"type": "text", "text": text}], "usage": {"input_tokens": 200, "output_tokens": 50}}


def test_my_ai_tool_loop_returns_aggregates_and_counts_once(client, auth):
    ai = ScriptedAI([
        _tool("analyze_data", {"op": "describe", "metric": "work_hours", "group_by": "week", "from": "2026-11-16", "to": "2026-11-22"}, "t1"),
        _final("11/16 주 전사 평균 실근무는 약 40시간입니다(표본 1주, n=5)."),
    ])
    client.app.state.ctx.ai = ai
    h = auth("u_fm")
    j = client.post("/bot/message", json={"text": "이번 주 전사 근무시간 평균 알려줘", "history": []}, headers=h).json()
    assert j["route"] == "internal" and "평균" in j["reply"] and j["usage"]["used"] == 1           # 내부 호출이 2번이어도 1건
    sent = json.dumps(ai.calls[1]["messages"], ensure_ascii=False)                                 # 두 번째 호출에 보낸 내용
    assert '"type": "tool_result"' in sent and 'stats' in sent and "김서연" not in sent and "E-0021" not in sent
    assert any(t["name"] == "analyze_data" for t in ai.calls[0]["tools"])
    assert any("외부 처리 안내" in n and "보내지 않은 내용" in n for n in j["notes"])      # 외부 전송 안내는 별도 메시지로
    assert not any(t["name"] == "web_search" for t in ai.calls[0]["tools"])                        # 웹 검색 도구는 분석 경로에 없음


def test_my_ai_proposal_is_only_suggested_never_executed(client, auth):
    ai = ScriptedAI([
        _tool("propose_command", {"command": "/연차", "args": "2026-12-01", "summary": "12월 1일 연차 신청"}, "p1"),
        _final("12월 1일 연차 신청을 제안드립니다. [실행]을 눌러 주세요."),
    ])
    client.app.state.ctx.ai = ai
    h = auth("u_me")
    j = client.post("/bot/message", json={"text": "우리 팀 일정 보고 12월 1일 연차 쓰고 싶어", "history": []}, headers=h).json()
    assert j["route"] == "internal" and j["proposal"]["command"] == "/연차"
    assert client.get("/leaves", headers=h).json() == []                                        # 실행되지 않음
