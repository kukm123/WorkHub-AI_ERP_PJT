"""v5.2 종합 수정 회귀(기준일 2026-12-26 토요일, 주는 월요일 시작).
- 계획 문구('[schedule 조회 필요: …]' 등): 서버가 조회 → 안 되면 tool_choice 재호출 → 그래도 안 되면 문장에 맞는 조회를 서버가 실행.
- 상대 날짜: 다음 주·담주·지난주·저번 주 + 요일을 서버가 계산하고, 모델이 넘긴 날짜·답 문구를 바로잡는다.
- 반차 0.5일, 연장 사유, 도구 이름·구역 이름·영어 계획 문장 제거.
실제 하이쿠 판단은 여기서 볼 수 없어 모델 출력을 스크립트로 흉내 낸다(ScriptAI).
"""
import json

import pytest
from test_bot import FakeAI, say

from app.agent import followup, prompts
from app.domain import relweek as RW
from app.services import chat_guard as CG

TODAY = "2026-12-26"


class PlanAI(FakeAI):
    """시스템 답 호출마다 steps 를 하나씩 쓴다. dict = 도구 호출, str = 글, tuple = (글, 도구) 같은 라운드에 둘 다.
    tool_choice 와 도구 결과를 기록한다."""

    def __init__(self, *steps):
        super().__init__(text="")
        self.steps, self.results, self.choices = list(steps), [], []

    def stream(self, system, messages, tools=None, max_tokens=600, tool_choice=None):
        if "기타 도우미" in system or "범용 도우미" in system:
            yield from super().stream(system, messages, tools, max_tokens, tool_choice)
            return
        self.calls.append({"system": system, "messages": messages, "tools": tools, "kind": "system"})
        self.choices.append(tool_choice)
        last = messages[-1]["content"] if messages else ""
        if isinstance(last, list):
            self.results += [json.loads(b["content"]) for b in last if b.get("type") == "tool_result"]
        step = self.steps.pop(0) if self.steps else ""
        parts = step if isinstance(step, tuple) else (step,)
        for i, p in enumerate(parts):
            if isinstance(p, dict):
                yield {"type": "tool", "id": f"t{len(self.calls)}_{i}", "name": p["name"], "input": p.get("input") or {}}
            elif p:
                yield {"type": "text", "text": p}
        yield {"type": "usage", "in": 10, "out": 5}


@pytest.fixture
def day(ctx):
    ctx.clock.set("2026-12-26T10:00:00")
    return ctx


def _run(client, ctx, h, text, *steps, history=None):
    ctx.ai = PlanAI(*steps)
    return say(client, h, text, history), ctx.ai


def _clean(reply):
    assert "조회 필요" not in reply and "호출 필요" not in reply and not CG.PLAN.search(reply) and "[현재 정보]" not in reply, reply
    assert "lookup_" not in reply and "propose_" not in reply and "make_dashboard" not in reply, reply


# ---------- 날짜 계산 ----------
def test_relweek_dates_follow_monday_weeks():
    assert RW.week_range(TODAY, 0) == ("2026-12-21", "2026-12-27")
    assert RW.week_range(TODAY, 1) == ("2026-12-28", "2027-01-03")
    assert RW.week_range(TODAY, -1) == ("2026-12-14", "2026-12-20")
    for t, d in (("다음 주 월요일", "2026-12-28"), ("담주 화요일", "2026-12-29"), ("다음주 수요일", "2026-12-30"),
                 ("저번 주 금요일", "2026-12-18"), ("이번 주 목요일", "2026-12-24"), ("다다음 주 월요일", "2027-01-04")):
        assert RW.rel_day(t, TODAY) == d, t
    assert RW.text_range("담주 일정", TODAY) == ("2026-12-28", "2027-01-03")
    assert RW.text_range("지난주 근무", TODAY) == RW.text_range("저번 주 근무", TODAY) == ("2026-12-14", "2026-12-20")
    assert RW.text_range("전주 대비", TODAY) is None
    t = RW.table(TODAY)
    assert "다음 주(담주·차주) 2026-12-28~2027-01-03" in t and "수 2026-12-30" in t and "지난주(저번 주·전주) 2026-12-14~2026-12-20" in t


def test_followup_next_week_wednesday_is_dec_30():
    assert followup._span_date("다음 주 수요일", TODAY, [])[0] == "2026-12-30"
    assert followup._span_date("담주 월요일", TODAY, [])[0] == "2026-12-28"
    assert followup._span_date("다다음주 월요일", TODAY, [])[0] == "2027-01-04"


