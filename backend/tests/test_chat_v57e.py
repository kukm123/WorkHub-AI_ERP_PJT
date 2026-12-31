"""v5.7e 재점검: (1) 서버 조회 허용이 꺼져 있고 화면 투두 자료가 오지 않으면 '남은 할 일이 없습니다'라고 하지 않는다(자료 없음 ≠ 빈 목록),
오늘 안내 카드의 투두가 오면 카드와 같은 수로 답한다. (2) 프로젝트 스레드 목록 번호는 프로젝트를 넘어 이어지고, 고르면 그 줄의 프로젝트·스레드가 열린다."""
from app.services import list_pick as LP


def _say(client, h, text, hist=None, local=None):
    r = client.post("/bot/message", json={"text": text, "history": (hist or [])[-10:], "local": local or {}}, headers=h)
    assert r.status_code == 200, r.text
    reply = r.json()["reply"]
    if hist is not None:
        hist += [{"role": "user", "text": text}, {"role": "assistant", "text": reply}]
    return reply


def test_todo_without_screen_data_is_not_none(client, auth, ctx):
    h = auth("u_me")
    assert not ctx.repo.get("users", "u_me").get("ai_share")
    assert client.get("/me/briefing", headers=h).json()["todo_count"] == 2                          # 오늘 안내: 투두 2개
    for q in ("오늘 할 일 알려줘", "이번주 내 투두와 캘린더 일정은?"):
        r = _say(client, h, q)
        assert "남은 할 일이 없습니다" not in r and "확인할 수 없습니다" in r and "캘린더근태 탭을 한 번 열면" in r and "서버 조회 허용" in r, r
    assert "일정이 없습니다" not in _say(client, h, "이번주 내 투두와 캘린더 일정은?")                         # 일정도 '없다'고 하지 않음


def test_todo_from_brief_card_matches_briefing(client, auth):
    h = auth("u_me")
    b = client.get("/me/briefing", headers=h).json()
    r = _say(client, h, "오늘 할 일 알려줘", local={"todo": b["todos"], "todo_src": "brief", "todo_count": b["todo_count"]})
    assert "오늘 안내 기준 남은 할 일 2개입니다." in r and "고객사 견적서 검토" in r and "주간 업무보고 작성" in r
    r = _say(client, h, "오늘 할 일 알려줘", local={"todo": b["todos"][:1], "todo_src": "brief", "todo_count": 2})
    assert "2개" in r and "외 1개는 캘린더근태 탭에서" in r                                               # 카드에 앞 몇 개만 있을 때


def test_todo_screen_list_empty_vs_loaded_and_shared(client, auth, ctx):
    h = auth("u_me")
    assert "남은 할 일이 없습니다." in _say(client, h, "오늘 할 일 알려줘", local={"todo": []})                # 정말 빈 목록
    r = _say(client, h, "오늘 할 일 알려줘", local={"todo": [{"title": "고객사 견적서 검토"}, {"title": "주간 업무보고 작성"}]})
    assert "남은 할 일 2개입니다." in r and "오늘 안내 기준" not in r                                     # 캘린더근태 탭 자료
    ctx.repo.update("users", "u_me", {"ai_share": True})
    r = _say(client, h, "오늘 할 일 알려줘")
    assert "남은 할 일 2개입니다." in r and "고객사 견적서 검토" in r                                     # 서버 조회 허용: 탭 없이


def test_brief_source_cannot_widen_other_topics(client, auth):
    h = auth("u_me")                                                                                 # 투두 표시만 바뀌고 근태·휴가 범위는 그대로
    assert _say(client, h, "연장 신청 내역", local={"todo_src": "brief", "todo_count": 2, "todo": []}) == _say(client, h, "연장 신청 내역")


def test_thread_list_numbers_continue_across_projects(client, auth):
    h, hist = auth("u_jh"), []
    r = _say(client, h, "프로젝트 스레드 보여줘", hist)
    assert "1. # 전체 · PJT-2026-022 현장점검 모바일앱" in r and "2. # 전체 · PJT-2026-014 통합 ERP 고도화" in r and "3. # 인프라 기술 · PJT-2026-014" in r
    assert r.count("1. ") == 1                                                                       # 번호가 프로젝트마다 다시 시작하지 않음
    two = _say(client, h, "2번", list(hist))
    assert "PJT-2026-014 통합 ERP 고도화 # 전체" in two and "현장점검" not in two                          # 화면 두 번째 줄
    one = _say(client, h, "1번", list(hist))
    assert "PJT-2026-022 현장점검 모바일앱 # 전체" in one
    three = _say(client, h, "3번", list(hist))
    assert "# 인프라 기술" in three and "PJT-2026-014" in three
    assert "목록에 없습니다" in _say(client, h, "4번", list(hist))


def test_old_answer_with_repeated_numbers_uses_screen_order():
    old = ("📁 **PJT**\nPJT-2026-022 현장점검 모바일앱 스레드 1개입니다.\n1. # 전체 · 글 2\n\n"
           "PJT-2026-014 통합 ERP 고도화 스레드 2개입니다.\n1. # 전체 · 글 5\n2. # 인프라 기술 · 글 2")
    hist = [{"role": "user", "text": "프로젝트 스레드 보여줘"}, {"role": "assistant", "text": old}]
    assert LP.resolve("2번", hist)["item"] == "# 전체 · 글 5"                                          # 번호가 겹친 예전 답: 화면 순서
    assert LP.resolve("1번", [{"role": "user", "text": "프로젝트 리스트 보자"},
                             {"role": "assistant", "text": "📁 **PJT**\n1. PJT-2026-022 현장점검 모바일앱\n2. PJT-2026-014 통합 ERP 고도화"}])["n"] == 1
