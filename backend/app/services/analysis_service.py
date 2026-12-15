"""내부 데이터 분석(my AI 분석 도구의 서버 쪽). 개인 이름·사번·좌표·원본 기록은 밖으로 내보내지 않는다.
- 역할 범위: 소유자·전사 관리자 = 전사 집계, 조직 관리자 = 담당 조직 집계, 직원 = 본인 통계(요약만, 주별 원값 없음).
- 최소 집계 인원(K=5): 집계 단위(조직·주)의 직원이 K명 미만이면 결과에서 뺀다. 직원 본인 통계는 예외.
- 계산은 domain/stats.py 가 한다. 모델은 도구가 돌려준 숫자를 설명만 한다(직접 계산·추측 금지).
- 매출 등 워크 허브에 없는 지표는 '없음'으로 답한다.
구현 시점: Phase 6
"""
from app.auth.roles import scope_uids
from app.domain import stats
from app.domain.dates import add_days, is_date, monday_of
from app.domain.regime import org_path
from app.services.attendance_service import calc_week
from app.services.settings_service import load_cfg

K = 5                  # 최소 집계 인원
MAX_WEEKS = 26         # 한 번에 분석할 최대 주 수
METRICS = {"work_hours": ("주간 실근무", "시간"), "ot_hours": ("주간 초과근무", "시간"), "present_days": ("주간 출근일 수", "일"),
           "leave_days": ("주간 휴가 사용", "일"), "late_min": ("주간 지각 합계", "분")}
UNAVAILABLE = {"sales": "매출 데이터가 아직 워크 허브에 없습니다. 업로드 기능이 생기면 분석할 수 있습니다."}


class AnalysisError(ValueError):
    pass


def _members(ctx, user):
    users = ctx.repo.find("users", {"status": "active"})
    role = user.get("role")
    if role in ("owner", "admin"):
        return users, "all"
    if role == "org_admin":
        sc = scope_uids(ctx, user)
        return [u for u in users if u["id"] in sc], "org"
    return [u for u in users if u["id"] == user["id"]], "self"


def _weeks(f: str, t: str) -> list:
    if not (is_date(f) and is_date(t)) or f > t:
        raise AnalysisError("기간이 올바르지 않습니다(시작 ≤ 끝, YYYY-MM-DD).")
    mon, out = monday_of(f), []
    while mon <= t:
        out.append(mon)
        mon = add_days(mon, 7)
    if len(out) > MAX_WEEKS:
        raise AnalysisError(f"기간은 최대 {MAX_WEEKS}주까지 분석합니다.")
    return out


def _week_values(ctx, cfg, u, mon) -> dict:
    w = calc_week(ctx, cfg, u, mon)
    rows = w["rows"]
    return {"work_hours": w["worked"] / 60, "ot_hours": w["ot_min"] / 60, "present_days": float(sum(1 for r in rows if r["net"] > 0)),
            "leave_days": sum(r.get("leave_frac", r.get("leave_hours", 0) / 8) for r in rows), "late_min": float(w["late_min"])}