def test_followup_leave_answer_next_week_wednesday(client, auth, day):
    h = auth("u_me")
    hist = [{"role": "user", "text": "연차 쓰고 싶어"}, {"role": "assistant", "text": "어느 날 연차를 쓰실까요?"}]
    j, _ = _run(client, day, h, "다음 주 수요일", history=hist)
    assert j["proposal"]["args"] == "2026-12-30" and "12월 30일(수)" in j["proposal"]["summary"]


def test_followup_half_day_title_is_half(client, auth, day):
    h = auth("u_me")
    hist = [{"role": "user", "text": "오전반차 쓸래"}, {"role": "assistant", "text": "어느 날 오전반차를 쓰실까요?"}]
    j, _ = _run(client, day, h, "다음 주 화요일", history=hist)
    assert j["proposal"]["command"] == "/오전반차" and "0.5일" in j["proposal"]["summary"] and "0.5일" in j["reply"]


def test_prompt_has_relative_table_and_rules():
    s = prompts.build(TODAY, 6, "10:00", "주40", "기록 없음", 10, 4, "")
    assert "다음 주(담주·차주) 2026-12-28~2027-01-03" in s and "지난주(저번 주·전주) 2026-12-14~2026-12-20" in s
    assert "한국어로만" in s and "대괄호 메모로 적지 마세요" in s and "구역 이름" in s
    assert "late_days" in s and "late_min" in s                       # 지각은 week 조회
    assert "반차는 0.5일" in s and "'사유'라는 말이 없어도" in s
    assert "주말·공휴일에도 일정은 등록할 수 있습니다" in s
    assert "'연차'라고 말했으면 종일 연차 1일" in s and "'반차'라고만 해서 어느 쪽인지 모를 때만 되물으세요" in s   # 유지


# ---------- 계획 문구 ----------
def test_plan_schedule_is_looked_up_by_server(client, auth, day):
    j, ai = _run(client, day, auth("u_me"), "내일 일정 알려줘",
                 "[schedule 조회 필요: 2026-12-27 ~ 2026-12-27]", "내일(12/27) 일정은 없습니다.")
    assert ai.results[0]["topic"] == "schedule" and ai.results[0]["from"].startswith("2026-12-27")
    _clean(j["reply"])
    assert "없습니다" in j["reply"]


def test_plan_todo_then_stalling_answer_is_replaced(client, auth, day):
    j, ai = _run(client, day, auth("u_me"), "이번 주 할 일 보여줘", "[todo 조회 필요]", "조회해 드릴게요.")
    assert ai.results[0]["topic"] == "todo"
    _clean(j["reply"])
    assert "할 일" in j["reply"] and "조회해 드릴게요" not in j["reply"]
    assert len(ai.calls) == 2                                          # 되묻지 않고 한 번 조회로 끝


def test_plan_expense_month(client, auth, day):
    j, ai = _run(client, day, auth("u_me"), "이번 달 경비 얼마야", "[lookup_my_info 호출 필요 — 이번 달 경비 조회]", "")
    r = ai.results[0]
    assert r["topic"] == "expense" and r["from"].startswith("2026-12-01") and r["to"].startswith("2026-12-31")
    _clean(j["reply"])
    assert "경비" in j["reply"]


def test_plan_expense_with_range(client, auth, day):
    j, ai = _run(client, day, auth("u_me"), "이번 달 경비", "[expense 조회 필요: 2026-12-01 ~ 2026-12-31]", "근태 탭을 보세요.")
    assert ai.results[0]["topic"] == "expense"
    _clean(j["reply"])
    assert "근태 탭" not in j["reply"] and "경비" in j["reply"]


def test_plan_stock_item_and_list(client, auth, day):
    j, ai = _run(client, day, auth("u_me"), "A4 용지 몇 개 남았어", "[lookup_stock 조회 필요: q=A4 용지]", "")
    assert ai.results[0]["q"] == "A4 용지"
    _clean(j["reply"])
    j, ai = _run(client, day, auth("u_me"), "재고 현황", "[lookup_stock 호출 필요 — 전체 재고 현황 조회]", "")
    assert "count" in ai.results[0]
    _clean(j["reply"])
    assert "재고" in j["reply"]


def test_plan_pjt(client, auth, day):
    j, ai = _run(client, day, auth("u_me"), "참여 중인 프로젝트 알려줘", "[lookup_pjt 호출 필요 — 진행 현황]", "")
    assert ai.results[0]["count"] >= 1
    _clean(j["reply"])
    assert "PJT-2026-022" in j["reply"]                                 # 버튼 조회와 같은 서버 결과
    j, ai = _run(client, day, auth("u_me"), "내 PJT", "[lookup_pjt 조회 필요]", "")
    _clean(j["reply"])
    assert "프로젝트" in j["reply"]


