/**
 * PJT 구분(v4.56): 프로젝트 등록에서 프로젝트명 앞에 고르는 [구분] 목록(예: 제안·CRM·구축·유지보수·생산).
 * 회사마다 다르므로 관리자가 추가·삭제·순서 변경. 이미 만든 PJT 의 구분은 목록에서 빼도 그대로 남는다.
 * 구현 시점: v4.56
 */
import { put } from '../../core/api.js';
import { toast } from '../../core/toast.js';
import { esc } from '../../core/util.js';
import { SET } from './common.js';

const MAX = 12;
let rows = null;                     // 편집 중인 목록(저장 전). null 이면 설정값으로 다시 채움
export function reset() { rows = null; }
export async function load() { /* 설정은 admin/index 가 갱신. 편집 중인 목록은 저장·탭 이동 때까지 유지 */ }
const cur = () => (rows ||= [...(SET.data.pjt_kinds || [])]);

export function html() {
  const r = cur();
  return `<section class="pane"><div class="bold mb">PJT 구분</div>
    <div class="small muted mb">프로젝트 등록에서 프로젝트명 앞에 고르는 구분입니다. 프로젝트 목록·결의서에는 <b>[구분] 프로젝트명</b>으로 표시됩니다. 목록에서 빼도 이미 만든 프로젝트의 구분은 그대로 남습니다.</div>
    <ol class="pk-list">${r.map((k, i) => `<li class="row" style="gap:.3rem;flex-wrap:nowrap;margin-bottom:.3rem">
      <input class="fld" style="max-width:12rem" id="pk-${i}" data-pk="${i}" maxlength="${MAX}" value="${esc(k)}" aria-label="구분 ${i + 1}">
      <button class="btn btn-s" data-act="pk-up" data-i="${i}" ${i ? '' : 'disabled'} aria-label="${esc(k)} 위로">▲</button>
      <button class="btn btn-s" data-act="pk-down" data-i="${i}" ${i < r.length - 1 ? '' : 'disabled'} aria-label="${esc(k)} 아래로">▼</button>
      <button class="btn btn-s" data-act="pk-del" data-i="${i}" ${r.length > 1 ? '' : 'disabled'} aria-label="${esc(k)} 삭제">삭제</button></li>`).join('')}</ol>
    <div class="row" style="gap:.4rem"><button class="btn" data-act="pk-add">+ 구분 추가</button><button class="btn btn-p" data-act="pk-save">저장</button></div></section>`;
}

export function input(el) { if (el.dataset.pk !== undefined) cur()[+el.dataset.pk] = el.value; }

export async function act(a, el) {
  const r = cur(), i = +el?.dataset?.i;
  if (a === 'pk-add') { r.push(''); setTimeout(() => document.getElementById('pk-' + (r.length - 1))?.focus(), 0); return false; }
  if (a === 'pk-del') { r.splice(i, 1); return false; }
  if (a === 'pk-up' && i > 0) { [r[i - 1], r[i]] = [r[i], r[i - 1]]; return false; }
  if (a === 'pk-down' && i < r.length - 1) { [r[i + 1], r[i]] = [r[i], r[i + 1]]; return false; }
  if (a === 'pk-save') {
    const kinds = r.map(k => k.trim()).filter(Boolean);
    const dup = kinds.find((k, j) => kinds.indexOf(k) !== j);
    if (!kinds.length) { toast('구분을 한 개 이상 두세요.'); return false; }
    if (dup) { toast(`같은 구분이 두 번 있습니다: ${dup}`); return false; }
    const res = await put('/admin/pjt-kinds', { kinds });
    SET.data.pjt_kinds = res.kinds; rows = null;
    toast('PJT 구분을 저장했습니다.');
    return;
  }
  return false;
}
