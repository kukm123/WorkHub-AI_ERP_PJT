/**
 * 상단 내비: my AI · 근태/캘린더 · PJT수행 · PJT등록 · PJT완료 · 설정. 사용자·역할 표시, 로그아웃.
 * '예정' 탭은 흐리게 표시하되 눌러서 안내 화면을 볼 수 있다. 차단은 서버가 하며 화면은 편의일 뿐이다.
 * 구현 시점: Phase 0
 */
import { ROLE_NAME, S, isGlobalAdmin } from '../core/state.js';
import { chip, esc } from '../core/util.js';

export const TABS = [['my', 'my AI'], ['att', '근태/캘린더'], ['pjt', 'PJT수행'], ['reg', 'PJT등록'], ['close', 'PJT완료'], ['dash', '대시보드', false, 'admin'], ['set', '설정']];
/** 휴대폰(좁은 화면)에서 한 줄에 다 들어가도록 쓰는 짧은 이름 */
const SHORT = { my: 'my AI', att: '근태', pjt: '수행', reg: '등록', close: '완료', dash: '대시보드', set: '설정' };
/** 대시보드는 전사 관리자·소유자에게만 보인다(서버도 403) */
export const visibleTabs = u => TABS.filter(t => t[3] !== 'admin' || isGlobalAdmin(u));

export function html(badges = {}) {
  const u = S.user;
  if (!u || u.status !== 'active') {
    return `<span class="brand">워크 허브</span><span class="sp"></span>${u ? '<button class="btn" data-act="logout">로그아웃</button>' : ''}`;
  }
  return `<span class="brand">워크 허브</span>` + visibleTabs(u).map(([k, n, planned]) =>
    `<button class="tab ${S.page === k ? 'on' : ''} ${planned ? 'planned' : ''}" data-act="page" data-id="${k}" ${S.page === k ? 'aria-current="page"' : ''}${planned ? ' title="예정"' : ''} aria-label="${esc(n)}"><span class="t-long">${n}</span><span class="t-short" aria-hidden="true">${SHORT[k] || n}</span>${badges[k] ? `<span class="badge">${badges[k]}</span>` : ''}</button>`).join('') +
    `<span class="sp"></span><span class="small who">${esc(u.name)} ${chip(ROLE_NAME[u.role], u.role === 'member' ? '' : 'ok')}</span>
     <button class="btn nav-out" data-act="logout" style="margin-left:.5rem">로그아웃</button>`;
}
