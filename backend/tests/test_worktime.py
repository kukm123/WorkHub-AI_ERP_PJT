"""자정 넘김, 휴게 겹침·미겹침, 외근 고정 인정, 공휴일·휴가일."""
from app.domain.dates import at_t
from app.domain.weekcalc import week_calc
from app.domain.worktime import cut_break, day_info

RG = {"id": "R1", "type": "fixed", "start": "09:00", "end": "18:00", "brk": 60, "brkAt": "12:00", "target": 40}
OT = {"thr": 40, "mult": 1.5, "holDays": [0], "band": {"from": "22:00", "to": "06:00", "mult": 2},
      "minWage": {"2026": 10320}, "expireMonths": 37}
CFG = {"orgs": [], "regimes": [RG], "sites": [{"id": "s", "name": "x", "lat": 0, "lng": 0, "r": 300}], "ot": OT,
       "holidays": ["2026-12-25"]}
HR = {"org": None, "site": "s"}


def P(i, kind, day, t, st="정상"):
    return {"id": i, "kind": kind, "t": at_t(day, t), "status": st}


def test_break_overlap_cut_exactly():
    assert cut_break([[540, 1080]], RG, False) == [[540, 720], [780, 1080]]       # 9~18시 → 12~13시 제외


def test_break_not_overlapping_deducted_from_end_if_4h_or_more():
    assert cut_break([[840, 1140]], RG, False) == [[840, 1080]]                    # 14~19시(5h): 끝에서 60분 차감
    assert cut_break([[840, 1020]], RG, False) == [[840, 1020]]                    # 3h 미만은 차감 없음


def test_overnight_session_counts_minutes_beyond_midnight():
    ps = [P("a", "in", "2026-11-18", "20:00"), P("b", "out", "2026-11-19", "02:00")]
    di = day_info(CFG, HR, "2026-11-18", ps, [])
    assert di["segs"] == [[1200, 1500]] and di["net"] == 300                      # 6h 중 휴게 60분을 끝에서 차감, 25:00까지
    assert day_info(CFG, HR, "2026-11-19", ps, [])["net"] == 0                    # 퇴근일에는 근무가 이중 집계되지 않음


def test_open_session_is_flagged_and_not_counted():
    di = day_info(CFG, HR, "2026-11-18", [P("a", "in", "2026-11-18", "09:00")], [])
    assert di["open"] is True and di["net"] == 0


def test_rejected_punches_excluded():
    ps = [P("a", "in", "2026-11-18", "09:00", "반려"), P("b", "out", "2026-11-18", "18:00")]
    assert day_info(CFG, HR, "2026-11-18", ps, [])["net"] == 0


def test_holiday_and_leave_reduce_scheduled_but_holiday_work_is_overtime():
    ps = [P("a", "in", "2026-12-25", "10:00"), P("b", "out", "2026-12-25", "15:00")]
    w = week_calc(CFG, HR, "2026-12-21", ps, [], {"2026-12-23"})
    assert w["sched"] == 480 * 3                      # 평일 5일 - 공휴일 1 - 휴가 1
    assert w["ot_min"] == 240 and w["m15"] == 240     # 공휴일 근무는 전부 초과 1.5배 (5h - 휴게 1h)


def test_night_band_double_rate():
    ps = [P("a", "in", "2026-11-23", "09:00"), P("b", "out", "2026-11-23", "23:00")]
    ps += [P("c", "in", "2026-11-24", "09:00"), P("d", "out", "2026-11-24", "18:00"),
           P("e", "in", "2026-11-25", "09:00"), P("f", "out", "2026-11-25", "18:00"),
           P("g", "in", "2026-11-26", "09:00"), P("h", "out", "2026-11-26", "18:00"),
           P("i", "in", "2026-11-27", "09:00"), P("j", "out", "2026-11-27", "18:00")]
    w = week_calc(CFG, HR, "2026-11-23", ps, [], set())
    # 월 09~23시(휴게 제외 13h) + 화~금 8h x4 = 45h → 누적 40h는 금요일 12시에 도달, 초과 5h는 13~18시(야간 아님)
    assert w["worked"] == 780 + 480 * 4
    assert (w["ot_min"], w["m15"], w["m20"]) == (300, 300, 0)


def test_free_regime_uses_weekly_target():
    cfg = {**CFG, "regimes": [{**RG, "type": "free", "target": 35}]}
    assert week_calc(cfg, HR, "2026-11-23", [], [], set())["sched"] == 35 * 60


