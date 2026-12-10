"""데모 데이터(프로토타입 1165~1189행 기준): 사용자 7명, 조직 7개, 근로제도 4종, 사업장 2곳, 근태·초과 신청·보상휴가 적립.
저장소가 비어 있을 때만 적재한다. 위치 지터는 고정 시드(재현 가능)이며 골든 테스트의 기준 데이터다.
구현 시점: Phase 0
"""
import random

from app.domain import punch_rules as pr
from app.domain.dates import at_t
from app.domain.geo import best_sample, hav
from app.domain.regime import radius_of, site_of
from app.services.attendance_service import match_client
from app.services.settings_service import load_cfg

DEMO_NOW = "2026-11-27T09:00:00+09:00"

SITES = [
    {"id": "s1", "name": "본사", "lat": 37.5348, "lng": 126.9023, "r": 300},
    {"id": "s2", "name": "고객사 파견지(판교)", "lat": 37.3947, "lng": 127.1112, "r": 300},
]
ORGS = [   # 구분: 본부-팀-파트(개발본부>개발1팀>백엔드파트), 본부-팀(경영지원본부>재무팀), 본부-파트(개발본부>인프라파트), 본부 단독
    {"id": "o1", "name": "개발본부", "kind": "본부", "parent": None, "regime": "R1", "pay": "comp"},
    {"id": "o2", "name": "개발1팀", "kind": "팀", "parent": "o1", "regime": None, "pay": None},
    {"id": "o3", "name": "개발2팀", "kind": "팀", "parent": "o1", "regime": None, "pay": None},
    {"id": "o4", "name": "백엔드파트", "kind": "파트", "parent": "o2", "regime": "R2", "pay": None},
    {"id": "o5", "name": "프론트파트", "kind": "파트", "parent": "o2", "regime": "R4", "pay": None},
    {"id": "o6", "name": "경영지원본부", "kind": "본부", "parent": None, "regime": "R1", "pay": "pay"},
    {"id": "o7", "name": "재무팀", "kind": "팀", "parent": "o6", "regime": None, "pay": None},
    {"id": "o8", "name": "인프라파트", "kind": "파트", "parent": "o1", "regime": None, "pay": None},
]
CLIENTS = [
    {"id": "c1", "name": "대성건설 판교 현장", "lat": 37.3947, "lng": 127.1112, "r": 300, "addr": "경기 성남시 분당구 판교", "active": True},
    {"id": "c2", "name": "한빛유통 본사", "lat": 37.5219, "lng": 126.9245, "r": 200, "addr": "서울 영등포구 여의도동", "active": True},
]
REGIMES = [
    {"id": "R1", "name": "일반 근무", "type": "fixed", "start": "09:00", "end": "18:00", "brk": 60, "brkAt": "12:00", "target": 40},
    {"id": "R2", "name": "시차 근무", "type": "flex", "start": "10:00", "end": "19:00", "brk": 60, "brkAt": "13:00", "target": 40},
    {"id": "R3", "name": "외근직", "type": "field", "start": "08:00", "end": "19:00", "brk": 60, "brkAt": "12:00", "target": 40},   # start·end = GPS 인정 시간대
    {"id": "R4", "name": "자율 근무", "type": "free", "start": "00:00", "end": "24:00", "brk": 60, "brkAt": "12:00", "target": 40},
]
OT_RULES = {"thr": 40, "mult": 1.5, "holDays": [0], "band": {"from": "22:00", "to": "06:00", "mult": 2}, "reqBand": {"from": "20:00", "to": "06:00"},
            "minWage": {"2025": 10030, "2026": 10320}, "expireMonths": 37}
LEAVE_RULES = {"basis": "hire", "fiscalStart": "01-01", "accrualFrom": "2026-01-01", "monthlyThreshold": 80, "advanceMax": 15}
POS = {"hq": (37.5351, 126.9028), "pg": (37.3950, 127.1109), "bs": (35.1796, 129.0756), "fix": (37.5348, 126.9023)}


def _hr(empNo, dept, rank, hire, org, site, regime=None, wage=0, leave=0):
    return {"empNo": empNo, "dept": dept, "rank": rank, "hire": hire, "org": org, "site": site, "regime": regime,
            "type": "정규직", "wage": wage, "leave": leave}


