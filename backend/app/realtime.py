"""기기 간 실시간 알림(롱 폴링): 사용자마다 '변경 번호'를 두고, 화면은 GET /me/events?v=번호 로 바뀔 때까지(최대 약 20초) 기다린다.
- my AI 대화 저장·1:1 메시지·요약 카드·대화방 생성 때 관련 사용자 번호를 올린다(bump) → 기다리던 요청이 곧바로 끝나고 화면이 새로 받아 온다.
- 내용은 싣지 않는다(번호만). 실제 데이터는 각 API 가 권한을 확인하고 돌려준다.
- 번호는 서버 메모리에 있다: 서버가 다시 시작되면 시작값이 바뀌어 화면이 한 번 새로 받는다. 인스턴스가 여러 개면 다른 인스턴스의
  변경은 다음 기다림 만료(약 20초) 때 반영된다(운영은 Cloud Run max-instances 1).
- 일반(동기) API 는 스레드에서, 기다림은 이벤트 루프에서 돈다 → call_soon_threadsafe 로 깨운다.
구현 시점: v4.40 (1:1 서버 메시징·실시간 동기화)
(처음 뼈대의 계획은 "SSE 브로드캐스트: Bus 어댑터로 이벤트 전달, 재연결 시 after 커서 복원(Phase 2)"였다. Firebase Hosting 경유
 연결 시간 제한·Cloud Run 단일 인스턴스를 고려해 같은 목적을 롱 폴링 + 변경 번호로 구현했다. bus/ 는 아직 뼈대.)
"""
import asyncio
import threading
import time

_lock = threading.Lock()
_BASE = int(time.time() * 1000)          # 서버 시작마다 달라지는 시작값
_ver: dict[str, int] = {}
_wait: dict[str, list] = {}


def version(uid: str) -> int:
    return _ver.get(uid, _BASE)


def _wake(fut):
    if not fut.done():
        fut.set_result(True)


def bump(*uids: str) -> None:
    with _lock:
        for u in {x for x in uids if x}:
            _ver[u] = _ver.get(u, _BASE) + 1
            for loop, fut in _wait.pop(u, []):
                try:
                    loop.call_soon_threadsafe(_wake, fut)
                except RuntimeError:          # 닫힌 루프
                    pass


async def wait(uid: str, since: int | None, timeout: float) -> int:
    """since 와 다른 번호가 되면(또는 timeout) 현재 번호를 돌려준다. since 가 없거나 이미 다르면 바로."""
    loop = asyncio.get_running_loop()
    with _lock:
        cur = _ver.get(uid, _BASE)
        if since is None or since != cur or timeout <= 0:
            return cur
        fut = loop.create_future()
        _wait.setdefault(uid, []).append((loop, fut))
    try:
        await asyncio.wait_for(fut, timeout)
    except asyncio.TimeoutError:
        pass
    finally:
        with _lock:
            ws = _wait.get(uid)
            if ws:
                ws[:] = [w for w in ws if w[1] is not fut]
                if not ws:
                    _wait.pop(uid, None)
    return version(uid)
