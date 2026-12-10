/**
 * 서버 호출 래퍼: 토큰 첨부, 변경 요청에 Idempotency-Key 부여, 오류를 ApiError 로 변환.
 * 401 이면 토큰을 지우고 'wh:unauth' 이벤트를 낸다(로그인 화면으로 복귀).
 * (프로토타입 mock 모드는 두지 않는다: 화면은 처음부터 서버 API 로만 동작)
 * 구현 시점: Phase 0
 */
const TOKEN_KEY = 'wh_token';
const mem = {};
const store = {
  get: k => (typeof localStorage !== 'undefined' ? localStorage.getItem(k) : mem[k] ?? null),
  set: (k, v) => (typeof localStorage !== 'undefined' ? localStorage.setItem(k, v) : (mem[k] = v)),
  del: k => (typeof localStorage !== 'undefined' ? localStorage.removeItem(k) : delete mem[k]),
};
let detected = null;
export const base = () => globalThis.API_BASE ?? detected ?? '';

/** API 서버 위치 결정(처음 한 번). 우선순위: ?api=주소 > 같은 주소(/health 응답) > (로컬 http 일 때만) 같은 호스트의 :8000.
 *  VS Code Live Server(:5500) 처럼 프런트만 따로 열었을 때도 localhost:8000 의 API 를 찾는다.
 *  /healthz 가 아니라 /health: Cloud Run 이 'z' 로 끝나는 경로를 예약해 404 를 준다. */
let detecting = null;
function detectBase() {          // 동시에 여러 요청이 와도 확인은 한 번만(v4.47)
  if (globalThis.API_BASE !== undefined || detected !== null) return;
  return (detecting ||= findBase().finally(() => { detecting = null; }));
}
async function findBase() {
  const qs = globalThis.location?.search ? new URLSearchParams(globalThis.location.search).get('api') : null;
  if (qs) { store.set('wh_api', qs); }
  const saved = store.get('wh_api');
  const loc = globalThis.location;
  if (loc?.protocol === 'https:' && !saved) { detected = ''; return; }   // 운영(https): API 는 같은 주소. /health 왕복 없이 바로(첫 화면 단축)
  const local = loc && loc.protocol === 'http:';          // 운영(https) 주소에서 :8000 을 찾으면 연결 대기로 첫 화면이 멈춘다
  const cands = [...new Set([saved, '', local ? `${loc.protocol}//${loc.hostname}:8000` : null].filter(x => x !== null && x !== undefined))];
  for (const c of cands) {
    try {
      const r = await fetch(c + '/health', { signal: AbortSignal.timeout?.(4000) });
      if (r.ok && (await r.json()).ok) { detected = c; return; }
    } catch { /* 다음 후보 */ }
  }
  // 모두 실패하면 캐시하지 않는다(서버를 나중에 켜도 '다시 시도'로 복구)
}

export class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
export const getToken = () => store.get(TOKEN_KEY);
export const setToken = t => (t ? store.set(TOKEN_KEY, t) : store.del(TOKEN_KEY));

/** 홈 화면에 설치한 앱(PWA)으로 실행 중인가 */
const appMode = () => typeof matchMedia !== 'undefined' && (matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches) || (typeof navigator !== 'undefined' && navigator.standalone === true);
const uuid = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());

/** 느린 요청 표시(v4.52): 요청이 0.7초를 넘으면 'wh:slow' 로 알려 화면이 스피너를 띄운다(서버가 잠들었다 깨는 콜드 스타트 등).
 *  실시간 대기(/me/events 롱 폴링)는 원래 오래 걸리므로 세지 않는다. */
let slowN = 0;                       // 0.7초를 넘긴 채 아직 끝나지 않은 요청 수
const SLOW_MS = 700;
const slowSignal = on => globalThis.dispatchEvent?.(new CustomEvent('wh:slow', { detail: on }));
function track(path) {
  if (path.startsWith('/me/events')) return () => { };
  let slow = false;
  const t = setTimeout(() => { slow = true; if (++slowN === 1) slowSignal(true); }, SLOW_MS);
  return () => { clearTimeout(t); if (slow && --slowN === 0) slowSignal(false); };
}

export async function api(method, path, body) {
  const done = track(path);
  try { return await api_(method, path, body); } finally { done(); }
}
async function api_(method, path, body) {
  await detectBase();
  if (detected === null && globalThis.API_BASE === undefined) {   // API 서버를 못 찾음(정적 서버의 404 와 구분)
    throw new ApiError(0, 'no_api', 'API 서버를 찾을 수 없습니다. 서버를 먼저 실행하세요: scripts/dev.ps1 (기본 http://localhost:8000). 다른 주소면 주소 뒤에 ?api=http://호스트:포트 를 붙여 여세요.');
  }
  const headers = {};
  const t = getToken();
  if (t) headers.Authorization = 'Bearer ' + t;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['Idempotency-Key'] = uuid();
  if (appMode()) headers['X-App-Mode'] = 'pwa';     // 설치한 앱(PWA)에서 보낸 요청 — 서버가 GPS 기록 허용 여부를 판단
  let res;
  try {
    res = await fetch(base() + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'network', `서버에 연결할 수 없습니다. API 서버가 실행 중인지 확인하세요. (${base() || location.origin})`);
  }
  let data = null;
  try { data = await res.json(); } catch { /* 본문 없음 */ }
  if (!res.ok) {
    const e = data?.error || {};
    if (res.status === 401 && t) { setToken(null); globalThis.dispatchEvent?.(new Event('wh:unauth')); }
    throw new ApiError(res.status, e.code || 'error', e.message || `요청에 실패했습니다 (${res.status})`);
  }
  return data;
}
export const get = p => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const put = (p, b = {}) => api('PUT', p, b);
export const patch = (p, b = {}) => api('PATCH', p, b);
export const del = p => api('DELETE', p);

