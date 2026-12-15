/**
 * 주간 근태 현황(소정·실근무·초과·적립/수당), 개별·전원 마감, 월별 수당 합계, 휴가 잔여.
 * 마감 가능 여부(주 종료 후)는 서버가 판정해 내려준다.
 * 구현 시점: Phase 3
 */
import { get, post } from '../../core/api.js';
import { addDays, hh, md, mondayOf } from '../../core/dates.js';
import { toast } from '../../core/toast.js';
import { chip, esc, won } from '../../core/util.js';

let mon = null, month = null, O = null, P = null, B = null;

export async function load() {
  if (!mon) {
    const c = await get('/dev/clock'); const today = c.now.slice(0, 10);
    mon = addDays(mondayOf(today), -7); month = today.slice(0, 7);
  }
  [O, P, B] = await Promise.all([get('/admin/weeks?mon=' + mon), get('/admin/payroll?month=' + month), get('/admin/leave-balances')]);
}

// v4.97 그 주에 승인 대기 중인 휴가·초과근무가 있으면 마감 전에 처리해야 한다(마감 뒤에는 반려만 가능)
const pend = r => (r.pending?.leaves || 0) + (r.pending?.ot || 0);
const pendTxt = r => [r.pending?.leaves ? `휴가 ${r.pending.leaves}건` : '', r.pending?.ot ? `초과근무 ${r.pending.ot}건` : ''].filter(Boolean).join(' · ');

export function html() {
  const rows = O.rows.map(r => `<tr><td><b>${esc(r.name)}</b></td><td>${esc(r.regime)}</td><td class="tabular">${hh(r.sched)}</td><td class="tabular">${hh(r.worked)}${r.regime_type === 'free' ? `<div class="small ${r.worked >= r.sched ? 'muted' : 'bad-t'}">${r.worked >= r.sched ? '충족' : '부족 ' + hh(r.sched - r.worked)}</div>` : ''}</td>
    <td class="tabular">${r.ot_min ? hh(r.ot_min) : '-'}${r.m20 ? ` <span class="small muted">(2배 ${hh(r.m20)})</span>` : ''}</td><td class="tabular small">${r.regime_type === 'fixed' || r.regime_type === 'flex' ? (r.late_days ? r.late_days + '회 ' + r.late_min + '분' : '-') : '<span class="muted">해당 없음</span>'}</td><td class="tabular small">${r.regime_type === 'fixed' || r.regime_type === 'flex' ? (r.early_days ? r.early_days + '회 ' + r.early_min + '분' : '-') : '<span class="muted">해당 없음</span>'}</td><td>${r.mode === 'comp' ? '보상휴가' : '수당'}</td>
    <td class="tabular">${r.ot_min ? (r.mode === 'comp' ? r.wh.toFixed(1) + '시간' : won(r.amount) + (r.wage.min ? ' ' + chip('최저시급', 'warn') : '')) : '-'}</td>
    <td>${r.closed ? chip('마감됨', 'ok') + (pend(r) ? `<div class="small bad-t">대기 ${pend(r)}건 · 반려만 가능</div>` : '')
      : pend(r) ? `<button class="btn" disabled title="승인 대기 건을 먼저 처리하세요">마감</button><div class="small bad-t">승인 대기 ${pendTxt(r)} · 먼저 처리</div>`
      : `<button class="btn" data-act="wk-close" data-uid="${r.uid}" data-confirm="${esc(r.name)}님의 ${md(mon)} 주를 마감합니다. 마감하면 되돌릴 수 없습니다." ${O.closable ? '' : 'disabled'}>마감</button>`}</td></tr>`).join('');
  const pay = P.rows.map(x => `<tr><td>${esc(x.name)}</td><td class="tabular">${won(x.amount)}${x.min ? ' ' + chip('최저시급 적용 포함', 'warn') : ''}</td></tr>`).join('') || '<tr><td colspan="2" class="muted">해당 월 마감된 수당이 없습니다.</td></tr>';
  const bal = B.rows.map(x => `<tr><td>${esc(x.name)}</td><td class="tabular">${x.comp.toFixed(1)}시간</td><td class="tabular">${x.annual.toFixed(2)}일</td></tr>`).join('');
  return `<div class="row mb2"><button class="btn" data-act="adm-wk" data-d="-1">이전 주</button><b>${md(mon)} ~ ${md(addDays(mon, 6))}</b><button class="btn" data-act="adm-wk" data-d="1">다음 주</button>
    <button class="btn btn-p" data-act="wk-closeall" data-confirm="${md(mon)} 주를 전원 마감합니다. 보상휴가 적립/수당이 확정되며 되돌릴 수 없습니다. 계속할까요?" ${O.closable ? '' : 'disabled'}>전원 마감</button>
    <span class="small muted">${O.closable ? '주가 끝나 마감할 수 있습니다.' : '진행 중인 주는 마감할 수 없습니다.'} 마감하면 보상휴가 적립 또는 수당이 확정됩니다(같은 주를 다시 마감해도 변하지 않습니다).</span></div>
   <section class="pane scroll"><table class="dtbl"><thead><tr><th>직원</th><th>근로제도</th><th>소정</th><th>실근무</th><th>초과</th><th>지각</th><th>조퇴</th><th>처리</th><th>적립/수당</th><th></th></tr></thead><tbody>${rows}</tbody></table></section>
   <div class="grid"><section class="pane"><div class="row mb"><div class="bold grow">월별 연장수당 합계</div><input type="month" class="fld" style="max-width:9rem" aria-label="조회 월" data-month="1" value="${month}"></div>
    <table class="dtbl"><thead><tr><th>직원</th><th>지급 총액</th></tr></thead><tbody>${pay}</tbody></table></section>
   <section class="pane"><div class="bold mb">휴가 잔여 현황</div><table class="dtbl"><thead><tr><th>직원</th><th>보상휴가</th><th>연차</th></tr></thead><tbody>${bal}</tbody></table></section></div>`;
}

export async function act(a, el) {
  if (a === 'adm-wk') mon = addDays(mon, 7 * +el.dataset.d);
  else if (a === 'wk-close') { const r = await post(`/admin/weeks/${el.dataset.uid}/close?mon=${mon}`); toast(r.created ? '마감했습니다.' : '이미 마감된 주입니다.'); }
  else if (a === 'wk-closeall') { const r = await post(`/admin/weeks/close-all?mon=${mon}`); toast(r.closed + '명 마감했습니다.' + (r.skipped?.length ? ` 승인 대기 건이 있는 ${r.skipped.length}명(${r.skipped.join(', ')})은 제외했습니다.` : '')); }
  else return false;
}
export function change(el) { if (el.dataset.month && el.value) { month = el.value; return 'reload'; } }