# 운영 첫 기동에 넣는 기본값: 법정 공휴일(양력 고정일만. 설·추석·부처님오신날·대체공휴일은 관리 화면에서 추가)
BASE_HOLIDAYS = [("01-01", "신정"), ("03-01", "삼일절"), ("05-05", "어린이날"), ("06-06", "현충일"), ("08-15", "광복절"),
                 ("10-03", "개천절"), ("10-09", "한글날"), ("12-25", "성탄절")]


def base_seed(ctx, years=None):
    """운영(DEV_MODE=0) 빈 저장소 첫 기동: 규칙·근로제도·공휴일만 넣는다. 사람·조직·사업장·근태·PJT 는 넣지 않는다.
    소유자는 OWNER_EMAILS 의 계정이 처음 로그인할 때 만들어지고, 조직·사업장·직원은 소유자가 관리 화면에서 등록한다."""
    repo = ctx.repo
    for r in REGIMES:
        repo.put("regimes", r["id"], {k: v for k, v in r.items() if k != "id"})
    repo.put("rules", "ot", OT_RULES)
    repo.put("rules", "leave", {**LEAVE_RULES, "accrualFrom": ctx.clock.today()[:4] + "-01-01"})
    y = int(ctx.clock.today()[:4])
    for yy in (years or (y, y + 1)):
        for md, n in BASE_HOLIDAYS:
            repo.put("holidays", f"{yy}-{md}", {"d": f"{yy}-{md}", "n": n})


