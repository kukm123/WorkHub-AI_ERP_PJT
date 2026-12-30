/**
 * 시작점: 세션 복원 → 화면 선택(로그인/승인 대기/근태/관리) → 이벤트 위임.
 * 페이지 모듈 규약: load() 서버 데이터 갱신, html() 화면 문자열, act(name, el) 클릭 동작,
 * input(el)/change(el) 입력 처리. act 가 false 를 돌려주면 서버 재조회 없이 다시 그리기만 한다.
 * 공통 동작: 처리 중 중복 클릭 방지·상단 진행 표시, data-confirm 디자인 확인창(core/dialog.js), data-enter(Enter 로 버튼 실행),
 *           불러오기 실패 시 오류 화면(다시 시도), 다시 그릴 때 포커스 유지, 관리자 대기 건수 배지.
 * 구현 시점: Phase 0
 */
import { finishRedirect, loadConfig, restoreSession } from './core/auth.js';
import { checkVersion, watchVersion } from './core/pwa.js';
import { ensureLocation } from './core/locGate.js';
import { S, isAdmin, canTax } from './core/state.js';
import { markScroll } from './core/util.js';
import { toast } from './core/toast.js';
import { confirmDialog } from './core/dialog.js';
import { esc, skel, spinner } from './core/util.js';
import * as nav from './pages/nav.js';
import * as login from './pages/login.js';
import * as my from './pages/my.js';
import * as pjt from './pages/pjt.js';
import * as reg from './pages/reg.js';
import * as close from './pages/close.js';
import * as dash from './pages/dash.js';
import * as att from './pages/att.js';
import * as settings from './pages/settings.js';
import * as admin from './pages/admin/index.js';

const AUTH_ACTS = ['login', 'logout', 'signup', 'google-login'];
const PAGES = { my, pjt, reg, close, att, dash, set: settings };
const TITLES = { my: 'my AI', pjt: 'PJT수행', reg: 'PJT등록', close: 'PJT완료', att: '캘린더근태', dash: '대시보드', set: '설정' };
const pageModule = () => (!S.user || S.user.status !== 'active') ? login : (S.page === 'dash' && !canTax(S.user)) ? my : (PAGES[S.page] || my);
const titleOf = () => (!S.user ? '로그인' : S.user.status !== 'active' ? '승인 대기' : TITLES[S.page] || 'my AI');

let busy = 0, loadError = null;
function setBusy(on) {
  busy = Math.max(0, busy + (on ? 1 : -1));
  document.body.classList.toggle('busy', busy > 0);
  document.getElementById('page')?.setAttribute('aria-busy', String(busy > 0));
}

function handleError(e) {
  if (e.status === 401) { S.user = null; toast(e.code === 'token_revoked' ? '권한이 바뀌어 다시 로그인해야 합니다.' : e.code === 'token_expired' ? e.message : '로그인이 필요합니다.'); return; }
  toast(e.message || String(e));
}

/** 로딩 표시(v4.47): 0.15초 안에 끝나면 아무것도 바꾸지 않는다(깜빡임 방지). 넘으면
 *  full=true(첫 접속·상단 탭 이동) → 본문 전체를 스피너로, 그 밖에는 data-skel 로 지정한 영역만 스켈레톤으로. */
const LOAD_DELAY = 150;
function later(fn) { const t = setTimeout(fn, LOAD_DELAY); return () => clearTimeout(t); }
function showSpinner() {
  const el = document.getElementById('page');
  if (!el) return;
  el.classList.remove('page-fill');
  el.innerHTML = spinner();
}

async function reload(full = false, seq = navSeq) {
  const key = pageKey(), mod = pageModule();      // 불러오는 중 다른 탭으로 가도 이 화면의 캐시로 기록
  setBusy(true);
  loadError = null;
  const cancel = full ? later(showSpinner) : () => { };
  try {
    await mod.load();
    loadedAt.set(key, Date.now());
    if (seq !== navSeq) return;                 // 그 사이 다른 화면으로 이동함
    if (S.user && isAdmin(S.user) && pageModule() !== settings) await admin.refreshBadges().catch(() => { });   // 어느 탭에서든 설정 탭 배지 갱신
  } catch (e) {
    if (seq !== navSeq && e.status !== 401) return;  // 이미 떠난 화면의 실패는 지금 화면에 표시하지 않는다
    if (e.status !== 401) loadError = e;
    handleError(e);
  } finally { cancel(); setBusy(false); }
  if (seq !== navSeq) return;
  render();
}

