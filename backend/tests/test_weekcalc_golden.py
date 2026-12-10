"""프로토타입 시드 기준 골든 값 일치.
김서연 11/16 주: 실근무 47.5h, 초과 7.5h(1.5배 6.0h + 2배 1.5h), 환산 12.0h / 11/23 주: 실근무 32.3h, 소정 40.0h, 초과 0
오지원 11/16 주: 시급 18,000원, 토요일 5h 초과 → 7.5h 환산 → 135,000원
"""
from app.services.attendance_service import calc_week
from app.services.settings_service import load_cfg


def week(ctx, uid, mon):
    return calc_week(ctx, load_cfg(ctx.repo), ctx.repo.get("users", uid), mon)


def test_kim_week_1116(ctx):
    w = week(ctx, "u_me", "2026-11-16")
    assert w["worked"] == 2850          # 47.5h = 32.0 + 12.5 + 3.0
    assert w["sched"] == 2400
    assert w["ot_min"] == 450           # 7.5h = 금 4.5h + 일 3.0h
    assert (w["m15"], w["m20"]) == (360, 90)
    assert w["wh"] == 12.0
    assert w["mode"] == "comp"
    by_day = {r["day"]: r for r in w["rows"]}
    assert by_day["2026-11-20"]["ot"] == 270 and by_day["2026-11-20"]["net"] == 750
    assert by_day["2026-11-22"]["ot"] == 180 and by_day["2026-11-22"]["hol"] is True


def test_kim_week_1123_before_today(ctx):
    w = week(ctx, "u_me", "2026-11-23")
    assert w["worked"] == 24 * 60 + 500  # 직출·직퇴(09:50~19:10) = 560분 - 휴게 60분
    assert w["sched"] == 2400
    assert w["ot_min"] == 0


def test_fm_pay_mode_amount(ctx):
    w = week(ctx, "u_fm", "2026-11-16")
    assert w["mode"] == "pay"
    assert w["worked"] == 2400 + 300     # 월~금 8h x5 + 토 09~15시(휴게 60분 차감)
    assert (w["m15"], w["m20"]) == (300, 0)
    assert w["wage"] == {"w": 18000.0, "min": False}
    assert w["amount"] == 135000


def test_field_regime_fixed_hours_and_approved_ot(ctx):
    base = week(ctx, "u_jh", "2026-11-23")
    assert base["worked"] == 3 * 480     # 외근은 기록 1건 이상이면 일 근무시간 고정 인정
    ctx.repo.update("ot_requests", ctx.repo.find("ot_requests")[0]["id"], {"status": "승인"})
    assert week(ctx, "u_jh", "2026-11-23")["worked"] == 3 * 480 + 180   # 승인된 초과 신청분만 가산


def test_min_wage_applies_when_no_wage(ctx):
    w = week(ctx, "u_me", "2026-11-16")
    assert w["wage"] == {"w": 10320.0, "min": True}