def seed(ctx):
    repo, rng = ctx.repo, random.Random(7)
    for s in SITES:
        repo.put("sites", s["id"], {k: v for k, v in s.items() if k != "id"})
    for o in ORGS:
        repo.put("orgs", o["id"], {k: v for k, v in o.items() if k != "id"})
    for r in REGIMES:
        repo.put("regimes", r["id"], {k: v for k, v in r.items() if k != "id"})
    for c in CLIENTS:
        repo.put("clients", c["id"], {k: v for k, v in c.items() if k != "id"})
    repo.put("rules", "ot", OT_RULES)
    repo.put("rules", "leave", LEAVE_RULES)
    repo.put("holidays", "2026-12-25", {"d": "2026-12-25", "n": "성탄절"})

    def user(uid, name, email, status, role, hr=None, **extra):
        repo.put("users", uid, {"name": name, "email": email, "status": status, "role": role, "hr": hr or {},
                                "requested_at": "2026-11-01T09:00:00+09:00", "tv": 0, **extra})

    user("u_owner", "한대표", "owner@company.kr", "active", "owner", _hr("E-0001", "경영지원", "대표", "2020-01-02", "o6", "s1"))
    user("u_fm", "오지원", "jiwon.oh@company.kr", "active", "admin", _hr("E-0009", "재무팀", "과장", "2021-03-02", "o7", "s1", wage=18000))
    user("u_tl", "이한솔", "hansol.lee@company.kr", "active", "org_admin", _hr("E-0015", "개발1팀", "팀장", "2021-09-01", "o2", "s1"), scope=["o2"])   # 조직 관리자: 개발1팀(하위 파트 포함)
    user("u_me", "김서연", "seoyeon.kim@company.kr", "active", "member", _hr("E-0021", "개발1팀", "차장", "2022-02-01", "o4", "s1"))
    user("u_jh", "박지훈", "jihoon.park@company.kr", "active", "member", _hr("E-0034", "개발1팀", "과장", "2022-07-11", "o2", "s2", regime="R3"))
    user("u_new1", "윤서준", "seojun.yoon@gmail.com", "pending", "member")
    user("u_new2", "장하린", "harin.jang@gmail.com", "pending", "member")
    user("u_rej", "문태오", "taeo.moon@gmail.com", "rejected", "member", reason="사내 직원 명단에 없음")

    # v4.82: 지시받은 투두 예시(예전엔 브라우저가 만들던 시연 데이터) — 서버 컬렉션 my_todos, 문서 번호 이메일_todo_YYMMDD_####(v4.84)
    for uid in ("u_me", "u_jh"):
        for title, frm, fuid, due in (("주간 업무보고 작성", "오지원 과장", "u_fm", "이번 주 금요일"),
                                      ("고객사 견적서 검토", "한대표 대표", "u_owner", "다음 주 월요일")):
            repo.add("my_todos", {"uid": uid, "kind": "assigned", "title": title, "done": False, "due": due,
                                                          "from": frm, "from_uid": fuid, "t": ctx.clock.now().isoformat()})

    cfg = load_cfg(repo)

    def sample3(pos):
        la, ln = POS[pos]
        if pos == "fix":
            return [{"lat": la, "lng": ln, "acc": 1} for _ in range(3)]
        return [{"lat": la + (rng.random() - .5) * 0.0002, "lng": ln + (rng.random() - .5) * 0.0002,
                 "acc": round(8 + rng.random() * 25)} for _ in range(3)]

    def raw(uid, day, time, kind, pos):
        u = repo.get("users", uid)
        t = at_t(day, time)
        s3 = sample3(pos)
        best = best_sample(s3)
        site = site_of(cfg, u["hr"])
        prev = [dict(p, t=at_t(p["t"][:10], p["t"][11:16])) for p in repo.find("punches", {"uid": uid}) if p["t"] < t.isoformat()]
        prev = max(prev, key=lambda p: p["t"], default=None)
        pn = {"uid": uid, "t": t.isoformat(), "kind": kind, "samples": s3, "pos": best, "site": site["id"],
              "site_name": site["name"], "dist": round(hav(best, site)),
              "status": "확인대기" if kind in ("dirIn", "dirOut") else "정상", "by": None, "reviewed": False}
        flags = pr.flags_of(radius_of(cfg, u["hr"]), {**pn, "t": t}, prev)
        hit = match_client(cfg, best) if kind == "field" else None
        if hit:
            pn.update(client_id=hit[0]["id"], client_name=hit[0]["name"], client_dist=round(hit[1]))
        elif kind == "field":
            flags.append("미등록 외근지")
        p = repo.add("punches", pn, prefix="p_")
        if flags:
            repo.put("punch_flags", p["id"], {"uid": uid, "tags": flags})

    def pair(uid, day, a, b, pos):
        raw(uid, day, a, "in", pos)
        raw(uid, day, b, "out", pos)

    for d in ("16", "17", "18", "19"):
        pair("u_me", "2026-11-" + d, "10:00", "19:00", "hq")
    pair("u_me", "2026-11-20", "10:00", "23:30", "hq")
    pair("u_me", "2026-11-22", "10:00", "13:00", "hq")
    for d in ("23", "24", "25"):
        pair("u_me", "2026-11-" + d, "10:00", "19:00", "hq")
    raw("u_me", "2026-11-26", "09:50", "dirIn", "bs")
    raw("u_me", "2026-11-26", "19:10", "dirOut", "bs")
    for d in ("16", "17", "18", "19", "20"):
        pair("u_fm", "2026-11-" + d, "09:00", "18:00", "hq")
    pair("u_fm", "2026-11-21", "09:00", "15:00", "hq")
    raw("u_jh", "2026-11-23", "10:00", "field", "pg")
    raw("u_jh", "2026-11-23", "10:30", "field", "bs")
    raw("u_jh", "2026-11-24", "11:00", "field", "pg")
    raw("u_jh", "2026-11-25", "09:00", "dirIn", "fix")

    from app.services.attendance_service import _auto_settle
    for uid in ("u_me", "u_jh", "u_fm"):
        _auto_settle(ctx, uid)

    repo.add("ot_requests", {"uid": "u_jh", "date": "2026-11-24", "from": "18:00", "to": "21:00", "reason": "고객사 장애 대응",
                             "status": "대기", "created_at": "2026-11-24T17:00:00+09:00"}, prefix="ot_")
    for i, (d, h) in enumerate([("2023-09-04", 5), ("2024-03-10", 6), ("2024-12-02", 4)]):
        repo.add("comp_ledger", {"uid": "u_me", "kind": "accrue", "date": d, "hours": h, "week": "seed"}, prefix="cl_")