/** 파일 업로드(raw body): 파일명은 X-Filename 헤더(퍼센트 인코딩). 멱등키는 쓰지 않는다. */
export async function uploadFile(path, file, extra = {}) {
  await detectBase();
  if (detected === null && globalThis.API_BASE === undefined) throw new ApiError(0, 'no_api', 'API 서버를 찾을 수 없습니다. 서버를 먼저 실행하세요.');
  const headers = { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name), ...extra };
  const t = getToken();
  if (t) headers.Authorization = 'Bearer ' + t;
  let res;
  try { res = await fetch(base() + path, { method: 'POST', headers, body: file }); }
  catch { throw new ApiError(0, 'network', '서버에 연결할 수 없습니다.'); }
  let data = null;
  try { data = await res.json(); } catch { /* 본문 없음 */ }
  if (!res.ok) {
    if (res.status === 401 && t) { setToken(null); globalThis.dispatchEvent?.(new Event('wh:unauth')); }
    throw new ApiError(res.status, data?.error?.code || 'error', data?.error?.message || `업로드에 실패했습니다 (${res.status})`);
  }
  return data;
}

/** 인증이 필요한 파일 내려받기: 토큰을 붙여 받은 뒤 브라우저 저장으로 넘긴다. */
/** 인증이 필요한 파일을 Blob 으로 받는다(미리보기·내려받기 공용). */
export async function fetchBlob(path) {
  await detectBase();
  const headers = {};
  const t = getToken();
  if (t) headers.Authorization = 'Bearer ' + t;
  let res;
  try { res = await fetch(base() + path, { headers }); } catch { throw new ApiError(0, 'network', '서버에 연결할 수 없습니다.'); }
  if (!res.ok) {
    let e = {};
    try { e = (await res.json())?.error || {}; } catch { /* 본문 없음 */ }
    throw new ApiError(res.status, e.code || 'error', e.message || `내려받기에 실패했습니다 (${res.status})`);
  }
  return res.blob();
}

export async function downloadFile(path, name) {
  const url = URL.createObjectURL(await fetchBlob(path));
  const a = document.createElement('a');
  a.href = url; a.download = name || 'download';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** 스트리밍(SSE) POST: 서버가 보내는 'data: {json}' 이벤트를 하나씩 onEvent 로 넘긴다. 요청이 거절되면 ApiError. (멱등키 미사용: 한 번 보낸 질문은 재생하지 않음) */
export async function streamPost(path, body, onEvent) {
  await detectBase();
  if (detected === null && globalThis.API_BASE === undefined) {
    throw new ApiError(0, 'no_api', 'API 서버를 찾을 수 없습니다. 서버를 먼저 실행하세요: scripts/dev.ps1 (기본 http://localhost:8000).');
  }
  const headers = { 'Content-Type': 'application/json' };
  const t = getToken();
  if (t) headers.Authorization = 'Bearer ' + t;
  let res;
  const init = { method: 'POST', headers, body: JSON.stringify(body) };
  // 운영: Firebase Hosting 은 응답을 모아서 보내므로(글자가 한 번에 툭) 스트림만 Cloud Run 주소로 직접 받는다(v4.52). 막히면 같은 주소로.
  const direct = globalThis.WH_STREAM_BASE && globalThis.location?.protocol === 'https:' && base() === '' ? globalThis.WH_STREAM_BASE : '';
  try {
    res = direct ? await fetch(direct + path, init).catch(() => fetch(base() + path, init)) : await fetch(base() + path, init);
  } catch {
    throw new ApiError(0, 'network', `서버에 연결할 수 없습니다. API 서버가 실행 중인지 확인하세요. (${base() || location.origin})`);
  }
  if (!res.ok) {
    let e = {};
    try { e = (await res.json())?.error || {}; } catch { /* 본문 없음 */ }
    if (res.status === 401 && t) { setToken(null); globalThis.dispatchEvent?.(new Event('wh:unauth')); }
    throw new ApiError(res.status, e.code || 'error', e.message || `요청에 실패했습니다 (${res.status})`);
  }
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const line = buf.slice(0, i).split('\n').find(l => l.startsWith('data:'));
      buf = buf.slice(i + 2);
      let ev = null;
      try { ev = line ? JSON.parse(line.slice(5).trim()) : null; } catch { /* 깨진 조각은 건너뜀 */ }
      if (ev) onEvent(ev);
    }
  }
}