def test_plan_last_week_late(client, auth, day):
    j, ai = _run(client, day, auth("u_me"), "지난주 지각 있었어?", "[week 조회 필요: 지난주 월~일 2026-12-14 ~ 2026-12-20]", "")
    r = ai.results[0]
    assert r["topic"] == "week" and r["from"].startswith("2026-12-14") and r["to"].startswith("2026-12-20")
    _clean(j["reply"])
    assert "지각" in j["reply"] or "기록이 없습니다" in j["reply"] or "확인할 수 없습니다" in j["reply"]    # v5.7e 화면 자료 없음: 없다고 하지 않음


def test_plan_entry_retries_with_tool_choice(client, auth, day):
    j, ai = _run(client, day, auth("u_me"), "회의록 정리 투두로 남겨줘", "[propose_entry 호출 필요 — 투두 등록 요청]",
                 {"name": "propose_entry", "input": {"type": "todo", "title": "회의록 정리"}}, "아래 양식을 확인하고 [입력]을 누르거나 '입력'이라고 답해 주세요.")
    assert ai.choices[:2] == [None, {"type": "any"}]
    assert j["proposal"]["entry"]["title"] == "회의록 정리"
    assert "호출 필요" not in j["reply"]


def test_plan_unreadable_then_server_guesses(client, auth, day):
    j, ai = _run(client, day, auth("u_me"), "이번 주 할 일 뭐야", "[내 정보 조회 필요]", "[내 정보 조회 필요]")
    assert ai.choices[:2] == [None, {"type": "any"}] and len(ai.calls) == 2
    _clean(j["reply"])
    assert "할 일" in j["reply"]


def test_plan_text_removed_when_card_already_shown(client, auth, day):
    j, ai = _run(client, day, auth("u_me"), "다음 주 월요일 연차 신청해줘",
                 ("[lookup_my_info 호출 필요 — 잔여 확인] 12월 28일(월) 연차 1일 신청을 제안드릴게요.",
                  {"name": "propose_command", "input": {"command": "/연차", "args": "2026-12-28", "summary": "12월 28일 연차 1일 신청"}}))
    assert j["proposal"]["command"] == "/연차" and j["proposal"]["args"] == "2026-12-28"
    _clean(j["reply"])
    assert len(ai.calls) == 1 and not ai.results                     # 계획 문구 때문에 조회·재호출하지 않음
    assert "반차" not in j["reply"]                                      # 반차인지 다시 묻지 않음


def test_preface_of_tool_round_is_not_sent(client, auth, day):
    j, ai = _run(client, day, auth("u_me"), "내일 일정 뭐 있어",
                 ("일정을 조회해 볼게요.", {"name": "lookup_my_info", "input": {"topic": "schedule", "from": "2026-12-27", "to": "2026-12-27"}}),
                 "내일 일정은 없습니다.")
    assert j["reply"] == "내일 일정은 없습니다."


def test_tool_and_section_names_and_english_are_removed(client, auth, day):
    j, _ = _run(client, day, auth("u_me"), "출근 찍혔나",
                "I will check the current info section before answering the user.\n[현재 정보]에 따르면 오늘 출근 기록이 없습니다.")
    assert j["reply"] == "오늘 출근 기록이 없습니다."
    j, _ = _run(client, day, auth("u_me"), "연차 며칠 남았어", "lookup_my_info 를 호출하지 않아도 연차 잔여는 [현재 정보] 기준 10일입니다.")
    _clean(j["reply"])
    assert "연차 잔여" in j["reply"] and "현재 정보" not in j["reply"]


# ---------- 날짜 보정 ----------
def test_next_week_wednesday_leave_args_and_summary_fixed(client, auth, day):
    j, _ = _run(client, day, auth("u_me"), "다음 주 수요일 연차 신청해줘",
                ("2027-01-06(수) 연차 1일 신청을 제안드릴게요.",
                 {"name": "propose_command", "input": {"command": "/연차", "args": "2027-01-06", "summary": "2027-01-06(수) 연차 1일 신청"}}))
    p = j["proposal"]
    assert p["args"] == "2026-12-30" and p["summary"] == "2026-12-30(수) 연차 1일 신청"
    assert "2026-12-30(수)" in j["reply"] and "2027-01-06" not in j["reply"]


def test_numeric_date_is_respected(client, auth, day):
    j, _ = _run(client, day, auth("u_me"), "12월 31일 연차",
                ("", {"name": "propose_command", "input": {"command": "/연차", "args": "2026-12-31", "summary": "12월 31일 연차 1일 신청"}}))
    assert j["proposal"]["args"] == "2026-12-31"