def _units(ctx, user, f, t, group_by):
    """집계 단위 목록: [{label, week, n, values{지표: 평균}}]. 최소 인원 미만 단위는 뺀다.
    group_by='org': 조직 × 주(담당 조직 안에서만). group_by='week': 주 단위(전체 또는 담당 범위).
    직원 본인 통계(self)는 주 단위 한 줄씩(개인 값)을 돌려주되, 호출하는 쪽이 원값을 노출하지 않는다."""
    cfg = load_cfg(ctx.repo)
    members, mode = _members(ctx, user)
    weeks = _weeks(f, t)
    vals = {(u["id"], mon): _week_values(ctx, cfg, u, mon) for u in members for mon in weeks}
    keys = list(METRICS)
    units = []
    if mode == "self" or group_by == "week":
        if mode != "self" and len(members) < K:
            raise AnalysisError(f"집계 대상 직원이 {K}명 미만이라 결과를 보여줄 수 없습니다.")
        for mon in weeks:
            ms = [vals[(u["id"], mon)] for u in members]
            units.append({"label": mon, "week": mon, "n": len(members), "values": {k: sum(m[k] for m in ms) / len(ms) for k in keys}})
        return units, mode, cfg
    # group_by == 'org': 직원이 소속된 조직(직접 배정) 단위
    by_org = {}
    for u in members:
        oid = (u.get("hr") or {}).get("org")
        if oid:
            by_org.setdefault(oid, []).append(u)
    for oid, ms_users in by_org.items():
        if len(ms_users) < K:
            continue
        name = org_path(cfg, oid)
        for mon in weeks:
            ms = [vals[(u["id"], mon)] for u in ms_users]
            units.append({"label": f"{name} · {mon}", "org": name, "week": mon, "n": len(ms_users),
                          "values": {k: sum(m[k] for m in ms) / len(ms) for k in keys}})
    if not units:
        raise AnalysisError(f"조직별 집계 대상(직원 {K}명 이상인 조직)이 없습니다.")
    return units, mode, cfg


def analyze(ctx, user, a: dict) -> dict:
    """도구 입력 a: {op: describe|correlate|diff, metric, metric_y?, group_by?(week|org), from, to, from_b?, to_b?}"""
    try:
        op = a.get("op")
        metric = a.get("metric")
        if metric in UNAVAILABLE:
            return {"error": UNAVAILABLE[metric]}
        if metric not in METRICS:
            raise AnalysisError("지원하지 않는 지표입니다.")
        if op not in ("describe", "correlate", "diff"):
            raise AnalysisError("지원하지 않는 분석입니다(describe·correlate·diff).")
        group_by = a.get("group_by") or "week"
        if group_by not in ("week", "org"):
            raise AnalysisError("집계 단위는 week 또는 org 입니다.")
        f, t = a.get("from"), a.get("to")
        label, unit = METRICS[metric]
        base = {"op": op, "metric": metric, "label": label, "unit": unit, "group_by": group_by, "period": {"from": f, "to": t}}

        if op == "describe":
            units, mode, _ = _units(ctx, user, f, t, group_by)
            out = {**base, "stats": stats.describe([u["values"][metric] for u in units])}
            if mode != "self":                       # 직원 본인 통계는 요약만 준다(주별 원값 없음)
                if group_by == "org":
                    orgs = {}
                    for u in units:
                        orgs.setdefault(u["org"], []).append(u)
                    out["by_org"] = [{"org": k, "n": v[0]["n"], "mean": round(sum(x["values"][metric] for x in v) / len(v), 4)} for k, v in orgs.items()]
                else:
                    out["by_week"] = [{"week": u["week"], "n": u["n"], "mean": round(u["values"][metric], 4)} for u in units]
            return out

        if op == "correlate":
            y = a.get("metric_y")
            if y not in METRICS:
                raise AnalysisError("상관분석은 두 번째 지표(metric_y)가 필요합니다(워크 허브 지표 중 하나).")
            units, _, _ = _units(ctx, user, f, t, group_by)
            pairs = [(u["values"][metric], u["values"][y]) for u in units]
            return {**base, "metric_y": y, "label_y": METRICS[y][0], "correlation": stats.pearson(pairs)}

        # diff: 두 기간의 평균 차이(A − B)
        fb, tb = a.get("from_b"), a.get("to_b")
        if not (fb and tb):
            raise AnalysisError("차이 분석은 비교 기간(from_b, to_b)이 필요합니다.")
        ua, _, _ = _units(ctx, user, f, t, group_by)
        ub, _, _ = _units(ctx, user, fb, tb, group_by)
        res = stats.diff([u["values"][metric] for u in ua], [u["values"][metric] for u in ub])
        return {**base, "period_b": {"from": fb, "to": tb}, "difference": res}
    except AnalysisError as e:
        return {"error": str(e)}
