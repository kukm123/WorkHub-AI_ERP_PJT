/**
 * 관리자 지정·해제(소유자 전용, 마지막 소유자 보호 표시).
 * 관리자는 두 종류: 전사 관리자(회사 전체) / 조직 관리자(지정한 본부·팀·파트와 그 하위 조직 직원만).
 * 구현 시점: Phase 1
 */
import { get, post } from '../../core/api.js';
import { ROLE_NAME } from '../../core/state.js';
import { toast } from '../../core/toast.js';
import { chip, esc } from '../../core/util.js';
import { SET } from './common.js';

let users = [];
const draft = {};      // 직원 id → { level: 'admin' | 'org', orgs: [조직 id] } (지정 전 선택 상태)
export async function load() { users = (await get('/admin/users')).filter(u => u.status === 'active'); }

const orgs = () => SET.data?.orgs || [];
const pathOf = id => orgs().find(o => o.id === id)?.path || id;
const dr = u => (draft[u.id] ||= { level: u.role === 'org_admin' ? 'org' : 'admin', orgs: [...(u.scope || [])] });

function picker(u, d) {
  const boxes = orgs().map(o => `<label class="small" style="display:inline-flex;gap:.25rem;align-items:center;margin:.1rem .6rem .1rem 0"><input type="checkbox" data-gorg="${u.id}" value="${o.id}" ${d.orgs.includes(o.id) ? 'checked' : ''}>${esc(o.path)} <span class="muted">(${esc(o.kind)})</span></label>`).join('');
  return `<div class="mt"><div class="small muted">담당 조직(하위 조직 포함)</div><div>${boxes || '<span class="muted small">조직이 없습니다.</span>'}</div></div>`;
}

export function html() {
  const owners = users.filter(u => u.role === 'owner').length;
  const rows = users.map(x => {
    if (x.role === 'owner') return `<tr><td><b>${esc(x.name)}</b><div class="small muted">${esc(x.email)}</div></td><td>${chip(ROLE_NAME.owner, 'ok')}</td><td><span class="muted small">${owners < 2 ? '마지막 소유자 · 해제 불가' : '소유자'}</span></td></tr>`;
    const d = dr(x), isAdm = x.role === 'admin' || x.role === 'org_admin';
    const cur = isAdm ? `${chip(ROLE_NAME[x.role], 'ok')}${x.role === 'org_admin' ? `<div class="small muted mt">${(x.scope || []).map(s => esc(pathOf(s))).join(' · ') || '-'}</div>` : ''}` : chip(ROLE_NAME.member);
    const lv = `<select class="sel" data-glevel="${x.id}" aria-label="${esc(x.name)} 관리자 구분"><option value="admin" ${d.level === 'admin' ? 'selected' : ''}>전사 관리자</option><option value="org" ${d.level === 'org' ? 'selected' : ''}>조직 관리자</option></select>`;
    const save = `<button class="btn btn-p" data-act="grant" data-id="${x.id}" data-on="1">${isAdm ? '변경' : '지정'}</button>`;
    const off = isAdm ? `<button class="btn btn-d" data-act="grant" data-id="${x.id}" data-on="0" data-confirm="${esc(x.name)}님의 관리자 권한을 해제할까요? 해당 사용자는 다시 로그인해야 합니다.">관리자 해제</button>` : '';
    return `<tr><td><b>${esc(x.name)}</b><div class="small muted">${esc(x.email)}</div></td><td>${cur}</td>
      <td><div class="row">${lv}${save}${off}</div>${d.level === 'org' ? picker(x, d) : ''}</td></tr>`;
  }).join('');
  return `<section class="pane scroll"><div class="bold mb">관리자 지정 ${chip('소유자 전용')}</div>
   <div class="small muted mb">소유자만 관리자를 지정·해제합니다. 활성 직원만 지정할 수 있고, 관리자 종류가 바뀌면 해당 사용자의 기존 로그인이 즉시 무효화됩니다(재로그인 필요).</div>
   <ul class="small muted mb" style="margin-top:0;padding-left:1.1rem"><li><b>전사 관리자</b>: 회사 전체 직원의 가입 승인·인사정보·근태 확인·마감·연차·사업장·거래처 등 전사 관리를 합니다(조직·근로제도·초과 규칙·연차 규칙·관리자 지정은 소유자만).</li>
    <li><b>조직 관리자</b>: 지정한 본부·팀·파트(하위 포함) 소속 직원의 근태 확인(직출·직퇴·초과근무 승인), 근태 현황·주간 마감, 직원·연차 조회만 합니다.</li></ul>
   <table class="dtbl"><thead><tr><th>직원</th><th>현재 권한</th><th>관리자 지정</th></tr></thead><tbody>${rows}</tbody></table></section>`;
}

export function change(el) {
  const d = el.dataset;
  if (d.glevel) { draft[d.glevel] = { ...(draft[d.glevel] || { orgs: [] }), level: el.value }; return 'rerender'; }
  if (d.gorg) {
    const x = draft[d.gorg] ||= { level: 'org', orgs: [] };
    x.orgs = el.checked ? [...new Set([...x.orgs, el.value])] : x.orgs.filter(o => o !== el.value);
  }
}

export async function act(a, el) {
  if (a !== 'grant') return false;
  const id = el.dataset.id, on = el.dataset.on === '1', d = draft[id] || { level: 'admin', orgs: [] };
  const u = await post(`/admin/users/${id}/admin`, on ? { on, level: d.level, orgs: d.level === 'org' ? d.orgs : [] } : { on });
  delete draft[id];
  toast(u.name + ' 님을 ' + (u.role === 'admin' ? '전사 관리자로 지정' : u.role === 'org_admin' ? '조직 관리자로 지정' : '직원으로 변경') + '했습니다.');
}
