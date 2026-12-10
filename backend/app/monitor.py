"""운영 모니터링 기록·조회(전사 관리자·소유자용). 감사 로그(누가 무엇을 바꿨나)와 별개로 '시스템이 어떻게 쓰이고 있나'를 남긴다.
 1) 오류 코드: 사용자가 만난 API 오류(상태 코드·오류 코드·경로). 요청 본문·토큰은 저장하지 않는다.
 2) 접속 시간: 사용자별·날짜(KST)별 최초·마지막 접속(인증된 요청 기준, 1분 단위로 갱신)과 사용한 기기(모바일/PC).
 3) AI 토큰: 사용자별·날짜별 입력/출력 토큰(agent/usage.py 가 기록), 호출 종류(판단·시스템·검색·기타)별 내역.
컬렉션: error_log(추가 전용) · access_log(uid_day) · ai_usage(uid_day).
구현 시점: Phase 7(운영 준비)
"""
import re

from app.agent import usage as ai_usage

MOBILE_UA = re.compile(r"Android|iPhone|iPad|iPod|Mobile", re.I)
SKIP_PATHS = ("/healthz", "/health", "/dev/clock")          # 접속 시간·오류 집계에서 제외(상태 확인·개발 도구)


def device_of(request) -> str:
    return "모바일" if MOBILE_UA.search(request.headers.get("user-agent", "")) else "PC"


def uid_of(ctx, request):
    """요청의 토큰에서 사용자 id 를 읽는다(검증 실패는 None). 조회 실패는 기록을 막지 않는다."""
    h = request.headers.get("authorization", "")
    if not h.lower().startswith("bearer "):
        return None
    try:
        return ctx.auth.verify(h[7:].strip()).uid
    except Exception:
        return None


def record_access(ctx, request) -> None:
    if request.url.path in SKIP_PATHS:
        return
    uid = uid_of(ctx, request)
    if not uid:
        return
    now, day = ctx.clock.now().isoformat(), ctx.clock.today()
    key, dev = f"{uid}_{day}", device_of(request)
    d = ctx.repo.get("access_log", key)
    if d is None:
        ctx.repo.put("access_log", key, {"uid": uid, "day": day, "first": now, "last": now, "devices": [dev]})
    elif d["last"][:16] != now[:16] or dev not in d.get("devices", []):      # 1분 안의 연속 요청은 다시 쓰지 않는다
        d["last"] = now
        d["devices"] = sorted(set(d.get("devices", [])) | {dev})
        ctx.repo.put("access_log", key, d)


def record_error(ctx, request, status: int, code: str, message: str) -> None:
    if request.url.path in SKIP_PATHS:
        return
    try:
        uid = uid_of(ctx, request)
        ctx.repo.add("error_log", {"t": ctx.clock.now().isoformat(), "day": ctx.clock.today(), "uid": uid, "method": request.method,
                                   "path": request.url.path, "status": int(status), "code": str(code), "message": str(message)[:160],
                                   "device": device_of(request)}, prefix="e_")
    except Exception:      # 로그 기록 때문에 원래 응답이 실패하면 안 된다
        pass


# ---------- 조회 ----------
def _names(ctx) -> dict:
    return {u["id"]: u["name"] for u in ctx.repo.find("users")}


def errors_view(ctx, day: str) -> dict:
    names = _names(ctx)
    rows = ctx.repo.find("error_log", {"day": day}, order_by="t", desc=True)
    by = {}
    for r in rows:
        e = by.setdefault(r["code"], {"code": r["code"], "status": r["status"], "n": 0, "users": set(), "last": r["t"]})
        e["n"] += 1
        if r.get("uid"):
            e["users"].add(r["uid"])
    codes = sorted(({**e, "users": len(e["users"])} for e in by.values()), key=lambda e: (-e["status"] // 500 * 0, -e["n"]))
    return {"day": day, "total": len(rows), "server_errors": sum(1 for r in rows if r["status"] >= 500), "codes": codes,
            "rows": [{**r, "name": names.get(r.get("uid"), "-" if not r.get("uid") else r["uid"])} for r in rows[:200]]}


def access_view(ctx, day: str) -> dict:
    by = {d["uid"]: d for d in ctx.repo.find("access_log", {"day": day})}
    rows = []
    for u in sorted(ctx.repo.find("users", {"status": "active"}), key=lambda x: x.get("hr", {}).get("empNo", "")):
        d = by.get(u["id"])
        rows.append({"uid": u["id"], "name": u["name"], "role": u["role"], "first": d["first"] if d else None, "last": d["last"] if d else None,
                     "devices": d.get("devices", []) if d else []})
    return {"day": day, "connected": sum(1 for r in rows if r["first"]), "total": len(rows), "rows": rows}


def ai_view(ctx, day: str) -> dict:
    names = _names(ctx)
    rows = []
    in_limit, out_limit = int(ctx.settings.ai_daily_in_tokens), int(ctx.settings.ai_daily_out_tokens)
    for d in ctx.repo.find(ai_usage.COLL, {"day": day}):
        t = ai_usage.tokens_of(d)
        rows.append({"uid": d["uid"], "name": names.get(d["uid"], d["uid"]), "calls": d.get("count", 0),
                     "in": t["in"], "out": t["out"], "in_pct": ai_usage.remaining_pct(t["in"], in_limit),
                     "out_pct": ai_usage.remaining_pct(t["out"], out_limit), "by": t["by"]})
    rows.sort(key=lambda r: -(r["in"] + r["out"]))
    return {"day": day, "in_limit": in_limit, "out_limit": out_limit,
            "total": {"calls": sum(r["calls"] for r in rows), "in": sum(r["in"] for r in rows),
                      "out": sum(r["out"] for r in rows)}, "rows": rows}
