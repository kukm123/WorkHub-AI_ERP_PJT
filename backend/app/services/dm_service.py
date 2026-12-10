"""1:1 대화(서버 메시징). 대화 당사자 두 사람만 읽고 쓴다 — 관리자·소유자용 API 는 없고 감사 로그에도 내용을 남기지 않는다.
- dm_rooms/{uid}__{peer}: 사람마다 대화방 목록 한 줄 {uid, peer, pair, label, last_t, unread}. 한쪽이 방을 만들면 양쪽에 생긴다.
- dm_msgs/{이메일_dm_YYMMDD_####}: 메시지 {pair, mid, uid(보낸 사람), name, text, sheet?, t(서버 시각), day, sum(요약 보관됨)}.
  mid 는 화면이 만든 id → 같은 방에 같은 mid 가 있으면 다시 저장하지 않는다(네트워크 재시도 안전). (v4.84 전: {pair}__{mid})
- dm_sums/{이메일_dmsum_YYMMDD_####}: 요약 카드 {pair, at, count, speakers, brief, model, by}. [요약 보관]은 아직 요약하지 않은 원문을 AI('1:1 대화 요약' 작업)로 요약.
- 보관: 원문 최근 7일(오늘 포함), 요약 카드 6개월. 읽을 때 지난 것을 지운다.
- 바뀌면 두 사람 모두에게 실시간 알림(realtime.bump) → 상대·내 다른 기기 화면이 곧바로 새로 받는다.
구현 시점: v4.40 (1:1 서버 메시징·실시간 동기화). 이전(v4.3x)에는 브라우저에만 저장되는 시험판이었다.
"""
import json
import re

from app import realtime
from app.domain.dates import add_days
from app.errors import bad_request, not_found
from app.services import dm_summary

ROOMS, MSGS, SUMS = "dm_rooms", "dm_msgs", "dm_sums"
KEEP_DAYS = 7
KEEP_MONTHS = 6
TEXT_MAX = 4000
SHEET_MAX = 30_000
MID = re.compile(r"^[A-Za-z0-9_-]{4,40}$")


def pair_of(a: str, b: str) -> str:
    return "__".join(sorted([a, b]))


def _rid(uid, peer):
    return f"{uid}__{peer}"


def _label(u: dict) -> str:
    rank = (u.get("hr") or {}).get("rank") or ""
    return ((u.get("name") or "") + (" " + rank if rank else "")).strip() or u["id"]


def _peer(ctx, me, peer: str) -> dict:
    u = ctx.repo.get("users", peer) if peer else None
    if not u or u.get("status") != "active" or peer == me["id"]:
        raise not_found("대화할 조직원을 찾을 수 없습니다.")
    return u


def _room(ctx, me, peer):
    r = ctx.repo.get(ROOMS, _rid(me["id"], peer))
    if not r:
        raise not_found("1:1 대화방이 없습니다. [1:1 초대]로 먼저 대화방을 만드세요.")
    return r


def _months_ago(day: str, n: int) -> str:
    y, m, d = (int(x) for x in day.split("-"))
    t = y * 12 + (m - 1) - n
    return f"{t // 12:04d}-{t % 12 + 1:02d}-{min(d, 28):02d}"


def rooms(ctx, me) -> list:
    out = [{"peerId": r["peer"], "label": r.get("label", ""), "last_t": r.get("last_t", ""), "unread": int(r.get("unread", 0))}
           for r in ctx.repo.find(ROOMS, where={"uid": me["id"]})]
    return sorted(out, key=lambda r: (r["last_t"] or "", r["label"]), reverse=True)


def open_room(ctx, me, peer: str) -> dict:
    p = _peer(ctx, me, peer)
    pair = pair_of(me["id"], peer)
    now = ctx.clock.now().isoformat(timespec="seconds")
    with ctx.repo.atomic():
        for a, b in ((me, p), (p, me)):
            if not ctx.repo.get(ROOMS, _rid(a["id"], b["id"])):
                ctx.repo.put(ROOMS, _rid(a["id"], b["id"]), {"id": _rid(a["id"], b["id"]), "uid": a["id"], "peer": b["id"], "pair": pair,
                                                             "label": _label(b), "last_t": "", "unread": 0, "created": now})
    realtime.bump(me["id"], peer)
    return {"peerId": peer, "label": _label(p)}