# ===================== 외근직 · 지각/조퇴 · 모든 제도의 주간 근무시간 =====================
FIELD = {"id": "F", "type": "field", "start": "06:00", "end": "22:00", "brk": 0, "brkAt": "12:00", "target": 40}   # start·end = GPS 인정 시간대
FLEX = {"id": "X", "type": "flex", "start": "10:00", "end": "19:00", "brk": 60, "brkAt": "13:00", "target": 40}
FREE = {"id": "Z", "type": "free", "start": "00:00", "end": "24:00", "brk": 0, "brkAt": "12:00", "target": 40}


def cfg_of(rg):
    return {**CFG, "regimes": [rg]}


def day(rg, ps, d="2026-11-24", leaves=None, otreqs=None):
    return day_info(cfg_of(rg), HR, d, ps, otreqs or [], leaves)


def test_field_regime_one_gps_in_window_recognizes_whole_day():
    one = [P("a", "field", "2026-11-24", "10:30")]
    di = day(FIELD, one)
    assert di["net"] == 480 and di["field"] is True and (di["late"], di["early"]) == (0, 0)       # 8h = 주간 40h ÷ 5, 휴게 차감 없음
    assert day(FIELD, [P("a", "dirIn", "2026-11-24", "06:00")])["net"] == 480                    # 어떤 종류의 GPS 기록이든, 경계 포함
    assert day(FIELD, [P("a", "in", "2026-11-24", "22:00")])["net"] == 480
    assert day(FIELD, [P("a", "field", "2026-11-24", "22:01")])["net"] == 0                      # 인정 시간대 밖
    assert day(FIELD, [P("a", "field", "2026-11-24", "05:59")])["net"] == 480                    # 시작 전 GPS 도 1일 인정(06:00 이전 추가분은 신청 필수라 0)
    assert day(FIELD, [])["net"] == 0
    assert day(FIELD, [P("a", "field", "2026-11-24", "10:30", "반려")])["net"] == 0              # 반려된 기록은 제외
    many = [P("a", "field", "2026-11-24", "08:00"), P("b", "field", "2026-11-24", "15:00"), P("c", "field", "2026-11-24", "20:00")]
    assert day(FIELD, many)["net"] == 480                                                       # 여러 번이어도 하루 1일분


def test_recognized_day_is_weekly_hours_divided_by_five_only_for_field_regime():
    """v4.95 1일 근로시간(주간 ÷ 5) 자동 인정은 외근직만. 일반·시차·자율은 외근이 있어도 실제 출퇴근 시간."""
    ps = [P("a", "field", "2026-11-24", "10:00")]
    assert day({**FIELD, "target": 35}, ps)["net"] == 420                                       # 외근직: 35h ÷ 5 = 7h
    for rg in (RG, FLEX, FREE):
        assert day({**rg, "target": 35}, ps)["net"] == 0, rg["type"]                             # 출퇴근 없이 외근만 → 0
        d = day({**rg, "target": 35}, [P("i", "in", "2026-11-24", "09:00"), *ps, P("o", "out", "2026-11-24", "13:00")])
        assert d["field"] is True and 0 < d["net"] <= 240, rg["type"]                            # 09~13시 실제 시간(휴게 차감)


FIXED_RG = RG


def test_every_regime_has_weekly_hours_for_scheduled_time():
    for rg in (RG, FLEX, FIELD, FREE):
        w = week_calc(cfg_of({**rg, "target": 30}), HR, "2026-11-23", [], [], set())
        assert w["sched"] == 1800, rg["type"]                                                    # 모든 근로제도에 주간 근무시간 적용
        w = week_calc(cfg_of({**rg, "target": 30}), HR, "2026-11-23", [], [], {"2026-11-25"})
        assert w["sched"] == 1440, rg["type"]                                                    # 휴가 하루 → 4/5


def test_late_and_early_only_for_fixed_and_flex():
    assert day(RG, [P("a", "in", "2026-11-24", "09:30"), P("b", "out", "2026-11-24", "18:00")])["late"] == 30
    d = day(RG, [P("a", "in", "2026-11-24", "09:00"), P("b", "out", "2026-11-24", "17:20")])
    assert (d["late"], d["early"]) == (0, 40)
    d = day(FLEX, [P("a", "in", "2026-11-24", "10:10"), P("b", "out", "2026-11-24", "18:30")])
    assert (d["late"], d["early"]) == (10, 30)                                                   # 시차 근무는 자기 시각 기준
    for rg in (FIELD, FREE):                                                                     # 외근직·자율은 지각·조퇴 없음
        d = day(rg, [P("a", "in", "2026-11-24", "13:00"), P("b", "out", "2026-11-24", "14:00")])
        assert (d["late"], d["early"]) == (0, 0), rg["type"]
    assert day(RG, [P("a", "field", "2026-11-24", "09:30")])["late"] == 0                        # 외근한 날은 지각 아님


