"""AI 사용량: 사용자별·날짜(KST)별 입력/출력 토큰. 둘 중 하나라도 하루 한도에 닿으면 그 사용자는 다음 호출부터 일반 챗봇으로 전환한다.
- 호출 직전에 이미 기록된 토큰만 본다. 한도를 넘는 호출은 그 호출까지 끝나고(출력 크기는 끝난 뒤에야 안다), 다음 호출부터 막는다.
- 호출 횟수(count)는 통계용으로만 올린다. 실패해도 횟수는 되돌리지 않는다.
- 문서 id = uid_YYYY-MM-DD. 날짜가 바뀌면 새 문서라 토큰도 0부터 다시 센다.
"""

COLL = "ai_usage"


def _id(uid: str, day: str) -> str:
    return f"{uid}_{day}"


def remaining_pct(used: int, limit: int) -> int:
    """남은 비율(0~100). 반올림은 반올림(0.5는 올림). 한도가 0이면 0."""
    limit = int(limit)
    if limit <= 0:
        return 0
    left = max(0, limit - int(used))
    return max(0, min(100, (left * 100 + limit // 2) // limit))


def get(ctx, uid: str) -> dict:
    day = ctx.clock.today()
    d = ctx.repo.get(COLL, _id(uid, day)) or {}
    inn = int(d.get("in_tokens", 0))
    out = int(d.get("out_tokens", 0))
    in_limit = int(ctx.settings.ai_daily_in_tokens)
    out_limit = int(ctx.settings.ai_daily_out_tokens)
    return {
        "day": day,
        "used": int(d.get("count", 0)),          # 호출 횟수(통계). 한도는 토큰
        "in_tokens": inn,
        "out_tokens": out,
        "in_limit": in_limit,
        "out_limit": out_limit,
        "in_pct": remaining_pct(inn, in_limit),  # 잔여 %
        "out_pct": remaining_pct(out, out_limit),
        "limited": inn >= in_limit or out >= out_limit,
    }


def _hit(u: dict) -> str:
    hit = []
    if u["in_tokens"] >= u["in_limit"]:
        hit.append("입력")
    if u["out_tokens"] >= u["out_limit"]:
        hit.append("출력")
    return "·".join(hit) or "입력·출력"


def limit_notice(ctx, uid: str) -> str:
    which = _hit(get(ctx, uid))
    return (f"오늘 AI {which} 토큰 한도를 모두 사용했습니다. 지금부터는 일반 챗봇 답변으로 전환되며, "
            f"내일 0시(KST)에 다시 AI 답변으로 돌아옵니다.")


def limit_message(ctx, uid: str, tail: str) -> str:
    return f"오늘 AI {_hit(get(ctx, uid))} 토큰 한도를 모두 사용했습니다. {tail}"


def reserve(ctx, uid: str):
    """이미 기록된 입력·출력 중 하나라도 한도면 거부. (허용 여부, 이번이 한도 안내를 처음 하는 호출인지)"""
    day = ctx.clock.today()
    key = _id(uid, day)
    in_limit = int(ctx.settings.ai_daily_in_tokens)
    out_limit = int(ctx.settings.ai_daily_out_tokens)
    with ctx.repo.atomic():
        d = ctx.repo.get(COLL, key) or {"uid": uid, "day": day, "count": 0, "notified": False}
        if int(d.get("in_tokens", 0)) >= in_limit or int(d.get("out_tokens", 0)) >= out_limit:
            first = not d.get("notified")
            if first:
                d["notified"] = True
                ctx.repo.put(COLL, key, d)
            return False, first
        d["count"] = int(d.get("count", 0)) + 1
        ctx.repo.put(COLL, key, d)
        return True, False


def add_tokens(ctx, uid: str, kind: str, inp: int, out: int) -> None:
    """호출 1건의 입력/출력 토큰을 오늘(KST) 사용자 문서에 더한다. kind: classify | system | general | other.
    토큰 집계 실패가 응답을 막지 않게 오류는 삼킨다."""
    if not (inp or out):
        return
    try:
        day = ctx.clock.today()
        key = _id(uid, day)
        with ctx.repo.atomic():
            d = ctx.repo.get(COLL, key) or {"uid": uid, "day": day, "count": 0, "notified": False}
            d["in_tokens"] = int(d.get("in_tokens", 0)) + int(inp)
            d["out_tokens"] = int(d.get("out_tokens", 0)) + int(out)
            b = d.setdefault("by", {}).setdefault(kind, {"n": 0, "in": 0, "out": 0})
            b["n"] += 1
            b["in"] += int(inp)
            b["out"] += int(out)
            ctx.repo.put(COLL, key, d)
    except Exception:
        pass


def tokens_of(d: dict) -> dict:
    return {"in": int(d.get("in_tokens", 0)), "out": int(d.get("out_tokens", 0)), "by": d.get("by", {})}
