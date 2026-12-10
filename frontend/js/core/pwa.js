/**
 * 앱 설치(PWA)·업데이트.
 * - 설치: 안드로이드·데스크톱 크롬 계열은 브라우저 설치 창(beforeinstallprompt), 아이폰은 '공유 → 홈 화면에 추가' 안내.
 * - 업데이트(강제): 서버가 /auth/config 로 화면 코드 버전(app_version)을 알려 준다. 설치한 앱이 시작하거나 다시 화면에 나타날 때
 *   마지막으로 받은 버전과 다르면 서비스 워커 갱신 → 캐시 전부 삭제 → 새로 고침으로 새 코드를 강제로 받는다.
 *   설정의 [지금 업데이트]는 같은 동작을 버전과 상관없이 바로 한다.
 * 구현 시점: T1(테스트 배포)
 */
import { get } from './api.js';
import { S } from './state.js';
import { isStandalone } from './positions.js';

const VER_KEY = 'wh_app_ver';
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** 'installed' 설치한 앱으로 실행 중 / 'prompt' 설치 창을 띄울 수 있음 / 'ios' 홈 화면에 추가 안내 / 'manual' 브라우저 메뉴 안내 */
export function installState() {
  if (isStandalone()) return 'installed';
  if (globalThis.__installPrompt) return 'prompt';
  return isIOS() ? 'ios' : 'manual';
}
export const INSTALL_HELP = {
  ios: 'Safari 아래 [공유] 버튼 → [홈 화면에 추가]를 누른 뒤, 홈 화면의 워크 허브 앱으로 여세요.',
  manual: '브라우저 메뉴(⋮) → [앱 설치] 또는 [홈 화면에 추가]를 누른 뒤, 설치된 워크 허브 앱으로 여세요.',
};

/** 설치 창을 띄운다. 띄울 수 없으면 안내 문구를 돌려준다(화면이 토스트로 표시). */
export async function install() {
  const p = globalThis.__installPrompt;
  if (!p) return INSTALL_HELP[isIOS() ? 'ios' : 'manual'];
  try { await p.prompt(); } catch { return INSTALL_HELP.manual; }      // 설치 창을 띄울 수 없는 상황(사용자 동작 아님·이미 사용) → 메뉴 안내
  let out = null;
  try { out = (await p.userChoice)?.outcome; } catch { /* 취소 */ }
  globalThis.__installPrompt = null;
  return out === 'accepted' ? '설치했습니다. 홈 화면의 워크 허브 앱으로 여세요.' : '설치를 취소했습니다.';
}

export const currentVersion = () => localStorage.getItem(VER_KEY) || '';

/** 새 코드로 강제 업데이트: 서비스 워커 갱신 → 앱 캐시 전부 삭제 → 새로 고침 */
export async function forceUpdate(ver = S.cfg?.app_version) {
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations?.()) || [];
    await Promise.all(regs.map(r => r.update().catch(() => { })));
    regs.forEach(r => r.waiting?.postMessage('skip'));
  } catch { /* 서비스 워커 없음 */ }
  try { await Promise.all((await caches.keys()).map(k => caches.delete(k))); } catch { /* 캐시 없음 */ }
  if (ver) localStorage.setItem(VER_KEY, ver);
  location.reload();
}

/** 설치한 앱: 서버 버전이 마지막으로 받은 버전과 다르면 강제 업데이트. 브라우저는 버전만 기록(일반 새로 고침으로 최신). */
export async function checkVersion(cfg = S.cfg) {
  const v = cfg?.app_version;
  if (!v) return false;
  const had = currentVersion();
  if (!had || !isStandalone()) { localStorage.setItem(VER_KEY, v); return false; }
  if (had === v) return false;
  await forceUpdate(v);
  return true;
}

/** 설치한 앱이 백그라운드에 있다가 다시 열릴 때도 새 버전을 확인한다(앱을 닫지 않고 쓰는 경우). */
export function watchVersion() {
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || !isStandalone()) return;
    try { const cfg = await get('/auth/config'); S.cfg = { ...S.cfg, app_version: cfg.app_version }; await checkVersion(cfg); } catch { /* 오프라인 */ }
  });
}
