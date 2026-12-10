/**
 * 로그인 화면: 운영은 Google 로그인(처음이면 가입 신청 → 관리자 승인), 개발 모드는 개발용 계정 선택 + 신규 가입 신청. 승인 대기·반려·정지 안내.
 * 구현 시점: Phase 1
 */
import { get } from '../core/api.js';
import { devLogin, devSignup, googleLogin, logout } from '../core/auth.js';
import { ROLE_NAME, ST_NAME, S } from '../core/state.js';
import { chip, esc, val } from '../core/util.js';

let accounts = [];

export async function load() {
  accounts = S.user || S.cfg?.auth !== 'dev' ? [] : await get('/auth/dev-accounts');
}

export function html() {
  const u = S.user;
  if (u) {
    const rej = u.status === 'rejected', sus = u.status === 'suspended';
    return `<div class="wrap" style="max-width:30rem"><div class="pane center">
      <div class="bold mb" style="font-size:1.1rem">${rej ? '가입이 반려되었습니다' : sus ? '계정이 정지되었습니다' : '관리자 승인 대기 중입니다'}</div>
      <div class="muted mb2">${esc(u.email)}<br>${rej ? '사유: ' + esc(u.reason || '-') : sus ? '관리자에게 문의하세요.' : '관리자가 신청을 확인하고 인사·출퇴근 정보를 등록하면 사용할 수 있습니다.'}</div>
      <button class="btn" data-act="logout">로그아웃</button></div></div>`;
  }
  if (S.cfg?.auth === 'firebase') {
    return `<div class="wrap" style="max-width:26rem"><div class="pane center" style="padding:2.5rem 1.5rem">
      <img src="icons/icon-192.png" alt="" width="64" height="64" style="border-radius:16px">
      <div class="bold mt" style="font-size:1.35rem">워크 허브</div><div class="muted mb2">회사 Google 계정으로 로그인하세요.</div>
      <button class="btn btn-p" style="padding:.7rem 1.2rem;font-size:1rem" data-act="google-login">Google 계정으로 로그인</button>
      <div class="muted small mt2">처음 로그인하면 '승인 대기'가 되고, 관리자가 승인하면 사용할 수 있습니다.<br>GPS 출퇴근은 휴대폰에서 이 화면을 <b>홈 화면에 추가(앱 설치)</b>한 뒤 앱에서만 됩니다.</div>
    </div></div>`;
  }
  return `<div class="wrap" style="max-width:34rem"><div class="pane center">
    <div class="bold" style="font-size:1.25rem">워크 허브</div>
    <div class="muted mb2">개발용 로그인입니다(개발 모드). 운영 서버는 Google 로그인만 씁니다.</div>
    <div class="col">${accounts.map(a => `<button class="btn" style="padding:.6rem" data-act="login" data-uid="${esc(a.id)}">
      <b>${esc(a.name)}</b> · ${esc(a.email)} ${chip(a.status === 'active' ? ROLE_NAME[a.role] : ST_NAME[a.status], a.status === 'active' ? 'ok' : '')}</button>`).join('')}</div>
    <div class="mt2 bold small muted">새 Gmail로 가입 신청</div>
    <div class="row mt" style="justify-content:center"><input id="su-email" class="fld" data-enter="signup" style="max-width:15rem" placeholder="이메일" aria-label="이메일">
      <input id="su-name" class="fld" data-enter="signup" style="max-width:8rem" placeholder="이름" aria-label="이름"><button class="btn btn-p" data-act="signup">가입 신청</button></div>
    <div class="muted small mt">처음 로그인하면 '승인 대기'가 됩니다. 소유자 이메일(OWNER_EMAILS)은 바로 소유자로 시작합니다.</div>
  </div></div>`;
}

export async function act(a, el) {
  if (a === 'login') await devLogin(el.dataset.uid);
  else if (a === 'google-login') await googleLogin();
  else if (a === 'signup') await devSignup(val('su-email'), val('su-name'));
  else if (a === 'logout') logout();
  else return false;
}