def _prune(ctx, pair):
    today = ctx.clock.today()
    cut = add_days(today, -(KEEP_DAYS - 1))
    msgs = []
    for m in ctx.repo.find(MSGS, where={"pair": pair}):
        if m.get("day", "") < cut:
            ctx.repo.delete(MSGS, m["id"])
        else:
            msgs.append(m)
    scut = _months_ago(today, KEEP_MONTHS)
    sums = []
    for s in ctx.repo.find(SUMS, where={"pair": pair}):
        if str(s.get("at", ""))[:10] < scut:
            ctx.repo.delete(SUMS, s["id"])
        else:
            sums.append(s)
    return sorted(msgs, key=lambda m: m.get("t", "")),sorted(sums, key=lambda s: s.get("at", ""))


def _pub_msg(m):
    return {k: m.get(k) for k in ("mid", "uid", "name", "text", "sheet", "t", "sum") if m.get(k) is not None or k == "sum"}


def _pub_sum(s):
    return {k: s.get(k) for k in ("at", "count", "speakers", "brief", "model", "by")}


def messages(ctx, me, peer: str) -> dict:
    r = _room(ctx, me, peer)
    msgs, sums = _prune(ctx, r["pair"])
    if r.get("unread"):
        ctx.repo.update(ROOMS, r["id"], {"unread": 0})
        realtime.bump(me["id"])                         # 내 다른 기기의 '새 메시지' 표시도 지운다
    return {"peerId": peer, "label": r.get("label", ""), "msgs": [_pub_msg(m) for m in msgs], "sums": [_pub_sum(s) for s in sums]}


def send(ctx, me, peer: str, b: dict) -> dict:
    r = _room(ctx, me, peer)
    _peer(ctx, me, peer)
    mid = str(b.get("mid") or "")
    if not MID.match(mid):
        raise bad_request("메시지 id 형식이 올바르지 않습니다.")
    text = str(b.get("text") or "").strip()
    sheet = b.get("sheet") if isinstance(b.get("sheet"), dict) else None
    if not text or len(text) > TEXT_MAX:
        raise bad_request(f"메시지는 1~{TEXT_MAX}자로 보내세요.", "dm_text")
    if sheet is not None and len(json.dumps(sheet, ensure_ascii=False)) > SHEET_MAX:
        raise bad_request("첨부한 내역이 너무 큽니다.", "dm_sheet")
    now = ctx.clock.now()
    with ctx.repo.atomic():
        cur = ctx.repo.find(MSGS, where={"pair": r["pair"], "mid": mid}, limit=1)
        if cur:                                          # 재전송: 한 번만 저장(같은 방·같은 화면 메시지 id)
            return _pub_msg(cur[0])
        key = ctx.repo.new_id(MSGS, email=me.get("email") or me["id"])     # 문서 번호(v4.84)
        doc = {"id": key, "pair": r["pair"], "mid": mid, "uid": me["id"], "name": me.get("name") or "", "text": text,
               "t": now.isoformat(timespec="seconds"), "day": ctx.clock.today(), "sum": False}
        if sheet is not None:
            doc["sheet"] = sheet
        ctx.repo.put(MSGS, key, doc)
        ctx.repo.update(ROOMS, r["id"], {"last_t": doc["t"]})
        other = ctx.repo.get(ROOMS, _rid(peer, me["id"]))
        if other:
            ctx.repo.update(ROOMS, other["id"], {"last_t": doc["t"], "unread": int(other.get("unread", 0)) + 1})
        else:                                            # 상대 목록에 방이 없으면 다시 만든다
            ctx.repo.put(ROOMS, _rid(peer, me["id"]), {"id": _rid(peer, me["id"]), "uid": peer, "peer": me["id"], "pair": r["pair"],
                                                       "label": _label(me), "last_t": doc["t"], "unread": 1, "created": doc["t"]})
    realtime.bump(me["id"], peer)
    return _pub_msg(doc)


def summarize(ctx, me, peer: str) -> dict:
    r = _room(ctx, me, peer)
    msgs, _ = _prune(ctx, r["pair"])
    fresh = [m for m in msgs if not m.get("sum")]
    if not fresh:
        raise bad_request("요약할 새 대화가 없습니다.", "dm_nothing")
    res = dm_summary.summarize(ctx, me, [{"name": m.get("name") or "", "text": m.get("text") or ""} for m in fresh])
    row = {"id": ctx.repo.new_id(SUMS, email=me.get("email") or me["id"]), "pair": r["pair"], "at": ctx.clock.now().isoformat(timespec="seconds"),
           "count": res.get("count") or len(fresh), "speakers": res.get("speakers") or [], "brief": res.get("brief") or "",
           "model": res.get("model") or "", "by": res.get("by") or ""}
    with ctx.repo.atomic():
        ctx.repo.put(SUMS, row["id"], row)
        for m in fresh:
            ctx.repo.update(MSGS, m["id"], {"sum": True})
    realtime.bump(me["id"], peer)
    return {"sum": _pub_sum(row), "by": row["by"], "usage": res.get("usage")}
