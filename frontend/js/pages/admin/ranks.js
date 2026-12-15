/**
 * 회사 기준 직급: 직원 인사정보의 직급 선택 목록. 소유자만 추가·삭제·순서 변경.
 * PJT 인건비 등급(어느 직급이 어느 금액인지)은 'PJT 인건비 기준'에서 따로 정한다.
 */
import { put } from '../../core/api.js';
import { S, isOwner } from '../../core/state.js';
import { toast } from '../../core/toast.js';
import { esc } from '../../core/util.js';
import { SET } from './common.js';

const MAX = 20;
let rows = null;
export function reset() { rows = null; }
export async function load() { /* 설정은 admin/index 가 갱신 */ }
const cur = () => (rows ||= [...(SET.data.ranks || [])]);

export function html() {
  const r = cur(), ro = isOwner(S.user) ? '' : 'disabled';
  return `${ro ? '<div class="small muted mb">직급 변경은 소유자만 할 수 있습니다.</div>' : ''}
  <section class="pane"><div class="bold mb">회사 직급</div>
    <div class="small muted mb">직원 등록·수정에서 고르는 직급입니다. 여기 없는 이름은 인사정보에 넣을 수 없습니다. 이미 저장된 직원의 직급은 목록에서 빼도 그대로 남고, 다음에 바꿀 때는 목록에서 고릅니다. PJT 인건비에 쓰는 등급은 <b>PJT 인건비 기준</b>에서 직급을 등급에 넣습니다.</div>
    <ol class="pk-list">${r.map((k, i) => `<li class="row" style="gap:.3rem;flex-wrap:nowrap;margin-bottom:.3rem">
      <input class="fld" style="max-width:12rem" id="rk-${i}" data-rk="${i}" maxlength="${MAX}" value="${esc(k)}" aria-label="직급 ${i + 1}" ${ro}>
      <button class="btn btn-s" data-act="rk-up" data-i="${i}" ${!ro && i ? '' : 'disabled'} aria-label="${esc(k)} 위로">▲</button>
      <button class="btn btn-s" data-act="rk-down" data-i="${i}" ${!ro && i < r.length - 1 ? '' : 'disabled'} aria-label="${esc(k)} 아래로">▼</button>
      <button class="btn btn-s" data-act="rk-del" data-i="${i}" ${!ro && r.length > 1 ? '' : 'disabled'} aria-label="${esc(k)} 삭제">삭제</button></li>`).join('')}</ol>
    <div class="row" style="gap:.4rem"><button class="btn" data-act="rk-add" ${ro}>+ 직급 추가</button><button class="btn btn-p" data-act="rk-save" ${ro}>저장</button></div></section>`;
}

export function input(el) { if (el.dataset.rk !== undefined) cur()[+el.dataset.rk] = el.value; }

export async function act(a, el) {
  if (!isOwner(S.user)) return false;
  const r = cur(), i = +el?.dataset?.i;
  if (a === 'rk-add') { r.push(''); setTimeout(() => document.getElementById('rk-' + (r.length - 1))?.focus(), 0); return false; }
  if (a === 'rk-del') { r.splice(i, 1); return false; }
  if (a === 'rk-up' && i > 0) { [r[i - 1], r[i]] = [r[i], r[i - 1]]; return false; }
  if (a === 'rk-down' && i < r.length - 1) { [r[i + 1], r[i]] = [r[i], r[i + 1]]; return false; }
  if (a === 'rk-save') {
    const ranks = r.map(k => k.trim()).filter(Boolean);
    const dup = ranks.find((k, j) => ranks.indexOf(k) !== j);
    if (!ranks.length) { toast('직급을 한 개 이상 두세요.'); return false; }
    if (dup) { toast(`같은 직급이 두 번 있습니다: ${dup}`); return false; }
    const res = await put('/admin/ranks', { ranks });
    SET.data.ranks = res.ranks; rows = null;
    toast('회사 직급을 저장했습니다.');
    return;
  }
  return false;
}
