"""v5.7c my AI: 조회 목록에서 번호·이름으로 고른 뒤 이어 묻기, 대상이 하나면 바로 답하기, 구분 머리글(✅📅💰🏖️📁)·번호 목록.
AI 없이(기본 응답) 확인한다. 저장은 일어나지 않는다."""
import pytest

from app.agent import prompts
from app.services import list_pick as LP


@pytest.fixture
def me(client, auth, ctx):
    ctx.repo.update("users", "u_me", {"ai_share": True})
    return auth("u_me")


class Chat:
    def __init__(self, client, h):
        self.c, self.h, self.hist = client, h, []

    def say(self, t):
        r = self.c.post("/bot/message", json={"text": t, "history": self.hist[-10:]}, headers=self.h)
        assert r.status_code == 200, r.text
        j = r.json()
        self.hist += [{"role": "user", "text": t}, {"role": "assistant", "text": j["reply"]}]
        return j["reply"]


def test_project_list_then_pick_number(client, me, ctx):
    ch = Chat(client, me)
    r = ch.say("프로젝트 리스트 보자")
    assert r.startswith("📁 **PJT**") and "1. PJT-2026-022 현장점검 모바일앱" in r and "2. PJT-2026-014 통합 ERP 고도화" in r
    r = ch.say("1번")
    assert "이해하지 못" not in r and r.startswith("📁 **PJT**") and "PJT-2026-022 현장점검 모바일앱" in r and "통합 ERP" not in r
    assert "인건비 잔여" in r                                                   # 그 프로젝트 상세(예산 항목)
    r = ch.say("통합 ERP 고도화")                                                # 이름으로 골라도 같다
    assert "PJT-2026-014 통합 ERP 고도화" in r and "현장점검" not in r


def test_budget_question_many_then_pick(client, me):
    ch = Chat(client, me)
    r = ch.say("예산 잔액은?")
    assert "1. PJT-2026-022" in r and "몇 번 프로젝트" in r
    r = ch.say("2번")
    assert "PJT-2026-014 통합 ERP 고도화" in r and "- 인건비 배정 260,000,000원 · 사용 214,000,000원 · 잔여 46,000,000원" in r
    r = ch.say("1번")                                                           # 상세 답 뒤에도 앞 목록에서 다시 고름
    assert "PJT-2026-022 현장점검 모바일앱" in r and "잔여" in r
    r = ch.say("9번")
    assert "9번은 목록에 없습니다" in r and "1. PJT-2026-022" in r              # 지어내지 않고 다시 묻기
    r = ch.say("두 번째")
    assert "PJT-2026-014" in r


def test_single_open_project_answers_directly(client, me, ctx):
    ctx.repo.update("projects", "p_demo2", {"closed": True})                   # 진행 중은 통합 ERP 고도화 하나
    r = Chat(client, me).say("예산 잔액은?")
    assert "몇 번" not in r and "PJT-2026-014 통합 ERP 고도화" in r and "잔여 46,000,000원" in r


def test_section_heads(client, me):
    ch = Chat(client, me)
    r = ch.say("이번주 내 투두와 캘린더 일정은?")
    assert r.startswith("✅ **투두**") and "\n\n📅 **캘린더**" in r and "1. 주간 업무보고 작성" in r and "· " not in r
    assert ch.say("이번 달 경비 얼마").startswith("💰 **경비**")
    assert ch.say("연차 며칠 남았어").startswith("🏖️ **휴가**")
    assert ch.say("휴가 신청 내역 보여줘").startswith("🏖️ **휴가**")
    assert ch.say("참여 중인 프로젝트 상태 알려줘").startswith("📁 **PJT**")


def test_pick_kinds_and_guards():
    hist = [{"role": "user", "text": "내 투두 뭐 남았어"}, {"role": "assistant", "text": "✅ **투두**\n남은 할 일 2개입니다.\n1. 택배 발송\n2. 회의록 정리"}]
    p = LP.resolve("2번", hist)
    assert p["kind"] == "투두" and p["item"] == "회의록 정리"
    for t in ("네", "취소", "입력", "오늘 날씨 어때 정말 궁금하다 알려줘 제발 부탁해요"):
        assert LP.resolve(t, hist) is None, t
    assert LP.resolve("1번", [{"role": "assistant", "text": "목록 없음"}]) is None
    assert "1번" not in (LP.resolve("1번", []) or {})


def test_fallback_pick_todo_shows_line_without_saving(client, me, ctx):
    client.post("/todos", headers=me, json={"title": "택배 발송"})
    ch = Chat(client, me)
    r = ch.say("내 투두 뭐 남았어")
    assert "택배 발송" in r
    n = next(ln for ln in r.split("\n") if "택배 발송" in ln).split(".")[0]
    r = ch.say(f"{n}번")
    assert r.startswith("✅ **투두**") and "택배 발송" in r and "완료해 줘" in r
    assert not [t for t in client.get("/todos", headers=me).json() if t.get("done")]          # 고르기는 저장하지 않음


def test_prompt_allows_light_markdown():
    t = prompts.TEMPLATE
    assert "평문으로만" not in t and "✅ **투두**" in t and "📁 **PJT**" in t and "다시 묻지 말고" in t


def test_expense_close_reads_month_word(client, me, ctx):
    client.post("/expenses", headers=me, json={"date": "2026-12-16", "label": "택시", "amt": 12800})
    ch = Chat(client, me)
    r = ch.say("12월 경비 결재 올려 줘")                                       # 오늘(11/27)이 아닌 12월
    assert "12월" in r and "체크된 건이 없습니다" in r and not client.get("/expenses", headers=me).json()["months"]