def test_half_day_summary_and_reply_use_half(client, auth, day):
    j, _ = _run(client, day, auth("u_me"), "담주 월요일 오전반차",
                ("12월 28일 오전반차 1일 신청을 제안드릴게요.",
                 {"name": "propose_command", "input": {"command": "/오전반차", "args": "2026-12-28", "summary": "12월 28일 오전반차 1일 신청"}}))
    assert j["proposal"]["summary"] == "12월 28일 오전반차 0.5일 신청"
    assert "0.5일" in j["reply"] and "1일" not in j["reply"].replace("0.5일", "")


def test_overtime_reason_without_keyword(client, auth, day):
    j, _ = _run(client, day, auth("u_me"), "내일 2시간 연장 배포 작업",
                ("", {"name": "propose_command", "input": {"command": "/연장", "args": "2026-12-27 2시간 배포 작업", "summary": "12월 27일 연장 2시간"}}))
    assert j["proposal"]["args"] == "2026-12-27 2시간 사유 배포 작업"
    assert CG._ot_reason("2026-12-27 19:00~21:00 서버 점검") == "2026-12-27 19:00~21:00 사유 서버 점검"
    assert CG._ot_reason("2026-12-27 2 사유 배포") == "2026-12-27 2 사유 배포"
    assert CG._ot_reason("2026-12-27 2") == "2026-12-27 2"


def test_lookup_range_fixed_for_last_week(client, auth, day):
    j, ai = _run(client, day, auth("u_me"), "저번 주 근무시간 알려줘",
                 {"name": "lookup_my_info", "input": {"topic": "week", "from": "2026-12-07", "to": "2026-12-13"}},
                 "지난주(12/7~12/13) 근무 기록입니다.")
    assert ai.results[0]["from"].startswith("2026-12-14") and ai.results[0]["to"].startswith("2026-12-20")
    assert "12/14~12/20" in j["reply"] and "12/7" not in j["reply"]


def test_entry_date_fixed_next_week_tuesday_meeting(client, auth, day):
    j, _ = _run(client, day, auth("u_me"), "다음 주 화요일 오후 2시에 내부 회의 잡아줘",
                {"name": "propose_entry", "input": {"type": "schedule", "title": "내부 회의", "date": "2027-01-05", "start_time": "14:00",
                                                    "scope": "내부", "event_kind": "사내미팅"}},
                "아래 양식을 확인하고 [입력]을 누르거나 '입력'이라고 답해 주세요.")
    e = j["proposal"]["entry"]
    assert (e["start"], e["startTime"], e["scope"], e["kind"]) == ("2026-12-29", "14:00", "내부", "사내미팅")


def test_schedule_on_holiday_gets_card(client, auth, day):
    j, _ = _run(client, day, auth("u_me"), "내일 오전 10시에 현장 점검 일정 잡아줘",
                {"name": "propose_entry", "input": {"type": "schedule", "title": "현장 점검", "date": "2026-12-27", "start_time": "10:00"}}, "")
    assert j["proposal"]["entry"]["start"] == "2026-12-27"               # 일요일이어도 일정은 카드


def test_reply_range_and_guard_helpers():
    assert CG.fix_reply("지난주(2026-12-07 ~ 2026-12-13) 기준", "지난주 근무", TODAY) == "지난주(2026-12-14~2026-12-20) 기준"
    assert CG.fix_reply("12월 21일 ~ 12월 27일 일정", "담주 일정", TODAY) == "12월 28일 ~ 1월 3일 일정"
    assert CG.want("오늘이랑 내일 일정", TODAY) is None                    # 상대 표현이 둘이면 모델 값을 존중
    assert CG.want("12/30 연차", TODAY) is None
    assert CG.guess("일정 등록해줘", TODAY) is None                         # 등록 문장은 조회로 바꾸지 않음


def test_auto_preview_does_not_save(client, auth):
    h = auth("u_me")
    before = client.get("/attendance/auto", headers=h).json()["lines"]
    r = client.post("/attendance/auto/preview", json={"args": "끄기"}, headers=h)
    assert r.status_code == 200 and r.json()["changed"] in (True, False) and r.json()["after"]
    assert client.get("/attendance/auto", headers=h).json()["lines"] == before          # 미리 보기는 저장하지 않음
    assert client.post("/attendance/auto/preview", json={"args": "출근=99:99"}, headers=h).status_code == 400


def test_unsupported_guidance_is_not_forced_into_tools(client, auth, day):
    j, ai = _run(client, day, auth("u_me"), "업무 기록 해줘", "업무 기록은 아직 지원하지 않습니다. 캘린더근태 탭에서 확인해 주세요.")
    assert len(ai.calls) == 1 and ai.choices == [None] and not ai.results          # 도구를 억지로 부르게 하지 않는다
    assert [a["kind"] for a in j["actions"]] == ["worklog"] and "지원하지 않" not in j["reply"]   # v5.3 업무 기록은 확인 카드로
