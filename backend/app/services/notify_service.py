"""업무 알림(v4.98): 받는 사람의 오늘 my AI 대화에 안내 한 줄을 넣고(기기 간 동기화로 모든 기기에 보임) 웹 푸시도 보낸다.
- 대화 문서(my_chat/{uid}_{오늘})에 서버가 메시지를 더하고 rev 를 올린다 → 화면이 옛 rev 로 저장하면 서버가 id 로 합치므로 사라지지 않는다.
- 푸시는 구독한 기기에만 간다. 실패해도 업무 처리는 막지 않는다. 내용은 제목·한 줄 본문만(위치·근태 기록 없음).
- 휴가 신청 → 그 직원을 승인할 수 있는 관리자(담당 조직 관리자 + 전사 관리자, 없으면 소유자). 승인·반려·취소 → 상대방.
"""
import logging
import uuid

from app import push, realtime
from app.auth.roles import scope_uids

log = logging.getLogger(__name__)
CHAT = "my_chat"


def chat_notice(ctx, uid: str, text: str) -> None:
    day = ctx.clock.today()
    key = f"{uid}_{day}"
    msg = {"id": "n" + uuid.uuid4().hex[:12], "who": "bot", "kind": "text", "text": text, "notice": True,
           "t": ctx.clock.now().isoformat(timespec="seconds")}
    with ctx.repo.atomic():
        cur = ctx.repo.get(CHAT, key) or {}
        ctx.repo.put(CHAT, key, {"id": key, "uid": uid, "day": day, "msgs": list(cur.get("msgs") or []) + [msg],
                                 "rev": int(cur.get("rev", 0)) + 1, "updated": msg["t"]})
    realtime.bump(uid)


def send(ctx, uids, title: str, body: str, tag: str = "leave") -> int:
    n = 0
    for uid in dict.fromkeys(u for u in uids if u):
        try:
            chat_notice(ctx, uid, f"🔔 {title} — {body}")
            n += 1
        except Exception:                      # 알림 실패가 업무 처리를 막지 않게
            log.exception("chat notice failed")
        try:
            push.send(ctx, uid, {"title": title, "body": body, "url": "/#/my", "tag": tag})
        except Exception:
            log.exception("push failed")
    return n


def approvers_of(ctx, uid: str) -> list:
    """그 직원의 휴가를 승인할 수 있는 사람(본인 제외): 담당 조직 관리자 + 전사 관리자, 아무도 없으면 소유자."""
    active = [u for u in ctx.repo.find("users", {"status": "active"}) if u["id"] != uid]
    org = [u["id"] for u in active if u.get("role") == "org_admin" and uid in (scope_uids(ctx, u) or set())]
    adm = [u["id"] for u in active if u.get("role") == "admin"]
    return org + adm or [u["id"] for u in active if u.get("role") == "owner"]