def test_late_early_skip_open_session_weekends_holidays_and_directs_count():
    assert day(RG, [P("a", "in", "2026-11-24", "09:40")]) ["early"] == 0                          # 퇴근 전(미퇴근)이면 조퇴 없음
    assert day(RG, [P("a", "in", "2026-11-24", "09:40")])["late"] == 40
    assert day(RG, [P("a", "in", "2026-11-28", "11:00"), P("b", "out", "2026-11-28", "12:00")], d="2026-11-28")["late"] == 0   # 토요일
    assert day(RG, [P("a", "in", "2026-12-25", "11:00"), P("b", "out", "2026-12-25", "15:00")], d="2026-12-25")["late"] == 0   # 공휴일
    d = day(RG, [P("a", "dirIn", "2026-11-24", "09:15", "확인대기"), P("b", "dirOut", "2026-11-24", "18:00", "확인대기")])
    assert d["late"] == 15                                                                       # 직출근도 지각 판정
    assert day(RG, [P("a", "in", "2026-11-24", "09:45", "반려"), P("b", "out", "2026-11-24", "18:00", "반려")])["late"] == 0


def test_half_day_leave_moves_expected_times():
    am = {"2026-11-24": {"hours": 4, "am": True, "pm": False}}          # 오전반차: 점심(12:00~13:00) 뒤 13:00부터 근무
    d = day(RG, [P("a", "in", "2026-11-24", "13:10"), P("b", "out", "2026-11-24", "18:00")], leaves=am)
    assert (d["late"], d["early"]) == (10, 0)
    pm = {"2026-11-24": {"hours": 4, "am": False, "pm": True}}          # 오후반차: 12:00까지 근무
    d = day(RG, [P("a", "in", "2026-11-24", "09:00"), P("b", "out", "2026-11-24", "11:50")], leaves=pm)
    assert (d["late"], d["early"]) == (0, 10)
    full = {"2026-11-24": {"hours": 8, "am": True, "pm": True}}
    assert day(RG, [P("a", "in", "2026-11-24", "11:00")], leaves=full)["late"] == 0                # 종일 휴가면 판정 없음
    both = {"2026-11-24": {"hours": 8, "am": True, "pm": True}}
    assert day(RG, [], leaves=both)["net"] == 0


def test_field_regime_ot_request_adds_after_daily_hours():
    ot = [{"date": "2026-11-24", "status": "승인", "from": "20:00", "to": "22:00"}]
    d = day(FIELD, [P("a", "field", "2026-11-24", "10:00")], otreqs=ot)
    assert d["net"] == 480 + 120


def test_free_regime_break_minutes_without_start():
    from app.domain.worktime import cut_break_untimed
    assert cut_break_untimed([[540, 1080]], 60, False) == [[540, 1020]]      # 9h 기록 → 휴게 60분 차감
    assert cut_break_untimed([[540, 660]], 60, False) == [[540, 660]]        # 4시간 미만은 차감 없음
    assert cut_break_untimed([[540, 660]], 60, True) == [[540, 600]]         # 자율 근무: 출근한 날은 항상 차감
    assert cut_break_untimed([[540, 570], [600, 640]], 60, True) == [[540, 550]]   # 뒤쪽 구간부터 휴게만큼 차감
    assert cut_break_untimed([[540, 570]], 60, True) == []                   # 휴게보다 짧으면 0


def test_comp_accrual_floors_to_15_minutes():
    from app.domain.settlement import floor_unit
    assert floor_unit(8 * 60 + 14) == 8.0 and floor_unit(8 * 60 + 15) == 8.25 and floor_unit(14) == 0 and floor_unit(135.0) == 2.25


def test_overtime_pay_also_floors_to_15_minutes():
    from app.domain.settlement import settle_week
    cfg = {"ot": {"mult": 1.0, "band": {"mult": 1.0}}}
    wk = {"mode": "pay", "wh": 0, "amount": 0, "wage": {"w": 12000.0, "min": False}, "ots": [{"day": "2026-11-23", "m15": 134, "m20": 0}]}
    assert settle_week(cfg, wk)["pays"][0]["amount"] == 12000 * 2.0       # 134분 → 120분(2시간) 적용