def ensure_projects(ctx):
    """PJT 데모 3건(진행 2·완료 1). 프로젝트가 하나도 없고 데모 직원(u_me·u_jh)이 있을 때만 넣는다(예전 개발 데이터 보강용)."""
    from app.domain.budget import ITEMS
    from app.domain.perms import default_perms
    from app.domain.phase_gate import init_phases
    repo = ctx.repo
    if repo.find("projects", limit=1) or not all((repo.get("users", u) or {}).get("status") == "active" for u in ("u_me", "u_jh")):
        return
    extra = [u for u in ("u_tl", "u_fm") if (repo.get("users", u) or {}).get("status") == "active"]
    names = dict(ITEMS)

    def proj(pid, code, name, client, start, end, tpl, cur, roster, budget, created, closed=None, purchases=()):
        tot = sum(a for _, a, _ in budget)
        repo.put("projects", pid, {
            "code": code, "kind": {"p_demo1": "유지보수", "p_demo2": "구축", "p_demo0": "구축"}.get(pid, ""), "name": name, "client": client, "period": {"start": start, "end": end}, "tpl": tpl,
            "phases": init_phases(tpl, cur) if not closed else [{**x, "status": "완료"} for x in init_phases(tpl, 0)],
            "roster": [{"uid": u, "role": r, "rate": rate, "from": f, "to": t} for u, r, rate, f, t in roster],
            "budget": [{"k": k, "name": names[k], "pct": round(a / tot * 100, 1), "alloc": a} for k, a, _ in budget], "perms": default_perms(),
            "purchases": [{"id": f"pp{i}", "item": it, "qty": q, "price": pr, "cat": c} for i, (it, q, pr, c) in enumerate(purchases, 1)],
            "warned": {k: True for k, a, s in budget if s / a >= .8}, "threads": [{"id": "main", "name": "전체"}],
            "closed": bool(closed), "settle": closed, "doc_id": None, "created_at": created, "agent_on": True})
        for k, a, s in budget:
            if s:
                repo.add("budget_ledger", {"pid": pid, "k": k, "kind": "spend", "amount": s, "reason": "기존 집행(이관)", "ref": None, "by": None, "t": created}, prefix="bl_")

    def msg(pid, t, who, text, kind="text", th="main", card=None, level=""):
        m = {"pid": pid, "th": th, "who": who, "kind": kind, "text": text, "t": t}
        if card:
            m["card"] = card
        if level:
            m["level"] = level
        return repo.add("pjt_msgs", m, prefix="pm_")

    M = 1_000_000
    r1 = [("u_me", "PM", .5, None, None), ("u_jh", "PL", 1.0, None, None)]
    if "u_tl" in extra:
        r1.append(("u_tl", "백엔드 개발", 1.0, None, None))
    if "u_fm" in extra:
        r1.append(("u_fm", "구매 담당", .2, None, None))
    proj("p_demo1", "PJT-2026-014", "통합 ERP 고도화", "한빛유통", "2026-09-01", "2027-02-28", "SI", 2, r1,
         [("labor", 260 * M, 214 * M), ("out", 90 * M, 40 * M), ("mat", 80 * M, 31 * M), ("ovh", 50 * M, 12 * M)], "2026-09-01T09:00:00+09:00",
         purchases=[("개발 서버 (R760)", 2, 6_500_000, "mat"), ("스토리지 확장", 1, 12_000_000, "mat"), ("APM 모니터링 라이선스", 1, 9_000_000, "ovh")])
    p = repo.get("projects", "p_demo1")
    repo.update("projects", "p_demo1", {"threads": p["threads"] + [{"id": "t1", "name": "인프라 기술"}]})
    msg("p_demo1", "2026-09-01T09:00:00+09:00", "sys", f"프로젝트 방 개설 · 투입 인력 {len(r1)}명 자동 초대", "system")
    msg("p_demo1", "2026-11-26T10:05:00+09:00", "u_jh", "어제 배포 이후 주문 API 에러가 늘었는지 확인 부탁드려요.")
    msg("p_demo1", "2026-11-26T10:10:00+09:00", "u_me", "확인해볼게요. 로그 수집기 설정부터 점검하겠습니다.")
    t = repo.add("tasks", {"pid": "p_demo1", "th": "main", "title": "주문 API 에러 원인 분석", "asg": "u_me", "due": "2026-11-28", "status": "doing",
                           "by": "u_jh", "t": "2026-11-26T10:12:00+09:00"}, prefix="tk_")
    msg("p_demo1", "2026-11-26T10:12:00+09:00", "bot", "", "card", card={"type": "task", "id": t["id"]})
    t2 = repo.add("tasks", {"pid": "p_demo1", "th": "main", "title": "재고 모듈 이관 계획 정리", "asg": "u_jh", "due": "2026-12-04", "status": "todo",
                            "by": "u_me", "t": "2026-11-26T11:00:00+09:00"}, prefix="tk_")
    msg("p_demo1", "2026-11-26T11:00:00+09:00", "bot", "", "card", card={"type": "task", "id": t2["id"]})
    o = repo.add("orders", {"pid": "p_demo1", "th": "main", "item": "개발 서버 (R760)", "qty": 2, "price": 6_500_000, "amount": 13_000_000, "cat": "mat", "plan": "pp1",
                            "status": "요청", "by": extra[-1] if "u_fm" in extra else "u_jh", "t": "2026-11-26T14:00:00+09:00"}, prefix="od_")
    msg("p_demo1", "2026-11-26T14:00:00+09:00", "bot", "", "card", card={"type": "order", "id": o["id"]})
    msg("p_demo1", "2026-11-26T14:01:00+09:00", "sys", "예산 경고 · 인건비 소진율 82% (임계치 80% 초과)", "system", level="warn")
    msg("p_demo1", "2026-11-26T15:00:00+09:00", "u_jh", "서버 증설 전에 DB 커넥션 풀 설정부터 보는 게 좋겠습니다.", th="t1")
    msg("p_demo1", "2026-11-26T15:05:00+09:00", "u_me", "동의해요. 발주 건은 승인 후 진행하죠.", th="t1")

    r2 = [("u_jh", "PM", .4, None, None), ("u_me", "PL", 1.0, None, None)]
    if "u_tl" in extra:
        r2.append(("u_tl", "UX 디자인", 1.0, "2026-10-15", "2026-12-31"))
    proj("p_demo2", "PJT-2026-022", "현장점검 모바일앱", "대성건설", "2026-10-15", "2027-03-31", "APP", 1, r2,
         [("labor", 120 * M, 48 * M), ("out", 30 * M, 12 * M), ("mat", 15 * M, 4 * M), ("ovh", 10 * M, 2 * M)], "2026-10-15T09:00:00+09:00",
         purchases=[("현장 테스트용 태블릿", 10, 800_000, "mat")])
    msg("p_demo2", "2026-10-15T09:00:00+09:00", "sys", f"프로젝트 방 개설 · 투입 인력 {len(r2)}명 자동 초대", "system")
    msg("p_demo2", "2026-11-25T16:00:00+09:00", "u_jh", "점검 체크리스트 화면 와이어프레임 1차 공유드립니다.")
    t3 = repo.add("tasks", {"pid": "p_demo2", "th": "main", "title": "체크리스트 화면 와이어프레임 검토", "asg": "u_me", "due": None, "status": "todo",
                            "by": "u_jh", "t": "2026-11-25T16:05:00+09:00"}, prefix="tk_")
    msg("p_demo2", "2026-11-25T16:05:00+09:00", "bot", "", "card", card={"type": "task", "id": t3["id"]})

    r0 = [("u_me", "PM", .5, None, "2026-08-31"), ("u_jh", "PL", 1.0, None, "2026-08-31")]
    proj("p_demo0", "PJT-2026-003", "사내 포털 개편", "(주)한빛", "2026-03-01", "2026-08-31", "SI", 4, r0,
         [("labor", 90 * M, 86 * M), ("out", 30 * M, 22 * M), ("mat", 15 * M, 9 * M), ("ovh", 5 * M, 3 * M)], "2026-03-01T09:00:00+09:00",
         closed={"alloc": 140 * M, "spent": 120 * M, "returned": 20 * M, "at": "2026-09-05", "force": "", "doc": "CR-2026-0399"})
    msg("p_demo0", "2026-08-29T17:00:00+09:00", "u_jh", "최종 산출물 전달 완료했습니다.")
    msg("p_demo0", "2026-09-05T10:00:00+09:00", "sys", "프로젝트 완료 처리 · 잔여 예산 2,000만원 반납 · 투입 인력 해제 · 방은 읽기 전용으로 보관됩니다", "system")
