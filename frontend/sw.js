/**
 * 서비스 워커(PWA): 앱 파일은 '네트워크 우선 + 오프라인일 때 캐시'로 제공해 설치형 앱을 가능하게 한다.
 * 서버 API 응답(근태·인증 등)은 절대 캐시하지 않는다 — 출퇴근 기록은 항상 서버에 직접 간다.
 * 구현 시점: T0(PWA)
 */
const CACHE = 'workhub-shell-v2';
const SHELL = ['./', './index.html', './css/app.css', './js/main.js', './manifest.webmanifest', './icons/icon-192.png'];
const STATIC = /\/(css|js|icons|vendor)\/|\/(index\.html|manifest\.webmanifest)?$/;

self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', e => { if (e.data === 'skip') self.skipWaiting(); });     // 설정 [지금 업데이트]

// 웹 푸시(v4.43 자동 출퇴근 알림): 서버는 제목·본문·열 주소만 보낸다(위치·근태 기록 없음).
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: '워크 허브', body: e.data?.text() || '' }; }
  e.waitUntil(self.registration.showNotification(d.title || '워크 허브', {
    body: d.body || '', tag: d.tag || 'workhub', renotify: true, icon: './icons/icon-192.png', badge: './icons/icon-192.png',
    data: { url: d.url || './' },
  }));
});
// 알림을 누르면: 열린 앱이 있으면 그 창으로 가서 자동 기록을 시작하게 하고, 없으면 주소로 연다(?auto=in|out).
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    const c = cs.find(x => x.url.startsWith(self.registration.scope));
    if (c) { c.postMessage({ type: 'auto', url }); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !STATIC.test(u.pathname)) return;   // API·외부(지도 타일·Firebase)는 그대로
  // cache:'no-cache' — 브라우저 HTTP 캐시가 오래된 코드를 주지 않게 매번 서버에 확인(바뀌지 않았으면 304 로 가볍게)
  // (navigate 요청은 옵션을 붙여 다시 만들 수 없어 주소로 새 요청을 만든다)
  e.respondWith(fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request).then(r => r || caches.match('./index.html'))));
});