def test_field_day_holiday_leave_halfday_and_overlap_rules():
    gps = lambda d: [P("a", "field", d, "10:00")]
    ot = lambda d, f, t, st="승인": [{"date": d, "from": f, "to": t, "status": st}]
    # 1) 휴일(일요일 11/29·공휴일 12/25): GPS 만으로는 0, 승인된 연장근무 신청 시간만 인정
    assert day(FIELD, gps("2026-11-29"), d="2026-11-29")["net"] == 0
    assert day(FIELD, gps("2026-11-29"), d="2026-11-29", otreqs=ot("2026-11-29", "10:00", "14:00"))["net"] == 240
    assert day(FIELD, gps("2026-11-29"), d="2026-11-29", otreqs=ot("2026-11-29", "10:00", "14:00", "대기"))["net"] == 0   # 미승인은 제외
    assert day(FIELD, [], d="2026-11-29", otreqs=ot("2026-11-29", "10:00", "14:00"))["net"] == 0                        # GPS 가 없으면 0
    assert day(FIELD, gps("2026-12-25"), d="2026-12-25")["net"] == 0
    # 2) 연차일: GPS 무시 / 반차일: 반차 시간 중 GPS 라도 남은 시간(8h-4h)만 근로
    full = {"2026-11-24": {"hours": 8, "am": True, "pm": True}}
    assert day(FIELD, gps("2026-11-24"), leaves=full)["net"] == 0
    am = {"2026-11-24": {"hours": 4, "am": True, "pm": False}}
    d = day(FIELD, [P("a", "field", "2026-11-24", "07:00")], leaves=am)                # 오전반차 시간 중 GPS
    assert d["net"] == 240 and d["segs"] == [[600, 840]]                             # 06:00 시작 → 뒤쪽 10:00~14:00
    pm = {"2026-11-24": {"hours": 4, "am": False, "pm": True}}
    assert day(FIELD, gps("2026-11-24"), leaves=pm)["segs"] == [[360, 600]]          # 오후반차 → 앞쪽 06:00~10:00
    # 3) 승인 초과근무가 기본 인정 구간과 겹치면 겹친 부분은 한 번만
    d = day(FIELD, gps("2026-11-24"), otreqs=ot("2026-11-24", "13:00", "16:00"))      # 기본 06:00~14:00
    assert d["net"] == 600 and d["segs"] == [[360, 840]] and d["xsegs"] == [[840, 960]]   # 기본 8h + 추가 2h (겹친 1h 제외)
    # 일반직이 외근을 찍은 휴일도 같은 규칙
    assert day(RG, [P("a", "field", "2026-11-29", "10:00")], d="2026-11-29")["net"] == 0


# ---- 외근직 4번 규칙: 기준 직군 1일 시간 · 앞/뒤 GPS 추가분(15분 절삭) · 신청 필수 시간대 ----
BASE = {"id": "R1", "type": "fixed", "start": "09:00", "end": "18:00", "brk": 60, "brkAt": "12:00", "target": 35}   # 일반직 1일 7h
FW = {"id": "F", "type": "field", "start": "08:00", "end": "19:00", "brk": 60, "brkAt": "12:00", "target": 99}        # 인정 08~19


def fday(ps, d="2026-11-24", leaves=None, otreqs=None, ot=None):
    cfg = {**CFG, "regimes": [BASE, FW], "ot": {**OT, **(ot or {})}}
    return day_info(cfg, {**HR, "regime": "F"}, d, ps, otreqs or [], leaves)


def test_field_daily_hours_follow_base_regime_and_leave():
    d = fday([P("a", "field", "2026-11-24", "10:00")])
    assert d["net"] == 420 and d["segs"] == [[480, 900]] and d["xsegs"] == []              # 일반직 7h → 외근 7h (08:00~15:00)
    am = {"2026-11-24": {"hours": 3.5, "frac": 0.5, "am": True, "pm": False}}             # v4.98 반차 = 1일(7h)의 절반 → 3.5h 근무
    assert fday([P("a", "field", "2026-11-24", "08:30")], leaves=am)["net"] == 210
    h2 = {"2026-11-24": {"hours": 2, "frac": 2 / 7, "am": False, "pm": False, "back": 120}}  # 시간 단위 보상휴가 2h(일찍 퇴근) → 5h
    assert fday([P("a", "field", "2026-11-24", "08:30")], leaves=h2)["net"] == 300
    w = week_calc({**CFG, "regimes": [BASE, FW]}, {**HR, "regime": "F"}, "2026-11-23", [], [], set())
    assert w["sched"] == 35 * 60                                                          # 주 소정시간도 기준 직군(35h)


