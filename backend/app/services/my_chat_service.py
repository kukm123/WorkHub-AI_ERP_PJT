"""my AI 대화 동기화(웹·휴대폰·설치 앱이 같은 대화를 본다).
- 사용자·날짜(KST)마다 문서 하나(my_chat/{uid}_{YYYY-MM-DD}): {uid, day, msgs, rev, updated}. 본인만 읽고 쓴다(관리자·소유자 API 없음).
- 쓰기: 화면이 마지막으로 받은 rev(base)와 함께 그날 목록 전체를 보낸다. base 가 서버 rev 와 같으면 그대로 바꾸고(삭제 반영),
  다르면(다른 기기가 먼저 씀) 메시지 id 로 합친다(같은 id 는 이번에 보낸 쪽, 순서는 시각). 결과와 새 rev 를 돌려준다.
- 보관: 최근 10일(오늘 포함 11일치 문서). 읽을 때 지난 문서를 지운다. [대화 지우기]는 본인 문서 전부 삭제.
- 크기: 하루 600건·약 700KB 까지(넘으면 오래된 것부터 버림). 감사 로그에 대화 내용은 남기지 않는다.
구현 시점: v4.37 (my AI 대화 기기 간 동기화)
"""
import json

from app import realtime
from app.domain.dates import add_days, is_date
from app.errors import bad_request

COLL = "my_chat"
KEEP_DAYS = 10
MAX_MSGS = 600
MAX_BYTES = 700_000


def _id(uid, day):
    return f"{uid}_{day}"


def _clean(msgs) -> list:
    if not isinstance(msgs, list):
        raise bad_request("대화 형식이 올바르지 않습니다.")
    out = [m for m in msgs if isinstance(m, dict) and isinstance(m.get("id"), str) and m.get("kind") != "typing"]
    for m in out:
        m.pop("streaming", None)
    out = out[-MAX_MSGS:]
    while out and len(json.dumps(out, ensure_ascii=False)) > MAX_BYTES:
        out = out[max(1, len(out) // 10):]
    return out


def list_days(ctx, user) -> list:
    today = ctx.clock.today()
    cutoff = add_days(today, -KEEP_DAYS)
    out = []
    for d in ctx.repo.find(COLL, where={"uid": user["id"]}):
        if d["day"] < cutoff:
            ctx.repo.delete(COLL, d["id"])
            continue
        out.append({"day": d["day"], "rev": d.get("rev", 0), "msgs": d.get("msgs", [])})
    return sorted(out, key=lambda x: x["day"])


def put_day(ctx, user, day: str, body: dict) -> dict:
    if not is_date(day):
        raise bad_request("날짜 형식이 올바르지 않습니다.")
    today = ctx.clock.today()
    if day < add_days(today, -KEEP_DAYS) or day > add_days(today, 1):
        raise bad_request("최근 10일 대화만 저장합니다.", "chat_old")
    msgs = _clean(body.get("msgs"))
    base = int(body.get("rev") or 0)
    key = _id(user["id"], day)
    with ctx.repo.atomic():
        cur = ctx.repo.get(COLL, key)
        rev = int((cur or {}).get("rev", 0))
        merged = rev > 0 and base != rev
        if merged:                                     # 다른 기기가 먼저 썼다: id 로 합친다
            by = {m["id"]: m for m in cur.get("msgs", [])}
            for m in msgs:
                by[m["id"]] = m
            msgs = _clean(sorted(by.values(), key=lambda m: (str(m.get("t", "")), m["id"])))
        doc = {"id": key, "uid": user["id"], "day": day, "msgs": msgs, "rev": rev + 1, "updated": ctx.clock.now().isoformat(timespec="seconds")}
        ctx.repo.put(COLL, key, doc)
    realtime.bump(user["id"])                          # 내 다른 기기(웹·휴대폰·앱)에 곧바로 알림
    return {"day": day, "rev": doc["rev"], "msgs": msgs, "merged": merged}


def clear(ctx, user) -> None:
    for d in ctx.repo.find(COLL, where={"uid": user["id"]}):
        ctx.repo.delete(COLL, d["id"])
    realtime.bump(user["id"])
