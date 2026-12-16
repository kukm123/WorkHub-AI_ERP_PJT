"""휴가 되묻기 다음의 짧은 답(날짜·연차)은 그 신청을 잇고, 날을 물으면 그달 달력을 붙인다."""
from app.agent import followup
from app.domain.nlparse import parse_due

TODAY = "2026-12-16"
ASK = ("어느 날의 금요일인지 알려 주세요. 오늘(12/16) 이후 금요일은 12/18, 1/1(공휴일), 1/8, 1/15, 1/22입니다. "
       "반차인지 종일 연차인지도 함께 알려 주세요.")


def _hist(with_cmd=True):
    rows = []
    if with_cmd:
        rows.append({"role": "user", "text": "/연차 금요일"})
    rows.append({"role": "assistant", "text": ASK, "route": "system"})
    return rows


def test_parse_due_reads_korean_month_day():
    assert parse_due("12월 18일", TODAY) == "2026-12-18"
    assert parse_due("12월18일", TODAY) == "2026-12-18"
    assert parse_due("1월 1일", TODAY) == "2027-01-01"


def test_date_only_after_leave_ask_continues_annual_leave():
    hit = followup.resolve("12월 18일", _hist(), TODAY, set())
    assert hit["proposal"]["command"] == "/연차" and hit["proposal"]["args"] == "2026-12-18"
    assert "무엇을" not in hit["reply"]


def test_date_only_without_original_command_asks_the_type_only():
    hit = followup.resolve("12월 18일", _hist(False), TODAY, set())
    assert "proposal" not in hit and "종일 연차" in hit["reply"] and "무엇을" not in hit["reply"]
    nxt = _hist(False) + [{"role": "user", "text": "12월 18일"}, {"role": "assistant", "text": hit["reply"]}]
    done = followup.resolve("연차", nxt, TODAY, set())
    assert done["proposal"]["command"] == "/연차" and done["proposal"]["args"] == "2026-12-18"


def test_bare_date_is_not_a_leave_request():
    assert followup.resolve("12월 18일", [], TODAY, set()) is None
    assert followup.resolve("12월 18일 출근", _hist(), TODAY, set()) is None


def test_weekend_and_named_holiday_are_rejected_with_calendar():
    sun = followup.resolve("12월 20일", _hist(), TODAY, set())
    assert "proposal" not in sun and "휴일" in sun["reply"] and sun["pick"]["month"] == 12
    hol = followup.resolve("1월 1일", _hist(), TODAY, {"2027-01-01"})
    assert "proposal" not in hol and hol["pick"]["month"] == 1


def test_date_question_calendar_uses_the_month_being_discussed():
    assert followup.asks_date(ASK)
    pick = followup.picker_for(ASK, TODAY, {"2026-12-25"})
    assert pick["year"] == 2026 and pick["month"] == 12 and pick["off"] is True
    assert pick["marks"][0] == "2026-12-18" and "2026-12-16" not in pick["marks"]
    assert "2027-01-01" in pick["holidays"] and "2026-12-25" in pick["holidays"]
    assert not followup.asks_date("12월 18일 연차 신청을 제안드릴게요. 아래 [실행]을 눌러 주세요.")


