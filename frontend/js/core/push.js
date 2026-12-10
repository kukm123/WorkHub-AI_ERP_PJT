/**
 * 이 기기의 웹 푸시 알림 켜기·끄기(자동 출퇴근 A안 알림).
 * 서버 VAPID 공개키(/push/key)로 브라우저 구독을 만들고 /push/subscribe 에 등록한다. 알림 내용에는 위치·근태 기록이 없다.
 * 아이폰은 홈 화면에 추가한 앱(iOS 16.4+)에서만 된다.
 * 구현 시점: v4.43 (Phase 10)
 */
import { del, get, post } from './api.js';

const unb64u = s => {
  const b = atob((s + '='.repeat((4 - s.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(b, ch => ch.charCodeAt(0));
};

export const supported = () => typeof navigator !== 'undefined' && 'serviceWorker' in navigator && typeof PushManager !== 'undefined' && typeof Notification !== 'undefined';

async function reg() {
  return (await navigator.serviceWorker.getRegistration()) || navigator.serviceWorker.register('./sw.js');
}

/** 'on' 이 기기 구독 중 / 'off' 꺼짐 / 'denied' 브라우저에서 차단 / 'unsupported' */
export async function state() {
  if (!supported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  try { return (await (await reg()).pushManager.getSubscription()) ? 'on' : 'off'; } catch { return 'off'; }
}

/** 알림 켜기. 결과 문구를 돌려준다. */
export async function enable() {
  if (!supported()) return '이 브라우저는 알림을 지원하지 않습니다. 휴대폰에 설치한 워크 허브 앱에서 켜 주세요.';
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return '알림 권한이 허용되지 않았습니다. 브라우저·휴대폰 설정에서 워크 허브 알림을 허용해 주세요.';
  const r = await reg();
  await navigator.serviceWorker.ready;
  const { key } = await get('/push/key');
  let sub = await r.pushManager.getSubscription();
  if (sub && sub.options?.applicationServerKey) {
    const cur = new Uint8Array(sub.options.applicationServerKey), want = unb64u(key);
    if (cur.length !== want.length || cur.some((v, i) => v !== want[i])) { await sub.unsubscribe(); sub = null; }   // 서버 키가 바뀐 경우
  }
  sub = sub || await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(key) });
  await post('/push/subscribe', sub.toJSON());
  return '이 기기에서 자동 출퇴근 알림을 받습니다.';
}

/** 알림 끄기(이 기기만). */
export async function disable() {
  if (!supported()) return '이 기기는 알림을 받고 있지 않습니다.';
  const sub = await (await reg()).pushManager.getSubscription();
  if (sub) {
    await del('/push/subscribe?endpoint=' + encodeURIComponent(sub.endpoint)).catch(() => { });
    await sub.unsubscribe().catch(() => { });
  }
  return '이 기기의 알림을 껐습니다.';
}