def test_field_early_gps_credits_time_before_window_floored_to_15():
    d = fday([P("a", "field", "2026-11-24", "07:12")])                                    # 08:00 전 48분 → 45분
    assert d["xsegs"] == [[435, 480]] and d["net"] == 420 + 45
    d = fday([P("a", "field", "2026-11-24", "05:30"), P("b", "field", "2026-11-24", "10:00")])   # 06:00 이전은 신청 필수
    assert d["xsegs"] == [[360, 480]]                                                     # 06:00~08:00 만 자동(2h)
    ot = [{"date": "2026-11-24", "from": "05:30", "to": "06:00", "status": "승인"}]
    assert fday([P("a", "field", "2026-11-24", "05:30")], otreqs=ot)["xsegs"] == [[330, 480]]   # 신청 승인 시 05:30~08:00


def test_field_late_gps_needs_one_inside_window_and_night_needs_request():
    assert fday([P("a", "field", "2026-11-24", "19:40")])["net"] == 0                      # 끝 이후 1건뿐이면 인정 없음
    d = fday([P("a", "field", "2026-11-24", "10:00"), P("b", "field", "2026-11-24", "19:40")])
    assert d["xsegs"] == [[1140, 1170]] and d["net"] == 420 + 30                           # 40분 → 30분
    d = fday([P("a", "field", "2026-11-24", "10:00"), P("b", "field", "2026-11-24", "21:10")])
    assert d["xsegs"] == [[1140, 1200]]                                                    # 20:00 이후는 신청 필수 → 19~20시만
    ot = [{"date": "2026-11-24", "from": "20:00", "to": "21:00", "status": "승인"}]
    assert fday([P("a", "field", "2026-11-24", "10:00"), P("b", "field", "2026-11-24", "21:10")], otreqs=ot)["xsegs"] == [[1140, 1260]]
    w = week_calc({**CFG, "regimes": [BASE, FW]}, {**HR, "regime": "F"}, "2026-11-23",
                  [P("a", "field", "2026-11-24", "10:00"), P("b", "field", "2026-11-24", "19:40")], [], set())
    assert w["ot_min"] == 30                                                              # 추가분은 주 기준과 무관하게 초과(적립)


def test_field_saturday_is_not_holiday_unless_designated():
    sat = "2026-11-28"
    assert fday([P("a", "field", sat, "10:00")], d=sat)["net"] == 420                      # 토요일(휴일근로 요일 아님): 신청 대상 아님
    assert fday([P("a", "field", sat, "10:00")], d=sat, ot={"holDays": [0, 6]})["net"] == 0   # 토요일을 휴일로 지정하면 신청 필수


def test_free_regime_week_is_sum_of_out_minus_in_minus_break_vs_weekly_target():
    free = {**FREE, "brk": 60, "target": 35}
    ps = []
    for i, d in enumerate(("2026-11-23", "2026-11-24", "2026-11-25")):              # 3일 출근, 하루 09:00~17:00
        ps += [P(f"i{i}", "in", d, "09:00"), P(f"o{i}", "out", d, "17:00")]
    w = week_calc(cfg_of(free), HR, "2026-11-23", ps, [], set())
    assert [r["net"] for r in w["rows"][:3]] == [420, 420, 420]                     # (17-9) - 1h = 7h
    assert w["worked"] == 3 * 420 and w["sched"] == 35 * 60 and w["worked"] < w["sched"]   # 21h / 35h → 부족 14h
    ps += [P("i9", "in", "2026-11-26", "09:00"), P("o9", "out", "2026-11-26", "11:00")]     # 짧은 날도 휴게 차감(2h-1h)
    assert week_calc(cfg_of(free), HR, "2026-11-23", ps, [], set())["rows"][3]["net"] == 60


def test_free_regime_field_day_counts_actual_time_not_daily_amount():
    """v4.95 자율 근로제도: 외근 기록이 있어도 1일 근로시간(35h÷5=7h)을 자동 적산하지 않고 실제 출퇴근 시간만 센다."""
    free = {**FREE, "brk": 60, "target": 35}
    ps = [P("i", "in", "2026-11-24", "07:50"), P("f1", "field", "2026-11-24", "08:05"),
          P("f2", "field", "2026-11-24", "08:34"), P("o", "out", "2026-11-24", "18:01")]
    d = day_info(cfg_of(free), HR, "2026-11-24", ps, [], set())
    assert d["field"] is True and d["net"] == (18 * 60 + 1 - (7 * 60 + 50)) - 60              # 10h11m - 휴게 1h = 9h11m
    fo = day_info(cfg_of(free), HR, "2026-11-25", [P("f", "field", "2026-11-25", "10:00")], [], set())
    assert fo["net"] == 0                                                                    # 외근만 있고 출퇴근이 없으면 0
