/**
 * 가입 신청 목록, 인사정보 입력·필수 항목 검사 후 승인, 사유 필수 반려.
 * 구현 시점: Phase 1
 */
import { get, post } from '../../core/api.js';
import { ST_NAME } from '../../core/state.js';
import { toast } from '../../core/toast.js';
import { chip, esc } from '../../core/util.js';
import { md } from '../../core/dates.js';
import { HR_LABEL, defaultHr, hrForm, hrMissing } from './common.js';

let list = [], sel = null, form = {}, reason = '', rname = '';
export const pendingCount = () => list.filter(u => u.status === 'pending').length;

export async function load() {
  list = (await get('/admin/users')).filter(u => u.status === 'pending' || u.status === 'rejected');
  if (sel && !list.find(u => u.id === sel && u.status === 'pending')) sel = null;
}

export function html() {
  const u = list.find(x => x.id === sel);
  const rows = list.map(x => `<tr><td><b>${esc(x.name)}</b><div class="small muted">${esc(x.email)}</div></td><td>${md((x.requested_at || '').slice(0, 10))}</td>
    <td>${chip(ST_NAME[x.status], x.status === 'pending' ? 'warn' : 'bad')}${x.reason ? `<div class="small muted">${esc(x.reason)}</div>` : ''}</td>
    <td>${x.status === 'pending' ? `<button class="btn ${sel === x.id ? 'btn-p' : ''}" data-act="req-open" data-id="${x.id}">확인·상세 입력</button>` : ''}</td></tr>`).join('')
    || '<tr><td colspan="4" class="muted">신청 내역이 없습니다.</td></tr>';
  let detail = '<div class="pane muted">왼쪽 목록에서 신청자를 선택하세요.</div>';
  if (u) {
    const miss = hrMissing(form);
    detail = `<div class="pane"><div class="bold">${esc(u.name)} <span class="muted small">${esc(u.email)}</span></div>
      <div class="small muted mb">1) 본인 확인(실명·이메일·사번 대조) → 2) 상세정보 입력 → 3) 승인</div>
      <div class="mb" style="max-width:22rem"><label class="lbl" for="req-name">이름(실명) — Google 계정 이름 대신 본명으로 표시</label><input id="req-name" class="fld" data-rname="1" value="${esc(rname)}" maxlength="40"></div>${hrForm(form)}
      <div class="small bad-t mt" id="req-miss">${miss.length ? '필수 항목을 채우세요: ' + miss.map(k => HR_LABEL[k]).join(', ') : ''}</div>
      <div class="row mt"><button id="req-ok" class="btn btn-p" data-act="req-approve" ${miss.length ? 'disabled' : ''}>승인</button>
       <input class="fld" style="max-width:16rem" placeholder="반려 사유(필수)" aria-label="반려 사유" data-reason="1" value="${esc(reason)}">
       <button class="btn btn-d" data-act="req-reject" data-confirm="이 가입 신청을 반려할까요?">반려</button></div></div>`;
  }
  return `<div class="grid"><section class="pane scroll"><div class="bold mb">가입 신청</div><table class="dtbl"><thead><tr><th>신청자</th><th>신청일</th><th>상태</th><th></th></tr></thead><tbody>${rows}</tbody></table></section><section>${detail}</section></div>`;
}

export async function act(a, el) {
  if (a === 'req-open') { sel = el.dataset.id; reason = ''; form = defaultHr(); rname = list.find(x => x.id === sel)?.name || ''; return false; }
  if (a === 'req-approve') { const u = await post(`/admin/users/${sel}/approve`, { hr: form, name: rname }); toast(u.name + ' 님을 승인했습니다.'); sel = null; }
  else if (a === 'req-reject') { const u = await post(`/admin/users/${sel}/reject`, { reason }); toast(u.name + ' 님의 가입을 반려했습니다.'); sel = null; }
  else return false;
}

export const change = el => input(el);
export function input(el) {
  if (el.dataset.hr) {
    form[el.dataset.hr] = el.value;
    const m = hrMissing(form), b = document.getElementById('req-ok'), x = document.getElementById('req-miss');
    if (b) b.disabled = m.length > 0;
    if (x) x.textContent = m.length ? '필수 항목을 채우세요: ' + m.map(k => HR_LABEL[k]).join(', ') : '';
  } else if (el.dataset.reason) reason = el.value;
  else if (el.dataset.rname) rname = el.value;
}