// 한글 입력(IME) 조합 중에는 다시 그리지 않고 조합이 끝나면 그린다 — my AI 가 뒤에서 답을 쓰는 동안에도 입력이 깨지지 않게.
let composing = false, deferred = false;
document.addEventListener('compositionstart', () => { composing = true; });
document.addEventListener('compositionend', () => { composing = false; if (deferred) { deferred = false; setTimeout(render, 0); } });

function render() {
  if (composing) { deferred = true; return; }
  const ae = document.activeElement, focusId = ae?.id || null;
  let sel = null;
  try { if (ae && (ae.tagName === 'TEXTAREA' || (ae.tagName === 'INPUT' && ae.type === 'text'))) sel = [ae.selectionStart, ae.selectionEnd, ae.scrollTop]; } catch { /* 선택 불가 */ }
  document.getElementById('nav').innerHTML = nav.html({ set: S.user && isAdmin(S.user) ? settings.badgeCount() : 0 });
  const el = document.getElementById('page'), top = el.scrollTop;
  const mod = pageModule();
  el.classList.toggle('page-fill', !!mod.fill && !loadError);
  el.innerHTML = loadError
    ? `<div class="wrap" style="max-width:34rem"><div class="pane center"><div class="bold mb">화면을 불러오지 못했습니다</div><div class="muted mb2">${esc(loadError.message)}</div><button class="btn btn-p" data-act="retry">다시 시도</button></div></div>`
    : pageModule().html();
  el.scrollTop = top;
  if (!loadError) mod.afterRender?.();
  try { markScroll(el); } catch { /* 표 안내는 보조 */ }
  document.title = titleOf() + ' · 워크 허브';
  if (focusId) {
    const f = document.getElementById(focusId);
    if (f) {
      f.focus();
      if (f.tagName === 'TEXTAREA' || (f.tagName === 'INPUT' && f.type === 'text')) {
        try {                                                    // 쓰던 자리(커서·선택 범위) 그대로
          const n = f.value.length;
          if (sel) { f.setSelectionRange(Math.min(sel[0], n), Math.min(sel[1], n)); f.scrollTop = sel[2]; } else f.setSelectionRange(n, n);
        } catch { /* 불가한 입력 형식 */ }
      }
    }
  }
}

let shown = null;       // 지금 그려져 있는 화면(다른 화면으로 갈 때만 전체 스피너)
let navSeq = 0;         // 화면 이동 순번: 앞선 이동의 늦은 응답이 새 화면을 덮지 않게(v4.52)
/** 탭 캐시(v4.52, stale-while-revalidate): 한 번 불러온 화면은 탭을 다시 열 때 기억해 둔 자료로 바로 그리고,
 *  FRESH_MS 가 지났으면 뒤에서 새로 받아 바뀐 부분을 다시 그린다(진행 막대만, 화면은 막지 않음). 자료는 메모리에만(새로 고침·로그아웃 시 비움). */
const FRESH_MS = 20_000;
const loadedAt = new Map();
const pageKey = () => (S.user ? S.user.id : '-') + ':' + S.page + ':' + (pageModule() === login ? 'login' : '');
export const forgetPages = () => loadedAt.clear();
async function go(page) {
  const seq = ++navSeq;
  S.page = PAGES[page] ? page : 'my';
  try { document.getElementById('nav').innerHTML = nav.html({ set: S.user && isAdmin(S.user) ? settings.badgeCount() : 0 }); } catch { /* 첫 화면 전 */ }   // 누른 탭을 바로 선택 표시(v4.52)
  try { sessionStorage.setItem('wh_page', S.page); } catch { /* 저장 불가 환경 */ }   // 같은 탭 새로 고침만 유지, 새로 접속하면 my AI(v4.52)
  const key = pageKey(), at = loadedAt.get(key);
  if (at && !loadError && pageModule() !== login) {          // 기억해 둔 화면: 바로 그리고, 오래됐으면 뒤에서 새로 받는다
    render();
    shown = key;
    if (Date.now() - at > FRESH_MS) await refreshQuiet(seq, key);
    return;
  }
  await reload(shown !== key, seq);
  shown = key;
}

