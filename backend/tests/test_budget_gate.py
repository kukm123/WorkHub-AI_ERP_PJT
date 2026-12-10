"""예산 배분·원장·80% 경고, 단계 게이트, 완료 점검, 결재선, 마감일 해석(순수 함수)."""
from app.domain import approval_flow as AF
from app.domain import budget as B
from app.domain import close_check as C
from app.domain import phase_gate as G
from app.domain.nlparse import parse_due


def test_allocate_sums_to_total():
    rows = B.allocate(200_000_001, {"labor": 55, "out": 20, "mat": 17, "ovh": 8})
    assert sum(r["alloc"] for r in rows) == 200_000_001
    assert [r["k"] for r in rows] == ["labor", "out", "mat", "ovh"]


def test_compose_overhead_is_twelve_percent():
    assert B.compose(88, 0, 0, 0) == {"total": 100, "amounts": {"labor": 88, "mat": 0, "out": 0, "etc": 0, "ovh": 12}}
    made = B.compose(54_000_000, 10_000_000, 6_000_000, 2_000_000)
    assert made["total"] == 81_818_182 and made["amounts"]["ovh"] == 9_818_182
    rows = B.from_amounts(made["amounts"])
    assert [r["k"] for r in rows] == ["labor", "out", "mat", "etc", "ovh"]
    assert sum(r["alloc"] for r in rows) == 81_818_182
    assert B.compose(0, 0, 0, 0)["total"] == 0
    assert B.total_of({"amounts": made["amounts"], "budget": 1}) == 81_818_182
    assert B.total_of({"budget": 200}) == 200_000_000


def test_split_errors():
    assert B.split_errors({"labor": 55, "out": 20, "mat": 17, "ovh": 8}) == []
    assert "합계가 90%" in B.split_errors({"labor": 55, "out": 20, "mat": 7, "ovh": 8})[0]
    assert B.split_errors({"labor": -1, "out": 20, "mat": 73, "ovh": 8})


def test_ledger_and_warn():
    led = [{"k": "mat", "kind": "spend", "amount": 70}, {"k": "mat", "kind": "return", "amount": 30}]
    assert B.spent_by(led)["mat"] == 70          # 반납은 사용액이 아님
    assert B.can_spend(100, 70, 30) and not B.can_spend(100, 70, 31) and not B.can_spend(100, 0, 0)
    assert B.crossed_warn(100, 70, 85) and not B.crossed_warn(100, 85, 90) and not B.crossed_warn(100, 10, 79)


def test_gate_items_and_advance():
    tasks = [{"status": "done"}, {"status": "doing"}]
    orders = [{"status": "입고완료"}, {"status": "요청"}, {"status": "반려"}]
    items = G.gate_items(tasks, orders, [])
    assert [(i["n"], i["ok"]) for i in items] == [(1, False), (1, False), (0, True)]
    ph = G.init_phases("SI", 1)
    assert G.current(ph) == 1 and ph[0]["status"] == "완료"
    nx = G.advance(ph, 1)
    assert G.current(nx) == 2 and ph[1]["status"] == "진행"      # 원본은 그대로


def test_close_checks_and_force():
    ph = [{"name": n, "status": s} for n, s in (("a", "완료"), ("b", "완료"), ("c", "진행"))]
    chk = C.checks(ph, [{"status": "done"}], [], [{"status": "대기"}])
    assert [c["ok"] for c in chk] == [True, True, True, False]
    assert C.ready_errors(chk, [True, True], "") and not C.ready_errors(chk, [True, True], "고객 요청 조기 종료")
    assert C.ready_errors(chk, [True, False], "고객 요청 조기 종료")
    assert C.ready_errors(chk, [True, True], "짧음 ")       # 공백 빼고 5자 미만


def test_approval_line_and_decide():
    line = AF.build_line("me", "tl", "fm", "t0")
    assert [s["role"] for s in line] == ["기안", "팀장 검토", "재무 결재"]
    assert [s["role"] for s in AF.build_line("me", "fm", "fm", "t0")] == ["기안", "팀장 검토·재무 결재"]
    assert len(AF.build_line("fm", "fm", "fm", "t0")) == 1            # 본인뿐 → 결재 단계 없음
    try:
        AF.decide(line, "fm", True, "t1")
        raise AssertionError("차례가 아닌데 결재됨")
    except PermissionError:
        pass
    l2, st = AF.decide(line, "tl", True, "t1")
    assert st == AF.LIVE and AF.pending(l2)["uid"] == "fm"
    l3, st = AF.decide(l2, "fm", True, "t2")
    assert st == "승인" and AF.pending(l3) is None
    _, st = AF.decide(line, "tl", False, "t1", "사유")
    assert st == "반려"
    assert AF.doc_no("reg", "2026", [{"no": "BR-2026-0405"}, {"no": "CR-2026-0410"}]) == "BR-2026-0406"
    assert AF.doc_no("close", "2026", []) == "CR-2026-0401"


def test_parse_due():
    today = "2026-11-27"      # 금요일
    assert parse_due("12/20", today) == "2026-12-20"
    assert parse_due("1/5", today) == "2027-01-05"
    assert parse_due("내일", today) == "2026-11-28"
    assert parse_due("월요일", today) == "2026-11-30"
    assert parse_due("금", today) == "2026-12-04"          # 오늘이 금요일이면 다음 주
    assert parse_due("2026-12-01", today) == "2026-12-01"
    assert parse_due("13/40", today) is None and parse_due("언젠가", today) is None
