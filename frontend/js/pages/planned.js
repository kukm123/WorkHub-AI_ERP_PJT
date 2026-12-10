/**
 * '예정' 화면 공통 틀: 아직 서버 API 가 없는 탭에서 어떤 기능이 들어올지 보여 준다.
 * 구현 시점: Phase 0
 */
import { chip, esc } from '../core/util.js';

export function plannedHtml({ title, summary, items, flow, phase }) {
  return `<div class="wrap"><div class="mb2"><div class="small muted">${esc(title)}</div><h1>${esc(title)} ${chip('예정', 'warn')}</h1><p class="muted">${esc(summary)}</p></div>
    <section class="pane"><div class="bold mb">들어올 기능</div><ul style="margin:0;padding-left:1.1rem" class="col">${items.map(i => `<li>${esc(i)}</li>`).join('')}</ul></section>
    ${flow ? `<section class="pane"><div class="bold mb">처리 흐름</div><div class="row">${flow.map((f, i) => `${i ? '<span class="muted">→</span>' : ''}${chip(f)}`).join('')}</div></section>` : ''}
    <div class="pane sunken small">${esc(phase)} 이 화면은 해당 단계가 구현되면 같은 자리에 나타납니다. 지금은 안내만 표시합니다.</div></div>`;
}