/** 뒤에서 새로 받기: 실패해도 보던 화면을 지우지 않는다(다음 이동·동작 때 다시 시도). */
async function refreshQuiet(seq, key) {
  setBusy(true);
  const mod = pageModule();
  try {
    await mod.load();
    loadedAt.set(key, Date.now());
    if (seq === navSeq) render();
  } catch (e) {
    if (e.status === 401) { handleError(e); await reload(); }
  } finally { setBusy(false); }
}

/** data-skel="#영역" [data-skel-kind="table|list|card|cal"] [data-skel-n="6"] 이 붙은 버튼을 누르면,
 *  처리가 0.15초를 넘을 때 그 영역만 스켈레톤으로 바꿔 '조회 중'임을 보여 준다(나머지 화면은 그대로). */
function skelFor(a) {
  const sel = a.dataset.skel;
  if (!sel) return () => { };
  return later(() => {
    const t = document.querySelector(sel);
    if (t) { t.setAttribute('aria-busy', 'true'); t.innerHTML = skel(+(a.dataset.skelN || 0) || (a.dataset.skelKind === 'cal' ? 35 : 6), a.dataset.skelKind || 'list'); }
  });
}

let inflight = false;
document.addEventListener('click', async e => {
  const a = e.target.closest('[data-act]');
  if (!a || a.disabled) return;
  if (a.dataset.act === 'page' && inflight && !a.dataset.confirm) {      // 상단 탭 이동은 다른 처리가 끝나기를 기다리지 않는다(v4.52)
    if (a.dataset.pid) S.pjtId = a.dataset.pid;
    try { await go(a.dataset.id); } catch (err) { handleError(err); render(); }
    return;
  }
  if (inflight) return;
  if (a.dataset.confirm && !(await confirmDialog(a.dataset.confirm, { danger: a.classList.contains('btn-d') }))) return;
  const name = a.dataset.act;
  inflight = true;
  const modal = !!a.dataset.modal;      // 지도 선택창처럼 사용자 입력을 기다리는 동작은 진행 표시를 켜지 않는다
  if (!modal) setBusy(true);
  const unskel = skelFor(a);
  try {
    if (name === 'retry') return await reload();
    if (name === 'page') { if (a.dataset.pid) S.pjtId = a.dataset.pid; if (a.dataset.sec && a.dataset.id === 'att') att.setSec(a.dataset.sec); return await go(a.dataset.id); }   // v5.6f data-sec: 업무 안의 탭
    if (AUTH_ACTS.includes(name)) { await login.act(name, a); Object.values(PAGES).forEach(m => m.reset?.()); forgetPages(); return await go('my'); }
    const handled = await pageModule().act(name, a);
    if (handled === 'keep') return;                      // 화면을 그대로 둔다(예: 파일 선택 창을 연 직후)
    if (handled === false) return render();
    for (const k of loadedAt.keys()) loadedAt.set(k, 1);   // 처리한 내용이 다른 탭에도 보이게: 다음에 열 때 뒤에서 새로 받는다
    await reload();
  } catch (err) {
    handleError(err);
    if (err.status === 401) await reload(); else render();
  } finally { unskel(); inflight = false; if (!modal) setBusy(false); }
});

