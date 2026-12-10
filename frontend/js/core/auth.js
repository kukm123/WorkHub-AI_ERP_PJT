/**
 * 로그인·로그아웃·세션 복원.
 * - 개발 모드(AUTH_BACKEND=dev): 개발용 계정 선택 로그인(/auth/dev-*). 운영 서버는 이 경로를 막는다.
 * - 운영(AUTH_BACKEND=firebase): Google 로그인(Firebase JS) → Firebase ID 토큰을 서버(/auth/firebase)로 보내 우리 세션 토큰을 받는다.
 *   이후 요청은 개발 모드와 같은 우리 세션 토큰으로 인증한다(Firebase 세션은 바로 로그아웃).
 * 설정(/auth/config)은 시작할 때 한 번 읽어 S.cfg 에 둔다.
 * 로그인 유지: 한 번 로그인하면 90일(서버 SESSION_DAYS) 동안 이 기기에 유지되고, 지나면 다시 로그인한다(v4.47). 쓰는 동안 늘어나지 않는다.
 * 구현 시점: Phase 1 · Phase 7(Firebase)
 */
import { get, post, setToken, getToken } from './api.js';
import { S } from './state.js';
import { toast } from './toast.js';
import { initSim } from './positions.js';

const FIREBASE_SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';

export async function loadConfig() {
  try { S.cfg = await get('/auth/config'); } catch { S.cfg = S.cfg || { auth: 'dev', dev: true, geo_consent: false }; }
  globalThis.WH_STREAM_BASE = S.cfg?.stream_base || '';      // my AI 답 스트림 전용 주소(Hosting 버퍼링 우회, v4.52)
  initSim();
  return S.cfg;
}

export async function restoreSession() {
  if (!getToken()) return null;
  try { S.user = await post('/auth/session'); } catch (e) {
    S.user = null;
    if (e.code === 'token_expired') { setToken(null); toast(e.message); }    // 로그인 90일이 지남 → 다시 로그인
  }
  return S.user;
}
export async function devLogin(uid) {
  const r = await post('/auth/dev-login', { uid });
  setToken(r.token); S.user = r.user; S.page = 'my';
}
export async function devSignup(email, name) {
  const r = await post('/auth/dev-signup', { email, name });
  setToken(r.token); S.user = r.user; S.page = 'my';
}

let fb = null;
async function firebase() {
  if (fb) return fb;
  const [{ initializeApp }, auth] = await Promise.all([import(FIREBASE_SDK + 'firebase-app.js'), import(FIREBASE_SDK + 'firebase-auth.js')]);
  const app = initializeApp(S.cfg.firebase);
  fb = { auth, a: auth.getAuth(app) };
  fb.a.languageCode = 'ko';
  return fb;
}
async function exchange(user) {
  const r = await post('/auth/firebase', { id_token: await user.getIdToken() });
  setToken(r.token); S.user = r.user; S.page = 'my';
  try { await fb.auth.signOut(fb.a); } catch { /* 우리 세션만 쓴다 */ }
}
/** Google 로그인. 팝업이 막히는 환경(설치 앱·일부 모바일)은 리다이렉트로 */
export async function googleLogin() {
  const { auth, a } = await firebase();
  const provider = new auth.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const cred = await auth.signInWithPopup(a, provider);
    await exchange(cred.user);
  } catch (e) {
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/cancelled-popup-request'].includes(e?.code)) {
      sessionStorage.setItem(REDIRECT_FLAG, '1');       // 돌아오면 finishRedirect() 가 마무리
      await auth.signInWithRedirect(a, provider);
      return;
    }
    if (e?.code === 'auth/popup-closed-by-user') throw new Error('로그인 창을 닫았습니다.');
    throw e;
  }
}
/** 리다이렉트 로그인에서 돌아왔으면 세션으로 바꾼다.
 *  리다이렉트를 시작한 경우에만 확인한다: getRedirectResult 는 로그인 도메인의 숨은 iframe 을 불러와
 *  환경에 따라 오래 걸리거나 멈출 수 있어, 매번 기다리면 첫 화면이 비어 보인다. 최대 8초만 기다린다. */
const REDIRECT_FLAG = 'wh_fb_redirect';
export async function finishRedirect() {
  if (S.cfg?.auth !== 'firebase' || getToken() || !sessionStorage.getItem(REDIRECT_FLAG)) return;
  sessionStorage.removeItem(REDIRECT_FLAG);
  try {
    const { auth, a } = await firebase();
    const r = await Promise.race([auth.getRedirectResult(a), new Promise(res => setTimeout(() => res(null), 8000))]);
    if (r?.user) await exchange(r.user);
  } catch { /* 로그인 화면에서 다시 시도 */ }
}
export function logout() { setToken(null); S.user = null; }
