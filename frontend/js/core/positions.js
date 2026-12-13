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
/** 이보다 흐린 측정(대략적 위치: 안드로이드 '대략적 위치' 허용 등)은 출퇴근 기록에 쓰지 않는다(v4.89). */
export const COARSE_M = 300;
function gps() {
  const one = () => new Promise((res, rej) => navigator.geolocation.getCurrentPosition(
    p => res({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
    e => rej(new Error('위치 권한/측정 실패: ' + e.message)), { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }));
  // 측정 사이에 잠깐 쉰다: 콜백 직후 바로 다시 요청하면 일부 브라우저(Chromium 계열)에서 다음 측정이 시간 초과된다
  const pause = () => new Promise(r => setTimeout(r, 300));
  return (async () => {
    const out = [];
    for (let i = 0; i < 3; i++) { if (i) await pause(); out.push(await one()); }
    const worst = Math.max(...out.map(s => s.acc));
    if (worst > COARSE_M) throw new Error(`정확한 위치가 아니라서 기록하지 않았습니다(측정 오차 약 ${Math.round(worst)}m). 휴대폰 설정 › 앱 › 워크 허브 › 위치에서 "정확한 위치"를 켠 뒤 다시 눌러 주세요.`);
    return out;
  })();
}
export const getSamples = pos => (pos === 'gps' ? gps() : Promise.resolve(sim(pos)));
export const posOptions = cur => Object.entries(POS).map(([k, v]) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${v[0]}</option>`).join('');

/** 화면 안내용 거리(판정은 서버). site = {lat,lng} */
export function distTo(site, pos) {
  const p = POS[pos];
  if (!p || pos === 'gps') return null;
  const R = 6371000, r = x => x * Math.PI / 180;
  const a = Math.sin(r(site.lat - p[1]) / 2) ** 2 + Math.cos(r(p[1])) * Math.cos(r(site.lat)) * Math.sin(r(site.lng - p[2]) / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}