const TOUCH = () => !!globalThis.matchMedia?.('(pointer: coarse)').matches && !globalThis.matchMedia?.('(any-pointer: fine)').matches;
document.addEventListener('keydown', e => {
  const act = e.target?.dataset?.enter;
  if (e.key === 'Tab' && e.target?.id === 'inp' && !e.shiftKey) {   // my AI 명령어 자동완성
    const pop = document.getElementById('m-pop'), first = pop && pop.querySelector('button');
    if (first && pop.style.display !== 'none') { e.preventDefault(); first.click(); }
    return;
  }
  if (e.key === 'Escape') { document.querySelector('[data-esc]')?.click(); return; }   // 열려 있는 슬라이드 창 닫기
  if (e.key === 'Enter' && act && e.target.tagName === 'TEXTAREA' && TOUCH()) return;        // 휴대폰·태블릿 키패드: Enter 는 줄바꿈, 보내기는 [전송] 버튼만(v4.52)
  if (e.key === 'Enter' && !e.shiftKey && act && !e.isComposing) { e.preventDefault(); document.querySelector(`[data-act="${act}"]`)?.click(); }
});
document.addEventListener('input', e => {
  try { if (pageModule().input?.(e.target) === 'rerender') render(); } catch (err) { handleError(err); }
});
document.addEventListener('change', async e => {
  try {
    const r = await pageModule().change?.(e.target);
    if (r === 'rerender') render(); else if (r === 'reload') await reload();
  } catch (err) { handleError(err); await reload(); }
});
globalThis.addEventListener('wh:unauth', () => { S.user = null; forgetPages(); });
// 파일을 화면 밖(헤더·정보 패널 등)에 놓으면 브라우저가 파일을 여는 대신 안내(v4.58). 놓기 영역(.msgr)은 자기 핸들러가 먼저 처리한다.
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
globalThis.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
globalThis.addEventListener('drop', e => {
  if (!hasFiles(e) || e.defaultPrevented) return;
  e.preventDefault();
  toast('문서는 my AI 또는 PJT 방 화면 안에 끌어다 놓아 주세요.');
});
// 느린 요청(0.7초 넘음: 서버가 잠들었다 깨는 중 등)이 있으면 화면 위에 스피너 알림(v4.52)
globalThis.addEventListener('wh:slow', e => {
  let el = document.getElementById('slow');
  if (!el) { el = document.createElement('div'); el.id = 'slow'; el.className = 'slow-pill'; el.setAttribute('role', 'status'); el.innerHTML = '<span class="spin sm" aria-hidden="true"></span><span>불러오는 중…</span>'; document.body.appendChild(el); }
  el.classList.toggle('on', !!e.detail);
});
globalThis.addEventListener('wh:render', () => render());
let rsz = 0;
globalThis.addEventListener('resize', () => { clearTimeout(rsz); rsz = setTimeout(() => { try { markScroll(document.getElementById('page')); } catch { /* 보조 */ } }, 150); });   // v5.6b 화면 회전·창 크기 변경 때 표 스크롤 안내 다시
globalThis.addEventListener('wh:busy', e => setBusy(!!e.detail));                 // my AI 뒤에서 도는 처리: 진행 막대만(화면은 막지 않음)
globalThis.addEventListener('wh:error', async e => { handleError(e.detail); if (e.detail?.status === 401) await reload(); else render(); });      // 오래 걸리는 동작 중간에 화면 갱신(예: my AI 생각 중 표시)

(async function start() {
  const session = restoreSession();  // 저장된 로그인(90일)을 설정 읽기와 동시에 확인 — 첫 화면 왕복 단축(v4.47)
  await loadConfig();                // 로그인 방식·개발 모드(시연 위치·개발 도구 노출)·위치 동의 필요 여부
  if (await checkVersion()) return;  // 설치한 앱: 새 버전이면 캐시 비우고 새로 고침(강제 업데이트)
  watchVersion();
  await finishRedirect();            // Google 리다이렉트 로그인에서 돌아온 경우
  await session;                     // 설정과 동시에 시작해 둔 로그인 확인(90일 유지 토큰)
  S.ready = true;
  // 알림(자동 출퇴근)을 눌러 열린 경우: ?auto=in|out → my AI 에서 자동 기록 시도, ?page=att → 근태 화면. 주소의 표시는 지운다.
  const q = new URLSearchParams(location.search), auto = q.get('auto'), page = q.get('page');
  if (auto === 'in' || auto === 'out') globalThis.__autoKind = auto;
  if (auto || page) { q.delete('auto'); q.delete('page'); history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash); }
  let last = null; try { last = sessionStorage.getItem('wh_page'); localStorage.removeItem('wh_page'); } catch { /* 저장 불가 */ }
  await go(auto ? 'my' : PAGES[page] ? page : last || 'my');
  ensureLocation();                  // 설치한 휴대폰 앱을 열 때마다: 정확한 위치 권한 확인(v4.88)
})();

// 앱이 열려 있을 때 알림을 누르면 서비스 워커가 알려 준다(sw.js notificationclick).
navigator.serviceWorker?.addEventListener?.('message', async e => {
  if (e.data?.type !== 'auto' || !S.user) return;
  const u = new URL(e.data.url, location.href), kind = u.searchParams.get('auto'), page = u.searchParams.get('page');
  if (kind === 'in' || kind === 'out') { globalThis.__autoKind = kind; await go('my'); }
  else if (PAGES[page]) await go(page);
});
