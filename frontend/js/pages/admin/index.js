/**
 * 설정 > 관리 탭 구성: 묶음 5개(직원 / 근태 / 회사 기준 / PJT / 로그·모니터링) › 묶음 안 화면. 소유자만 '관리자 지정'·설정 변경 가능(서버가 차단, 화면은 숨김/비활성).
 * 구현 시점: Phase 1
 */
import { S, isGlobalAdmin, isOwner } from '../../core/state.js';
import { chip as chipHtml, esc } from '../../core/util.js';
import { get } from '../../core/api.js';
import { SET, loadSettings } from './common.js';
import * as req from './req.js';
import * as staff from './staff.js';
import * as chk from './chk.js';
import * as week from './week.js';
import * as org from './org.js';
import * as place from './place.js';
import * as leaves from './leaves.js';
import * as rule from './rule.js';
import * as labor from './labor.js';
import * as ranks from './ranks.js';
import * as pkind from './pkind.js';
import * as grant from './grant.js';
import * as audit from './audit.js';
import * as contract from './contract.js';
import * as pay from './pay.js';

const TABS = { req: ['가입 신청', req], staff: ['직원·인사정보', staff], grant: ['관리자 지정', grant],
  chk: ['근태 확인', chk], week: ['근태 현황·마감', week], leave: ['연차 관리', leaves],
  org: ['조직·근로제도', org], place: ['사업장·거래처', place], rule: ['초과·보상 규칙', rule], ranks: ['직급', ranks], pkind: ['PJT 구분', pkind], labor: ['PJT 인건비 기준', labor],
  audit: ['로그·모니터링', audit], contract: ['계약서', contract], pay: ['급여 계산', pay] };
// 2단계는 묶음 4개, 3단계(묶음 안)는 화면. 묶음을 누르면 그 묶음에서 마지막으로 본(없으면 첫) 화면을 연다.
const GROUPS = [['people', '직원', ['req', 'staff', 'grant', 'contract']], ['att', '근태', ['chk', 'week', 'leave', 'pay']],
  ['base', '회사 기준', ['org', 'place', 'rule', 'ranks']], ['pjt', 'PJT', ['pkind', 'labor']], ['log', '로그·모니터링', ['audit']]];
let tab = 'req';
const lastOf = {};                 // 묶음 id → 마지막으로 본 화면
export function reset() { tab = 'req'; staff.reset(); org.reset(); chk.reset(); pkind.reset(); ranks.reset(); contract.reset(); pay.reset(); }
let counts = { req: 0, chk: 0 };
const scopeNames = () => (S.user.scope || []).map(id => SET.data?.orgs.find(o => o.id === id)?.path || id).join(', ') || '-';

// 조직 관리자(지역 관리자)는 담당 본부·팀·파트 직원의 근태 확인·현황/마감·직원 조회·연차 조회, v5.8 계약서·급여 조회(보기만)를 쓴다.
const ORG_TABS = ['chk', 'week', 'staff', 'leave', 'contract', 'pay'];
const OWNER_TABS = ['grant'];      // 소유자만 보는 화면(AI 연결은 설정 > AI·MCP 연결)
const visible = () => Object.keys(TABS).filter(k => (isGlobalAdmin(S.user) ? (!OWNER_TABS.includes(k) || isOwner(S.user)) : ORG_TABS.includes(k)));
const first = () => visible()[0];
const curTab = () => (visible().includes(tab) ? tab : first());
const cur = () => TABS[curTab()][1];
const groups = () => GROUPS.map(([id, name, ks]) => [id, name, ks.filter(k => visible().includes(k))]).filter(g => g[2].length);
const groupOf = k => groups().find(g => g[2].includes(k));
const sum = ks => ks.reduce((n, k) => n + (counts[k] || 0), 0);
const badge = n => (n ? `<span class="badge">${n}</span>` : '');

export async function load() {
  if (!visible().includes(tab)) tab = first();
  await loadSettings();
  await cur().load();
  await refreshBadges();
}

export async function refreshBadges() {
  const [u, q] = await Promise.all([get('/admin/users?status=pending'), get('/admin/attendance/pending')]);
  counts = { req: u.length, chk: q.pending.length + q.ot_requests.length };
}

export function html() {
  const t = curTab(), g = groupOf(t);
  const scope = isGlobalAdmin(S.user) ? '' : `<div class="small muted mb">${chipHtml('조직 관리자')} 담당 조직(${esc(scopeNames())}) 소속 직원만 보이고 처리할 수 있습니다.</div>`;
  const l2 = groups().map(([id, name, ks]) => `<button class="tab ${g[0] === id ? 'on' : ''}" role="tab" aria-selected="${g[0] === id}" data-act="adm-grp" data-id="${id}" data-skel="#adm-body" data-skel-kind="table" data-leaves="${ks.join(' ')}">${name}${badge(sum(ks))}</button>`).join('');
  const sub = g[2].length > 1 ? `<div class="tabs-sub" role="tablist" aria-label="${g[1]} 메뉴">${g[2].map(k => `<button class="tab ${t === k ? 'on' : ''}" role="tab" aria-selected="${t === k}" data-act="adm-tab" data-id="${k}" data-skel="#adm-body" data-skel-kind="table">${TABS[k][0]}${badge(counts[k])}</button>`).join('')}</div>` : '';
  return `<div class="l2"><div class="tabs-l2" role="tablist" aria-label="관리 메뉴">${l2}</div>
    <div class="l2-body">${sub}${scope}<div id="adm-body">${cur().html()}</div></div></div>`;
}

export async function act(a, el) {
  if (a === 'adm-grp') { const g = groups().find(x => x[0] === el.dataset.id); tab = g[2].includes(lastOf[g[0]]) ? lastOf[g[0]] : g[2][0]; staff.reset(); org.reset(); ranks.reset(); return; }
  if (a === 'adm-tab') { tab = el.dataset.id; lastOf[groupOf(tab)?.[0]] = tab; staff.reset(); org.reset(); pkind.reset(); ranks.reset(); contract.reset(); pay.reset(); return; }
  return cur().act(a, el);
}
export const input = el => cur().input?.(el);
export const change = el => cur().change?.(el);
export const badgeCount = () => counts.req + counts.chk;
/** 경로 표시용: [관리 탭 이름, (하위 탭 이름)] */
export const crumb = () => { const t = curTab(), g = groupOf(t); return [...(g[2].length > 1 ? [g[1]] : []), TABS[t][0], ...(cur().crumb?.() || [])]; };
export { esc };
