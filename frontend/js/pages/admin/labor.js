/**
 * PJT 인건비 기준: 직급 등급별 '기준 월 투입금'(인건비 = 기준 월 투입금 × 투입율 × 투입 개월).
 * 기본값 임원급 1,000만원 · 차·부장 800만원 · 대리·과장 500만원 · 사원 350만원. 등급에 들어갈 직급(인사정보의 직급 글자)도 정한다.
 * 저장은 소유자만(감사 로그). 결의서 상신 시점의 금액이 결의서·PJT에 고정되므로, 바꿔도 이미 상신한 결의·진행 PJT 는 그대로다.
 * 구현 시점: Phase 5
 */
import { put } from '../../core/api.js';
import { S, isOwner } from '../../core/state.js';
import { toast } from '../../core/toast.js';
import { esc } from '../../core/util.js';
import { SET } from './common.js';

export async function load() { /* 설정은 admin/index 가 갱신 */ }

export function html() {
  const lab = SET.data.labor, ro = isOwner(S.user) ? '' : 'disabled';
  const ranks = new Set(lab.grades.flatMap(g => g.ranks));
  const unknown = [...new Set((SET.data.orgs || []).flatMap(o => o.members_info || []).map(m => m.rank).filter(r => r && !ranks.has(r)))];
  return `${ro ? '<div class="small muted mb">PJT 인건비 기준은 소유자만 바꿀 수 있습니다.</div>' : ''}
  <section class="pane"><div class="bold mb">기준 월 투입금 (직급 등급별)</div>
    <div class="small muted mb">PJT 인건비 = 기준 월 투입금 × 투입율 × 투입 개월(= M/M). 예: 차장 800만원 × 50% × 6개월 = 2,400만원. 결의서를 상신하는 순간의 금액이 그 결의서와 PJT에 고정됩니다.</div>
    <div style="overflow-x:auto"><table class="dtbl"><thead><tr><th>등급</th><th>기준 월 투입금(만원)</th><th>해당 직급 <span class="muted">(쉼표로 구분 · 인사정보의 직급과 같은 글자)</span></th></tr></thead><tbody>
    ${lab.grades.map(g => `<tr><th>${esc(g.name)}</th><td><input class="fld" style="max-width:8rem" type="number" min="0" step="10" id="lb-m-${g.key}" value="${g.monthly / 10000}" aria-label="${esc(g.name)} 기준 월 투입금(만원)" ${ro}>
      <div class="small muted">${(g.monthly).toLocaleString('ko-KR')}원/월</div></td>
      <td><input class="fld" id="lb-r-${g.key}" value="${esc(g.ranks.join(', '))}" aria-label="${esc(g.name)} 직급 목록" ${ro}></td></tr>`).join('')}</tbody></table></div>
    <div class="small muted mt">어느 등급에도 없는 직급은 '미분류'로 표시하고 사원 금액을 씁니다.${unknown.length ? ` 지금 미분류 직급: <b>${unknown.map(esc).join(', ')}</b>` : ''}</div>
    <button class="btn btn-p mt" data-act="labor-save" ${ro}>저장</button></section>`;
}

export async function act(a) {
  if (a !== 'labor-save') return false;
  const lab = SET.data.labor;
  const grades = lab.grades.map(g => ({
    key: g.key,
    monthly: Math.round(+document.getElementById('lb-m-' + g.key).value * 10000),
    ranks: document.getElementById('lb-r-' + g.key).value.split(/[,\s]+/).map(s => s.trim()).filter(Boolean),
  }));
  await put('/admin/labor', { grades });
  toast('PJT 인건비 기준을 저장했습니다. 새로 상신하는 결의서부터 적용됩니다.');
}
