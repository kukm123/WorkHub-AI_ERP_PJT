/**
 * 조직도(본부·팀·파트, orgchart.js)와 근로제도 정의. 변경은 소유자만(서버가 차단, 화면은 비활성).
 * 구성 가능한 형태: 본부 › 팀 › 파트 / 본부 › 팀 / 본부 › 파트 / 본부 단독.
 *   - 본부: 최상위, 팀: 본부 아래, 파트: 본부 또는 팀 아래
 * 입력을 바꾸면(change) 해당 항목을 바로 서버에 저장한다.
 * 구현 시점: Phase 2
 */
import { patch } from '../../core/api.js';
import { S, isOwner } from '../../core/state.js';
import { toast } from '../../core/toast.js';
import { chip, esc, val } from '../../core/util.js';
import { SET } from './common.js';
import * as chart from './orgchart.js';

const TYPE = { fixed: '일반', flex: '시차', field: '외근', free: '자율' };
export async function load() { /* 설정은 admin/index 가 갱신 */ }
export const reset = () => chart.reset();

/** 시각 선택: [오전/오후] [0~11시] [00·15·30·45분] → 'HH:MM'(24시간). 15분 단위만 고른다. */
const tp = (r, f, ro) => {
  const [H, M] = String(r[f]).split(':').map(Number), pm = H >= 12, h12 = H % 12, mi = Math.round((M || 0) / 15) * 15 % 60;
  const sel = (part, opts, cur, w) => `<select class="sel" style="width:${w}" ${ro} aria-label="${esc(r.name)} ${f} ${part}" data-tp="${r.id}.${f}" data-part="${part}">${opts.map(([v, t]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  return `<span class="row" style="gap:.2rem;flex-wrap:nowrap" data-rg="${r.id}.${f}">${sel('ap', [[0, '오전'], [1, '오후']], +pm, '4.2rem')}${sel('h', Array.from({ length: 12 }, (_, i) => [i, i + '시']), h12, '4rem')}${sel('m', [0, 15, 30, 45].map(m => [m, String(m).padStart(2, '0') + '분']), mi, '4.2rem')}</span>`;
};
const tm = x => { const [h, m] = String(x).split(':').map(Number); return h * 60 + (m || 0); };
/** 외근·자율 휴게: 30·60·90·120분 중 택1(시작 시각 없음). */
const brkPick = (r, ro) => `<select class="sel" ${ro} aria-label="${esc(r.name)} 휴게시간" data-rg="${r.id}.brk">${[30, 60, 90, 120].map(m => `<option value="${m}" ${+r.brk === m ? 'selected' : ''}>${m}분</option>`).join('')}${[30, 60, 90, 120].includes(+r.brk) ? '' : '<option value="" selected disabled>선택</option>'}</select>`;
/** 외근직: 설정시간 합계((끝-시작-휴게)×5, 52시간 이상이면 저장 불가)와, 실제 인정은 기준 직군(일반 근무)의 1일 시간. */
const fieldSpan = r => (tm(r.end) - tm(r.start) - (+r.brk || 0)) * 5 / 60;
const fieldH = (s, r) => { const h = fieldSpan(r); return `${fieldBase(s)}<div class="small ${h >= 52 ? 'bad-t' : 'muted'}">설정시간 합계 ${+h.toFixed(1)}h${h >= 52 ? ' · 52시간 이상' : ''}</div>`; };
const fieldBase = s => { const b = s.regimes.find(x => x.type === 'fixed') || s.regimes[0], h = (tm(b.end) - tm(b.start) - (+b.brk || 0)) * 5 / 60; return `<b>${+h.toFixed(1)}h</b><div class="small muted">기준 직군(${esc(b.name)})과 같음</div>`; };
const totalH = r => { const h = (tm(r.end) - tm(r.start) - (+r.brk || 0)) * 5 / 60; return `<b class="${h > 52 ? 'bad' : ''}">${+h.toFixed(1)}h</b>${h > 52 ? ' <span class="small">52h 초과</span>' : ''}`; };

export function html() {
  const s = SET.data, ro = isOwner(S.user) ? '' : 'disabled';
  const opt = (cur, list, blank) => `<option value="" ${!cur ? 'selected' : ''}>${blank}</option>` + list.map(([a, b]) => `<option value="${a}" ${cur === a ? 'selected' : ''}>${esc(b)}</option>`).join('');
  const rg = s.regimes.map(r => {
    const t = r.type, k = (f, ty, w = '5.5rem') => `<input class="fld" style="width:${w}" type="${ty}" ${ro} aria-label="${esc(r.name)} ${f}" data-rg="${r.id}.${f}" value="${esc(r[f])}">`;
    const timeUsed = t !== 'free', brkUsed = t === 'fixed' || t === 'flex', brkSel = t === 'field' || t === 'free', brkAtUsed = t === 'fixed' || t === 'flex', dash = '<span class="muted">-</span>';
    return `<tr><td>${k('name', 'text', '8rem')}</td><td><select class="sel" ${ro} aria-label="${esc(r.name)} 유형" data-rg="${r.id}.type">${Object.entries(TYPE).map(([a, b]) => `<option value="${a}" ${t === a ? 'selected' : ''}>${b}</option>`).join('')}</select></td>
      <td>${timeUsed ? tp(r, 'start', ro) : dash}</td><td>${timeUsed ? tp(r, 'end', ro) : dash}</td><td>${brkUsed ? k('brk', 'number', '4.5rem') : brkSel ? brkPick(r, ro) : dash}</td><td>${brkAtUsed ? tp(r, 'brkAt', ro) : brkSel ? '<span class="small muted">자율</span>' : dash}</td><td class="tabular" data-total="${r.id}">${t === 'free' ? `<span class="row" style="gap:.3rem;flex-wrap:nowrap">${k('target', 'number', '4.5rem')}<span class="small muted">h 직접 입력</span></span>` : t === 'field' ? fieldH(s, r) : totalH(r)}</td></tr>`; }).join('');
  return `${ro ? '<div class="small muted mb">조직·근로제도 변경은 소유자만 할 수 있습니다(조회 전용).</div>' : ''}
   ${chart.html(!ro)}
   <section class="pane scroll"><div class="bold mb">근로제도 정의</div><div class="small muted mb">일반·시차 근무의 휴게시간은 설정에 따라 자동 차감됩니다. 초과는 주 초과 기준(초과·보상 규칙)을 넘는 시간만 반영되며, 외근일 초과는 신청·승인된 시간만 인정합니다.</div>
    <table class="dtbl"><thead><tr><th>이름</th><th>유형</th><th>출근<div class="small muted">외근직: 인정 시작</div></th><th>퇴근<div class="small muted">외근직: 인정 끝</div></th><th>휴게(분)</th><th>휴게 시작<div class="small muted">일반·시차만</div></th><th>주간 근무시간<div class="small muted">(퇴근-출근-휴게)×5, 자동 계산</div></th></tr></thead><tbody>${rg}</tbody></table>
    <div class="bold small mt mb">기본 사항 <span class="small muted">(모든 근로제도 공통)</span></div>
    <ul class="rg-list">
     <li><b>주 52시간</b>: 주간 근무시간이 52시간 이상이면 저장되지 않습니다. 출근·퇴근·휴게를 바꿔 52시간 이상이 되면 경고만 띄우고 입력한 시각은 그대로 둡니다. 자율은 주간 근무시간을 직접 입력하며 1~51시간만 가능합니다.</li>
     <li><b>주간 근무시간</b>: 내근·시차·외근은 (퇴근 − 출근 − 휴게) × 평일 5일로 자동 계산합니다(외근은 인정 시간대 기준). 소정근로시간은 이 값에 휴일·휴가를 뺀 평일 비율을 곱해 계산합니다.</li>
     <li><b>지각·조퇴</b>: 내근직·시차직만 판정합니다. 출근 시각 뒤 도착은 지각, 퇴근 시각 전 퇴근은 조퇴입니다. 오전반차는 휴게가 끝나는 시각, 오후반차는 휴게 시작 시각을 기준으로 봅니다.</li>
     <li><b>보상휴가·연장수당</b>: 주 초과 기준(기본 40시간)을 넘는 시간과 휴일 근무(휴일근로 요일·공휴일 전부)가 초과입니다. 2배 시간대(기본 22:00~06:00)는 2배, 그 밖은 1.5배입니다. 하루 단위로 배수를 곱한 뒤 15분 미만은 버립니다(8시간 14분 → 8시간, 8시간 15분 → 8시간 15분). 조직마다 보상휴가 적립 또는 연장수당 지급을 정합니다.</li>
    </ul>
    <div class="bold small mt mb">직군별 특성</div>
    <div class="rg-grid">
     <div class="rg-card"><div class="bold mb">내근직 · 시차직</div><ul class="rg-list">
      <li>출근·퇴근 시각과 휴게 시간·휴게 시작 시각을 설정합니다. 시차직은 출근 시각 범위가 다를 뿐 같은 방식입니다.</li>
      <li>기록이 있는 평일에만 지각·조퇴를 판정합니다. 종일 휴가일과 주말·공휴일은 판정하지 않습니다.</li>
      <li>반차일은 반차 기준으로 지각·조퇴를 판정합니다(오전반차는 점심 뒤부터, 오후반차는 점심 전까지).</li>
      <li>휴일에 근무하면 근무 시간 전부가 초과입니다.</li></ul></div>
     <div class="rg-card"><div class="bold mb">외근직</div><ul class="rg-list">
      <li>출근·퇴근 칸은 <b>GPS 인정 시간대</b>입니다. 출근·퇴근 기록은 받지 않고 외근으로만 기록합니다.</li>
      <li>인정 시간대 안(또는 시작 전)에 GPS가 1건이라도 있으면 기준 직군(일반 근무)의 1일 근무시간을 인정합니다. 주간 근무시간도 기준 직군 값을 따릅니다.</li>
      <li>시작 전 GPS: 06:00부터 인정 시작까지 시간을 15분 단위로 적립합니다(06:00 이전은 신청 필요).</li>
      <li>끝 이후 GPS: 시간대 안에도 GPS가 1건 더 있어야 하며, 인정 끝부터 20:00까지를 15분 단위로 적립합니다.</li>
      <li>20:00 이후·06:00 이전과 휴일은 <b>승인된 연장근무 신청분만</b> 인정합니다. 지정하지 않은 토요일은 신청 대상이 아닙니다.</li>
      <li>반차·보상휴가는 쓴 시간만큼 뺀 나머지를 인정하고, 연차(종일)일의 GPS는 인정하지 않습니다.</li>
      <li>적립분은 주 40시간 기준과 상관없이 보상휴가·수당으로 셉니다. 승인 연장과 겹친 시간은 한 번만 셉니다.</li></ul></div>
     <div class="rg-card"><div class="bold mb">자율직</div><ul class="rg-list">
      <li>출근·퇴근 시각은 없습니다. 휴게는 30·60·90·120분 중 고르며 시작 시각은 없습니다.</li>
      <li>주간 근무시간을 직접 입력합니다(1~51시간).</li>
      <li>기록한 출근·퇴근 쌍마다 (퇴근 − 출근)을 더하고, 출근한 날마다 휴게 시간을 한 번 뺍니다.</li>
      <li>주간 합계를 주간 근무시간과 비교해 충족 또는 부족을 표시합니다. 부족분을 자동으로 차감하지는 않습니다.</li>
      <li>지각·조퇴는 판정하지 않습니다. 휴일과 주 초과 규칙은 내근직과 같습니다.</li></ul></div>
    </div></section>`;
}

export async function act(a, el) {
  if (a.startsWith('oc-')) return chart.act(a, el);
  return false;
}

export function input(el) { chart.input(el); }

/** 외근직 설정 검사: 바꾼 값으로 (끝 − 시작 − 휴게) × 5 를 계산. 52시간 이상이면 경고만 띄우고 저장하지 않는다(입력값은 그대로 둔다). */
function fieldProblem(rg, patchObj) {
  if (!rg || rg.type !== 'field') return '';
  const cand = { ...rg, ...patchObj };
  if (tm(cand.end) <= tm(cand.start)) return '외근 인정 끝은 시작보다 늦어야 합니다.';
  const h = fieldSpan(cand);
  return h >= 52 ? `외근 설정시간이 주 ${+h.toFixed(1)}h(52시간 이상)라 저장되지 않습니다. 시간대나 휴게를 줄여 주세요.` : '';
}

export async function change(el) {
  const d = el.dataset;
  if (d.oc) { const r = chart.change(el); return r === 'handled' ? undefined : r; }
  if (d.tp) {
    const [id, f] = d.tp.split('.'), g = p => +el.parentElement.querySelector(`[data-part="${p}"]`).value;
    const v = `${String(g('ap') * 12 + g('h')).padStart(2, '0')}:${String(g('m')).padStart(2, '0')}`;
    const warn = fieldProblem(SET.data.regimes.find(x => x.id === id), { [f]: v });
    if (warn) { toast(warn); el.setAttribute('aria-invalid', 'true'); return; }     // 저장만 막고, 바꾼 시각은 그대로 둔다
    await patch('/admin/regimes/' + id, { [f]: v });
  } else if (d.rg) {
    const [rid, fld] = d.rg.split('.'), rg = SET.data.regimes.find(x => x.id === rid);
    const warn = fieldProblem(rg, { [fld]: fld === 'brk' ? +el.value : el.value });
    if (warn) { toast(warn); el.setAttribute('aria-invalid', 'true'); return; }
    await patch('/admin/regimes/' + rid, { [fld]: el.value });
  } else return;
  toast('저장했습니다.');
  return 'reload';
}
export { val };
