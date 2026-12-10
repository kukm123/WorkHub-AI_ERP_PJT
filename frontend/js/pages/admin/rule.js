/**
 * 초과 배수·2배 시간대·휴일 요일·소멸 개월, 연도별 최저시급, 공휴일. 규칙 저장은 소유자, 공휴일은 관리자도.
 * 구현 시점: Phase 3
 */
import { del, post, put } from '../../core/api.js';
import { DOW } from '../../core/dates.js';
import { S, isOwner } from '../../core/state.js';
import { toast } from '../../core/toast.js';
import { esc, val } from '../../core/util.js';
import { SET } from './common.js';

export async function load() { /* 설정은 admin/index 가 갱신 */ }

export function html() {
  const ot = SET.data.rules ?? SET.data.ot, ro = isOwner(S.user) ? '' : 'disabled';
  const f = (id, lb, v, t = 'number') => `<div><label class="lbl" for="ru-${id}">${lb}</label><input id="ru-${id}" class="fld" type="${t}" ${t === 'number' ? 'step="any"' : t === 'time' ? 'step="900"' : ''} value="${esc(v)}" ${ro}></div>`;
  const years = Object.keys(ot.minWage).sort();
  return `${ro ? '<div class="small muted mb">초과 규칙·최저시급 변경은 소유자만 할 수 있습니다(공휴일은 관리자도 가능).</div>' : ''}
  <div class="grid"><section class="pane"><div class="bold mb">초과근무 배수</div>
   <div class="grid2 mb">${f('thr', '주 초과 기준(시간)', ot.thr)}${f('mult', '초과 배수', ot.mult)}${f('bf', '2배 시간대 시작', ot.band.from, 'time')}${f('bt', '2배 시간대 종료', ot.band.to, 'time')}${f('rf', '연장근무 신청 필수 시작', (ot.reqBand || {}).from || '20:00', 'time')}${f('rt', '연장근무 신청 필수 끝', (ot.reqBand || {}).to || '06:00', 'time')}${f('bm', '2배 시간대 배수', ot.band.mult)}${f('exp', '보상휴가 소멸(개월차)', ot.expireMonths)}</div>
   <div class="lbl">휴일근로 요일 (해당 요일과 공휴일 근무는 전부 초과로 계산)</div>
   <div class="row mb">${DOW.map((n, i) => `<label class="small"><input type="checkbox" data-hd="${i}" ${ot.holDays.includes(i) ? 'checked' : ''} ${ro}> ${n}</label>`).join('')}</div>
   <div class="bold mt2 mb">최저시급 <span class="small muted">(시급 미등록 직원에 적용 · 확인 후 입력하세요)</span></div>
   ${years.map(y => `<div class="row mb"><span style="width:3rem">${y}</span><input class="fld" style="max-width:8rem" type="number" data-mw="${y}" value="${ot.minWage[y]}" aria-label="${y} 최저시급" ${ro}><span class="muted small">원</span></div>`).join('')}
   <button class="btn btn-p mt" data-act="rules-save" ${ro}>규칙 저장</button><div class="small muted mt">시간대 배수가 우선합니다(야간이면 2배). <b>연장근무 신청 필수 시간대</b>(기본 20:00~06:00)와 휴일근로 요일·공휴일의 외근 근무는 승인된 연장근무 신청분만 인정합니다. 시간대는 15분 단위로 입력합니다. 보상휴가 적립과 연장근로 수당은 하루 단위로 15분 미만을 절삭해 계산합니다.</div></section>
  <section class="pane"><div class="bold mb">공휴일·회사 휴일</div>
   ${SET.data.holidays.map(h => `<div class="row mb small">${esc(h.d)} ${esc(h.n)} <button class="btn" data-act="hol-del" data-id="${esc(h.d)}" data-confirm="이 휴일을 삭제하면 해당 주의 소정근로시간이 바뀝니다. 삭제할까요?">삭제</button></div>`).join('') || '<div class="muted small mb">등록된 휴일이 없습니다.</div>'}
   <div class="row mt"><input id="hol-d" type="date" class="fld" style="max-width:9.5rem" aria-label="휴일 날짜"><input id="hol-n" class="fld" data-enter="hol-add" style="max-width:10rem" placeholder="이름" aria-label="휴일 이름"><button class="btn btn-p" data-act="hol-add">추가</button></div></section></div>`;
}

export async function act(a, el) {
  if (a === 'rules-save') {
    const mw = {}; document.querySelectorAll('[data-mw]').forEach(i => { mw[i.dataset.mw] = +i.value; });
    const hd = [...document.querySelectorAll('[data-hd]')].filter(i => i.checked).map(i => +i.dataset.hd);
    await put('/admin/rules', { thr: +val('ru-thr'), mult: +val('ru-mult'), expireMonths: +val('ru-exp'), holDays: hd,
      band: { from: val('ru-bf'), to: val('ru-bt'), mult: +val('ru-bm') }, reqBand: { from: val('ru-rf'), to: val('ru-rt') }, minWage: mw });
    toast('규칙을 저장했습니다.');
  } else if (a === 'hol-add') { await post('/admin/holidays', { d: val('hol-d'), n: val('hol-n') }); toast('휴일을 추가했습니다.'); }
  else if (a === 'hol-del') { await del('/admin/holidays/' + el.dataset.id); toast('삭제했습니다.'); }
  else return false;
}
