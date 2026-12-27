"""v5.4 재조정(기준일 2026-12-27 일요일, 주는 월요일 시작).
조회인지 실행인지를 먼저 정한다(chat_actions.is_query 한 곳): 조회 문장에는 확인 카드를 띄우지 않고 결과만 답한다.
그 밖에: 투두는 문장의 제목으로 좁힘 · 재고 이름의 숫자(A4) 유지 · 지난 날 출퇴근 조회(기본 응답) · 받침에 맞는 조사 ·
경비 빼기 카드 / 고치기 안내 · 경비 확정 버튼 이름 · PJT 는 채팅에서 등록하지 않는다고 말함.
저장은 확인 카드 뒤에만 한다: 여기서는 카드·답만 보고 저장 API 는 부르지 않는다.
"""
import pytest
from test_chat_guard import PlanAI

from app.domain.josa import ask_list, josa
from app.services import chat_actions as CA

TODAY = "2026-12-27"


@pytest.fixture
def sun(ctx):
    ctx.clock.set("2026-12-27T10:00:00")
    return ctx


def _say(client, h, text, history=None):
    r = client.post("/bot/message", json={"text": text, "history": history or []}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def _me(sun):
    return sun.repo.get("users", "u_me")


# ---------- 공통: 조회 / 실행 판정 ----------
QUERIES = {"업무 기록 있어?": "worklog_view", "지난주 업무 보고 알려줘": "worklog_view", "연차 취소한 거 있어?": "leave_view",
           "할 일 완료한 거 보여줘": "todo_view", "일정 삭제된 거 있어?": "event_deleted_view", "경비 결재 상태 알려줘": "expense_status",
           "결재 대기 중인 거 보여줘": "approval_view", "업무 기록 보여줘": "worklog_view"}
ACTIONS = {"투두 하나 완료 처리해 줘": "todo_done", "어제 등록한 일정 지워 줘": "event_delete", "다음 주 월요일 연차 취소해줘": "leave_cancel",
           "오늘 한 업무 기록해 줘": "worklog", "일일 업무보고 만들어 줘": "daily_report", "이번 달 경비 결재 올려 줘": "expense_close",
           "결재 승인해 줘": "approval_ok", "결재 반려해 줘": "approval_reject", "A4 용지 10개 입고해 줘": "stock_in",
           "12/16 택시 경비 빼 줘": "expense_delete", "12/16 택시 경비를 15000원으로 고쳐 줘": "expense_edit", "회의록 투두 완료": "todo_done"}


def test_query_or_action_decided_first():
    for s, k in QUERIES.items():
        assert CA.is_query(s) and CA.detect(s) == k, s
        assert [x for x, _ in CA.detect_all(s)] == [k], s
    for s, k in ACTIONS.items():
        assert not CA.is_query(s) and CA.detect(s) == k, s
    assert CA.is_query("완료한 투두 확인해 줘")                       # 묻는 말 뒤의 '해 줘'도 조회


def test_query_sentences_get_answers_not_cards(client, auth, sun):
    h = auth("u_me")
    for s in QUERIES:
        j = _say(client, h, s)
        assert not j["actions"] and not j["proposal"], s
        assert "할까요" not in j["reply"] and "[저장]" not in j["reply"] and "[확정]" not in j["reply"], (s, j["reply"])
    assert "저장된 업무 기록이 없습니다" in _say(client, h, "업무 기록 있어?")["reply"]
    r = _say(client, h, "지난주 업무 보고 알려줘")["reply"]
    assert "12/14(월)~12/20(일)" in r and "일일 업무보고가 없습니다" in r
    assert "볼 수 없습니다" in _say(client, h, "일정 삭제된 거 있어?")["reply"]
    assert "지울 내 일정" not in _say(client, h, "일정 삭제된 거 있어?")["reply"]
    assert "내 차례인 결재 문서가 없습니다" in _say(client, h, "결재 대기 중인 거 보여줘")["reply"]
    r = _say(client, h, "경비 결재 상태 알려줘")["reply"]
    assert "12월 경비는 아직 확정 전" in r and "한 줄로 담아" not in r


def test_query_views_list_saved_items(client, auth, sun):
    h = auth("u_me")
    me = _me(sun)
    client.post("/worklogs", headers=h, json={"date": "2026-12-16", "kind": "daily", "text": "주간 배포"})
    client.post("/worklogs", headers=h, json={"date": "2026-12-26", "kind": "log", "text": "배포 점검"})
    r = CA.resolve(sun, me, {}, TODAY, "지난주 업무 보고 알려줘")
    assert r.get("view") and "주간 배포" in r["none"] and "배포 점검" not in r["none"]
    assert "배포 점검" in CA.resolve(sun, me, {}, TODAY, "업무 기록 있어?")["none"]
    t = client.post("/todos", headers=h, json={"title": "회의록 정리"}).json()
    client.post("/todos", headers=h, json={"title": "택배 발송"})
    client.post(f"/todos/{t['id']}/toggle", headers=h)
    r = CA.resolve(sun, me, {}, TODAY, "할 일 완료한 거 보여줘")["none"]
    assert "완료한 투두 1건" in r and "회의록 정리" in r and "택배 발송" not in r
    lv = client.post("/leaves", headers=h, json={"date": "2026-12-29", "type": "연차", "hours": 8}).json()
    lid = (lv.get("ids") or [lv.get("id")])[0] if isinstance(lv, dict) else None
    lid = lid or sun.repo.find("leaves", {"uid": "u_me"})[0]["id"]
    assert "취소된 휴가 신청이 없습니다" in CA.resolve(sun, me, {}, TODAY, "연차 취소한 거 있어?")["none"]
    assert client.post(f"/leaves/{lid}/cancel", headers=h).status_code == 200
    r = CA.resolve(sun, me, {}, TODAY, "연차 취소한 거 있어?")["none"]
    assert "취소된 휴가 신청 1건" in r and "12/29" in r
    client.post("/expenses", headers=h, json={"date": "2026-12-16", "label": "택시", "amt": 12800, "on": True})
    client.post("/expenses", headers=h, json={"date": "2026-12-17", "label": "식대", "amt": 9000, "on": False})
    r = CA.resolve(sun, me, {}, TODAY, "경비 결재 상태 알려줘")["none"]
    assert "아직 확정 전" in r and "2건 중 체크 1건" in r and "12,800원" in r
    assert not client.get("/expenses", headers=h).json()["months"]


def test_model_card_on_query_sentence_is_dropped(client, auth, sun):
    h = auth("u_me")
    client.post("/worklogs", headers=h, json={"date": "2026-12-26", "kind": "log", "text": "배포 점검"})
    sun.ai = PlanAI({"name": "propose_action", "input": {"kind": "worklog"}}, "업무 기록 초안을 띄웠어요. [저장]을 눌러 주세요.")
    j = _say(client, h, "업무 기록 있어?")
    assert not j["actions"] and "배포 점검" in j["reply"] and "[저장]" not in j["reply"]
    t = client.post("/todos", headers=h, json={"title": "회의록 정리"}).json()
    client.post(f"/todos/{t['id']}/toggle", headers=h)
    sun.ai = PlanAI({"name": "propose_action", "input": {"kind": "todo_done"}}, "완료할까요?")
    j = _say(client, h, "할 일 완료한 거 보여줘")
    assert not j["actions"] and "회의록 정리" in j["reply"] and "완료할까요" not in j["reply"]
    r = CA.resolve(sun, _me(sun), {"kind": "event_delete"}, TODAY, "내일 일정 확인해 줘")
    assert r.get("lookup") and "카드" in CA.tool_result(r)["note"]


def test_action_sentences_still_cards(client, auth, sun):
    h = auth("u_me")
    client.post("/todos", headers=h, json={"title": "택배 발송"})
    assert [a["kind"] for a in _say(client, h, "투두 하나 완료 처리해 줘")["actions"]] == ["todo_done"]
    assert [a["kind"] for a in _say(client, h, "오늘 한 업무 기록해 줘")["actions"]] == ["worklog"]
    assert [a["kind"] for a in _say(client, h, "일일 업무보고 만들어 줘")["actions"]] == ["daily_report"]
    assert not [t for t in client.get("/todos", headers=h).json() if t.get("done")]
    assert not client.get("/worklogs", headers=h).json()


# ---------- 10. 투두는 문장의 제목으로 좁힌다(종류만 넘어와도) ----------
def test_todo_narrowed_by_title_even_with_kind(client, auth, sun):
    h = auth("u_me")
    me = _me(sun)
    client.post("/todos", headers=h, json={"title": "회의록 정리"})
    client.post("/todos", headers=h, json={"title": "택배 발송"})
    a = CA.resolve(sun, me, {"kind": "todo_done"}, TODAY, "회의록 투두 완료")["action"]
    assert [i["label"] for i in a["items"]] == ["회의록 정리"]
    r = CA.resolve(sun, me, {"kind": "todo_done"}, TODAY, "보고서 투두 완료")
    assert "'보고서' 남은 투두가 없습니다" in r["none"] and "택배" not in r["none"]
    assert "투두가 없습니다" in CA.resolve(sun, me, {"kind": "todo_delete"}, TODAY, "보고서 투두 지워 줘")["none"]
    labels = [i["label"] for i in CA.resolve(sun, me, {"kind": "todo_done"}, TODAY, "투두 하나 완료 처리해 줘")["action"]["items"]]
    assert {"회의록 정리", "택배 발송"} <= set(labels)                     # 제목이 없으면 남은 투두에서 고르게
    a = CA.resolve(sun, me, {"kind": "todo_done"}, TODAY, "남은 투두 중에 택배 완료 처리해 줘")["action"]
    assert [i["label"] for i in a["items"]] == ["택배 발송"]


# ---------- 4. 재고 이름의 숫자 ----------
def test_stock_name_keeps_digits(sun):
    me = _me(sun)
    assert "'A4 용지' 품목이 없습니다" in CA.resolve(sun, me, {}, TODAY, "A4 용지 10개 입고해 줘")["none"]
    assert "'A4 용지' 품목이 없습니다" in CA.resolve(sun, me, {}, TODAY, "A4 용지 2개 불출해 줘")["none"]
    assert "'토너' 품목이 없습니다" in CA.resolve(sun, me, {}, TODAY, "토너 3 입고해 줘")["none"]


# ---------- 5. 지난 날 출퇴근 조회(기본 응답) ----------
def test_fallback_past_punch_query_uses_that_day(client, auth, sun):
    h = auth("u_me")
    sun.repo.update("users", "u_me", {"ai_share": True})                 # v5.4c 서버 조회 허용을 켠 사람만 서버 기록
    assert sun.ai is None
    for iso, kind in (("2026-12-18T09:00:00+09:00", "in"), ("2026-12-18T18:27:00+09:00", "out")):
        sun.repo.add("punches", {"uid": "u_me", "t": iso, "kind": kind, "samples": [], "pos": None, "site": None, "site_name": "",
                                 "dist": None, "time_only": True, "status": "정상", "by": None, "reviewed": False}, prefix="p_")
    r = _say(client, h, "지난주 금요일 퇴근 기록 보여줘")["reply"]
    assert "18:27" in r and "12/18" in r
    r = _say(client, h, "지난주 목요일 출근 기록 보여줘")["reply"]
    assert "09:00" not in r and "18:27" not in r
    j = _say(client, h, "퇴근할게")
    assert "18:27" not in j["reply"]                                     # 명령은 기존 흐름(위치 확인)


# ---------- 7. 조사 · 반복 일정 ----------
def test_josa_and_repeat_question(client, auth, sun):
    assert josa("연차", "을/를") == "연차를" and josa("시간", "을/를") == "시간을"
    assert josa("업무 기록", "이/가") == "업무 기록이" and josa("일일 업무보고", "이/가") == "일일 업무보고가"
    assert ask_list(["반복 끝 날짜(예: 1월 말까지)", "시간(시작~종료, 또는 종일)"]) == "반복 끝 날짜와 시간을 알려 주세요."
    j = _say(client, auth("u_me"), "매주 월요일 회의 잡아줘")
    assert not j["proposal"] and j["reply"].startswith("반복 끝 날짜와 시간을 알려 주세요.") and "(를)" not in j["reply"]
    j = _say(client, auth("u_me"), "매주 월요일 10시 주간 회의 1월 25일까지 잡아줘")
    assert j["proposal"]["entry"]["dates"][-1] == "2027-01-25"
    from app.agent import fallback
    assert "(를)" not in fallback.reply("12/29 연차", TODAY, None)["reply"]


# ---------- 11·12. 경비 빼기 · 고치기 · 확정 버튼 이름 ----------
def test_expense_delete_card_and_edit_guidance(client, auth, sun):
    h = auth("u_me")
    me = _me(sun)
    x = client.post("/expenses", headers=h, json={"date": "2026-12-16", "label": "택시", "amt": 12800, "on": True}).json()
    client.post("/expenses", headers=h, json={"date": "2026-12-17", "label": "식대", "amt": 9000, "on": True})
    a = CA.resolve(sun, me, {}, TODAY, "12/16 택시 경비 빼 줘")["action"]
    assert a["kind"] == "expense_delete" and [i["id"] for i in a["items"]] == [x["id"]] and a["pick"] == 0
    assert len(client.get("/expenses", headers=h).json()["items"]) == 2                      # 확인 전 그대로
    assert "경비가 없습니다" in CA.resolve(sun, me, {}, TODAY, "12/20 택시 경비 빼 줘")["none"]
    r = CA.resolve(sun, me, {}, TODAY, "12/16 택시 경비를 15000원으로 고쳐 줘")
    assert "고칠 수 없습니다" in r["none"] and not r.get("action")
    j = _say(client, h, "12/16 택시 경비를 15000원으로 고쳐 줘")
    assert not j["actions"] and len(client.get("/expenses", headers=h).json()["items"]) == 2
    a = CA.resolve(sun, me, {}, TODAY, "이번 달 경비 결재 올려 줘")["action"]
    assert "[경비 내역으로 확정]" in a["note"]
    from app.services.bot_service import RUN_WORD
    assert RUN_WORD["expense_close"] == "[경비 내역으로 확정]"


# ---------- 8. PJT 는 채팅에서 등록하지 않는다 ----------
def test_pjt_says_not_registered_in_chat(sun):
    assert "채팅에서는 등록하지 않습니다" in CA.resolve(sun, _me(sun), {}, TODAY, "PJT 등록해 줘")["none"]
