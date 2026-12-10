/**
 * 연차 관리: 직원별 연차·월차 부여/잔여 현황, 자동 부여 실행, 조정, 부여 규칙(규칙 수정은 소유자).
 * 규칙: 입사일 기준은 만 1년에 15일(3년차부터 2년마다 +1, 최대 25일), 회계연도 기준은 지정 회계연도 시작일에 만 1년 지난 직원에게 부여.
 *       입사 1년 미만은 매월 직전 한 달 출근율 80% 이상이면 월차 1개. 올해·1년 전·2년 전 부여분을 선입선출로 사용.
 * 구현 시점: Phase 3
 */
import { get, post, put } from '../../core/api.js';
import { S, isGlobalAdmin, isOwner } from '../../core/state.js';
import { toast } from '../../core/toast.js';
import { chip, esc, val } from '../../core/util.js';

let D = null;
const open = new Set();
export async function load() { D = await get('/admin/leave-status'); }

export function html() {
  const r = D.rules, own = isOwner(S.user), ro = own ? '' : 'disabled';
  /** 최근 3년(기준연도·1년 전·2년 전) 부여분 중 아직 쓸 수 있는 미사용 연차(일). 소멸된 부여분은 0. */
const unusedByYear = x => {
  const y0 = +D.on.slice(0, 4);
  return [y0, y0 - 1, y0 - 2].map(y => [y, (x.lots || []).filter(l => +l.date.slice(0, 4) === y).reduce((a, l) => a + (l.valid ? +l.left : 0), 0)]);
};
const rows = D.rows.map(x => {
    const lots = x.lots.map(l => `<tr><td class="nw">${l.date}</td><td>${esc(l.label)}</td><td>${l.days}일</td><td>${l.used}일</td><td>${l.left}일</td><td class="nw">${l.expire}</td><td>${l.valid ? chip('사용 가능', 'ok') : chip('소멸 ' + l.lost + '일', 'bad')}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">부여 내역이 없습니다.</td></tr>';
    return `<tr><td><b>${esc(x.name)}</b></td><td class="nw">${x.hire || '-'}</td><td>${x.years}년</td>
      <td class="tabular"><b>${x.balance.toFixed(1)}일</b>${x.debt ? ' ' + chip('선사용 ' + x.debt + '일', 'warn') : ''}</td>
      <td class="small">${x.next ? `${x.next.date} · ${esc(x.next.label)}${x.next.kind === 'annual' ? ' ' + x.next.days + '일' : ' (출근율 평가)'}` : '-'}</td>
      <td class="small tabular nw">${unusedByYear(x).map(([y, v]) => `${y}년 ${v.toFixed(1)}`).join(' · ')}</td>
      <td><button class="btn" data-act="lv-toggle" data-id="${x.uid}">${open.has(x.uid) ? '접기' : '내역'}</button></td></tr>
      ${open.has(x.uid) ? `<tr><td colspan="7"><div class="small mb"><b>최근 3년 사용 내역</b> <span class="muted">(${D.on} 기준)</span>: ${x.uses.map(u => `${u.date} ${u.days}일`).join(' · ') || '사용 내역이 없습니다.'}</div><div class="scroll"><table class="dtbl"><thead><tr><th>부여일</th><th>구분</th><th>부여</th><th>사용</th><th>잔여</th><th>소멸일</th><th></th></tr></thead><tbody>${lots}</tbody></table></div></td></tr>` : ''}`;
  }).join('');
  const f = (id, lb, v, t = 'number', extra = '') => `<div><label class="lbl" for="lr-${id}">${lb}</label><input id="lr-${id}" class="fld" type="${t}" ${extra} value="${esc(v)}" ${ro}></div>`;
  return `<section class="pane scroll"><div class="row mb"><div class="bold grow">직원별 연차 현황 <span class="muted small">(${D.on} 기준)</span></div>
      <button class="btn btn-p" data-act="lv-run" ${isGlobalAdmin(S.user) ? '' : 'disabled'}>연차 자동 부여 실행</button></div>
    <div class="small muted mb">부여는 조회·휴가 등록 때 자동으로 만들어지며(같은 부여는 한 번만), 이 버튼은 일괄 실행입니다.</div>
    <table class="dtbl"><thead><tr><th>직원</th><th>입사일</th><th>근속</th><th>연차 잔여</th><th>다음 부여 예정</th><th>최근 3년 미사용분</th><th></th></tr></thead><tbody>${rows}</tbody></table></section>
   <div class="grid"><section class="pane"><div class="bold mb">부여 규칙 ${own ? '' : '<span class="muted small">(변경은 소유자만)</span>'}</div>
    <div class="grid2 mb"><div><label class="lbl" for="lr-basis">연차 부여 기준</label><select id="lr-basis" class="sel" style="width:100%" ${ro}><option value="hire" ${r.basis === 'hire' ? 'selected' : ''}>입사일 기준 (만 1년 후)</option><option value="fiscal" ${r.basis === 'fiscal' ? 'selected' : ''}>회계연도 기준</option></select></div>
     ${f('fs', '회계연도 시작(월-일)', r.fiscalStart, 'text', 'placeholder="01-01" maxlength="5"')}${f('af', '자동 부여 시작일', r.accrualFrom, 'date')}
     ${f('thr', '월차 출근율 기준(%)', r.monthlyThreshold)}${f('adv', '선사용 한도(일)', r.advanceMax)}</div>
    <button class="btn btn-p" data-act="lv-rules" ${ro}>규칙 저장</button>
    <ul class="small muted" style="margin:.6rem 0 0;padding-left:1.1rem"><li><b>법정 고정(설정 불가)</b>: 입사 만 1년 15일, 만 3년부터 2년마다 +1일(최대 25일)이 자동 부여되고, 부여분은 3년간 보관(임금채권 소멸시효)·선입선출로 사용합니다.</li>
     <li><b>입사일 기준</b>: 입사 만 1년이 되는 날부터 매 기념일에 부여합니다.</li>
     <li><b>회계연도 기준</b>: 지정한 회계연도 시작일에 입사 만 1년이 지난 직원에게 같은 일수를 부여합니다.</li>
     <li><b>월차</b>(입사 1년 미만): 입사일 이후 매월, 직전 한 달 출근율(휴가 포함)이 ${r.monthlyThreshold}% 이상이면 1일(최대 11회).</li>
     <li>모자라게 먼저 쓴 연차는 ${r.advanceMax}일까지 허용하며, 다음 부여분에서 자동 상계됩니다. '자동 부여 시작일' 이전 잔여는 인사정보의 '기초 이월 연차'로 입력하세요.</li></ul></section>
   <section class="pane"><div class="bold mb">연차 조정 <span class="muted small">(+ 부여 / − 차감, 사유는 감사 로그에 기록)</span></div>
    <div class="row end mb"><div><label class="lbl" for="ad-u">직원</label><select id="ad-u" class="sel">${D.rows.map(x => `<option value="${x.uid}">${esc(x.name)}</option>`).join('')}</select></div>
     <div><label class="lbl" for="ad-d">일수</label><input id="ad-d" type="number" step="0.5" class="fld" style="width:6rem" placeholder="예: 2 또는 -1"></div></div>
    <div class="row"><input id="ad-r" class="fld" style="max-width:20rem" placeholder="사유(필수)" data-enter="lv-adjust" aria-label="사유"><button class="btn" data-act="lv-adjust" ${isGlobalAdmin(S.user) ? '' : 'disabled'}>조정</button></div></section></div>`;
}

export async function act(a, el) {
  if (a === 'lv-toggle') { const id = el.dataset.id; open.has(id) ? open.delete(id) : open.add(id); return false; }
  if (a === 'lv-run') { const r = await post('/admin/leave-accrual/run'); toast(r.made ? `${r.made}건을 새로 부여했습니다.` : '새로 부여할 연차가 없습니다.'); }
  else if (a === 'lv-adjust') { await post('/admin/leave-ledger/adjust', { uid: val('ad-u'), days: +val('ad-d'), reason: val('ad-r') }); toast('조정했습니다.'); }
  else if (a === 'lv-rules') {
    await put('/admin/leave-rules', { basis: val('lr-basis'), fiscalStart: val('lr-fs'), accrualFrom: val('lr-af'), monthlyThreshold: +val('lr-thr'), advanceMax: +val('lr-adv') });
    toast('연차 규칙을 저장했습니다. 이미 만들어진 부여는 바뀌지 않고 이후 부여부터 적용됩니다.');
  } else return false;
}
