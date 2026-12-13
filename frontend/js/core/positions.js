/**
 * 위치 측정: 시연 위치(개발용)와 브라우저 실제 GPS. my AI 와 근태 화면이 같은 선택을 공유한다.
 * 서버에는 항상 3회 측정값(lat,lng,acc)을 보낸다. 판정은 서버가 한다.
 * 구현 시점: Phase 2
 */
export const POS = {
  hq: ['본사 인근', 37.5351, 126.9028], pg: ['판교 인근', 37.3950, 127.1109],
  bs: ['부산(외부)', 35.1796, 129.0756], fix: ['좌표 고정(의심 시연)', 37.5348, 126.9023], gps: ['내 실제 GPS(브라우저)'],
};
import { S } from './state.js';

/** GPS 근태 규칙: 휴대폰에 설치한 앱(PWA)에서만. PC·iPad·태블릿·휴대폰 브라우저는 시간만 기록(서버도 같은 규칙으로 막는다).
 *  iPad 는 데스크톱처럼 보이는 경우가 있어(맥 UA + 터치) 따로 거른다. 안드로이드 태블릿은 UA 에 'Mobile' 이 없다. */
const UA = () => (typeof navigator !== 'undefined' ? navigator.userAgent : '');
export const isTablet = () => /iPad|Tablet/i.test(UA()) || (/Macintosh/.test(UA()) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1) || (/Android/i.test(UA()) && !/Mobile/i.test(UA()));
export const isPhone = () => !isTablet() && /iPhone|iPod|Android.*Mobile/i.test(UA());
export const isStandalone = () => typeof matchMedia !== 'undefined' && (matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches) || (typeof navigator !== 'undefined' && navigator.standalone === true);
export const isMobile = isPhone;      // (예전 이름) 휴대폰인가
/** 시간만 기록되는 이유 안내 */
export const timeOnlyNote = () => (isPhone() && !isStandalone()
  ? '휴대폰 브라우저에서는 시간만 기록됩니다. GPS 출퇴근은 홈 화면에 설치한 워크 허브 앱에서만 됩니다(브라우저 메뉴 → 홈 화면에 추가).'
  : 'PC·태블릿에서는 시간만 기록됩니다(위치 없음). GPS 출퇴근은 휴대폰에 설치한 워크 허브 앱에서 하세요.');
/** 개발용 시연 위치: 서버가 개발 모드일 때만. 주소에 ?sim=1 을 붙이면 켜지고(이 브라우저에 기억) ?sim=0 으로 끈다. 운영에서는 무시. */
export function simMode() {
  if (!S.cfg?.dev) return false;
  try {
    const q = new URLSearchParams(globalThis.location?.search || '').get('sim');
    if (q === '1' || q === '0') localStorage.setItem('wh_sim', q);
    return localStorage.getItem('wh_sim') === '1';
  } catch { return false; }
}
export const canPunch = () => (isPhone() && isStandalone()) || simMode();
export const sel = { pos: 'gps' };
/** 설정(/auth/config)을 읽은 뒤 시연 위치 기본값을 맞춘다 */
export const initSim = () => {          // 시연 위치 기본값: 본사. 개발 점검용으로 주소에 &pos=bs 처럼 처음 위치를 줄 수 있다.
  const q = new URLSearchParams(globalThis.location?.search || '').get('pos');
  sel.pos = simMode() ? (q && POS[q] ? q : 'hq') : 'gps';
};

function sim(pos) {
  const [, la, ln] = POS[pos];
  if (pos === 'fix') return [0, 1, 2].map(() => ({ lat: la, lng: ln, acc: 1 }));
  return [0, 1, 2].map(() => ({ lat: la + (Math.random() - .5) * 0.0002, lng: ln + (Math.random() - .5) * 0.0002, acc: Math.round(8 + Math.random() * 25) }));
}
/** 이보다 흐린 측정은 출퇴근 기록에 쓰지 않는다(v4.89). */
export const COARSE_M = 300;
const WAIT_MS = 20000;     // 정확한 위치가 잡힐 때까지 최대로 기다리는 시간
const GRACE_MS = 3000;     // 정확한 측정이 처음 들어온 뒤 표본을 더 모으는 시간
/** 실제 GPS(v4.90): 위치를 계속 받으며(watchPosition) 오차가 COARSE_M 안으로 들어온 측정만 모은다.
 *  휴대폰은 GPS 가 잡히기 전에 기지국·Wi-Fi 기반의 흐린 위치(오차 수 km)를 먼저 주므로 첫 값을 바로 쓰지 않는다.
 *  정확한 측정 3개가 모이거나, 첫 정확한 측정 뒤 3초가 지나면 끝(3개가 안 되면 받은 것을 반복해 3개로).
 *  20초 동안 정확한 측정이 없으면 기록하지 않는다. onProgress(오차 m) 로 진행을 알린다. */
function gps(onProgress) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('이 기기는 위치 기능을 지원하지 않습니다.'));
    const good = [];
    let best = Infinity, done = false, grace = null, wid = null;
    const finish = err => {
      if (done) return;
      done = true;
      if (wid != null) navigator.geolocation.clearWatch(wid);
      clearTimeout(limit); clearTimeout(grace);
      if (err) return reject(err);
      const top = [...good].sort((a, b) => a.acc - b.acc).slice(0, 3);
      while (top.length < 3) top.push({ ...top[0] });
      resolve(top);
    };
    const limit = setTimeout(() => finish(good.length ? null : new Error(best === Infinity
      ? '위치를 측정하지 못해 기록하지 않았습니다. 실외나 창가로 이동한 뒤 다시 시도해 주세요.'
      : `정확한 위치를 잡지 못해 기록하지 않았습니다(20초 동안 오차 약 ${Math.round(best)}m). 실외나 창가로 이동하거나, 휴대폰 설정 › 위치 › "위치 정확도 개선"을 켠 뒤 다시 시도해 주세요.`)), WAIT_MS);
    wid = navigator.geolocation.watchPosition(p => {
      const s = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy };
      best = Math.min(best, s.acc);
      try { onProgress?.(Math.round(s.acc)); } catch { /* 화면 갱신 실패는 무시 */ }
      if (s.acc > COARSE_M) return;
      good.push(s);
      if (good.length >= 3) finish();
      else if (!grace) grace = setTimeout(() => finish(), GRACE_MS);
    }, e => {
      if (e.code === 1) finish(new Error('위치 권한이 꺼져 있어 기록하지 않았습니다. 휴대폰 설정에서 워크 허브의 위치 권한(정확한 위치)을 켜 주세요.'));
      // 시간 초과·일시적 측정 실패는 전체 대기 시간(20초) 안에서 계속 기다린다
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: WAIT_MS });
  });
}
export const getSamples = (pos, onProgress) => (pos === 'gps' ? gps(onProgress) : Promise.resolve(sim(pos)));
export const posOptions = cur => Object.entries(POS).map(([k, v]) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${v[0]}</option>`).join('');

/** 화면 안내용 거리(판정은 서버). site = {lat,lng} */
export function distTo(site, pos) {
  const p = POS[pos];
  if (!p || pos === 'gps') return null;
  const R = 6371000, r = x => x * Math.PI / 180;
  const a = Math.sin(r(site.lat - p[1]) / 2) ** 2 + Math.cos(r(p[1])) * Math.cos(r(site.lat)) * Math.sin(r(site.lng - p[2]) / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}
