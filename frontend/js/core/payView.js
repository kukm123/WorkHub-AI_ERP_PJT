/**
 * v5.8 계약서·급여 공용 화면(직원 '내 계약·급여'와 관리자 계약서·급여 계산 탭이 같이 쓴다).
 * - 간편 보기: 계약 요약 + 오늘·이번 주·이번 달·올해 카드(확인 필요 표시). [자세히] = 일·주·월·년 상세(날짜 표·계산 근거).
 * - 계약서 보기: 표준 양식 순서의 항목·시각·이력, [인쇄]. 본인 확인·결근 반영/제외는 확인 카드에서 [확인]을 눌러야 저장된다.
 * - 금액은 서버 계산 그대로(원 단위, 쉼표). 근태 기록이 없으면 '근태 기록 없음', 계약이 없으면 '계약서 없음'(0원이라고 하지 않는다).
 */
import { get, post } from './api.js';
import { toast } from './toast.js';
import { chip, esc } from './util.js';

export const W = n => (n == null ? '—' : `${Math.round(n).toLocaleString('ko-KR')}원`);
export const HM = m => (m ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` : '0:00');
/** 출퇴근 시각: 주간 계산은 자정부터의 분(540), 외부 인력 외근 기록은 'HH:MM' */
const CLK = t => (t == null || t === '' ? '' : typeof t === 'number' ? `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}` : esc(String(t).slice(-5)));
const UNIT = { day: '일', week: '주', month: '월', year: '년' };
const ST_CLS = { '작성 중': 'warn', 교부: '', '본인 확인': 'ok', 종료: 'bad' };
export const stChip = s => chip(s, ST_CLS[s] ?? '');

/** 열린 모달: {mode:'pay', uid, cid, unit, date, data} | {mode:'doc', id, data} · card = 확인 카드 */
export const PV = { open: null, card: null, busy: false };
export const isOpen = () => !!PV.open;

export function contractLine(c) {
  if (!c) return '계약서 없음';
  const per = `${c.start || '?'}부터${c.open_end ? '(기간의 정함 없음)' : c.end ? ` ${c.end}까지` : ''}`;
  const div = c.basis === 'year' && c.divisor > 12 ? ` · ${c.divisor}회 분할` : '';
  return `${c.kind_name} · ${per} · ${c.basis_name || '기준 없음'} ${c.amount != null ? W(c.amount) : (c.basis === 'hour' ? '(인사정보 시급)' : '')}${div}`;
}

function cardAmount(x, basis) {
  if (!x.in_contract && !x.lump?.length) return '<span class="muted">계약서 없음</span>';
  if (x.att_none) return '<span class="muted">근태 기록 없음</span>';
  if (basis === 'lump') return x.lump?.length ? `건 단위 ${W(x.lump[0].amount)}` : '—';
  return `<b>${W(x.amount)}</b>`;
}

/** 간편 보기(직원 '내 계약·급여' 칸과 휴대폰 기본) */
export function simpleHtml(sum, rows, { uid = '', cid = '', own = false } = {}) {
  if (!sum) return '<div class="small muted">불러오는 중…</div>';
  const wait = (rows || []).filter(r => r.status === '교부');
  const list = (rows || []).slice(0, 3).map(r => `<li class="pv-ct"><span>${esc(contractLine(r))}</span> ${stChip(r.status)}
     <button class="btn tiny" data-act="pv-doc" data-id="${r.id}">계약서 보기</button>${own && r.status === '교부' ? `<button class="btn tiny btn-p" data-act="pv-doc" data-id="${r.id}" data-ack="1">내용 확인</button>` : ''}</li>`).join('');
  if (sum.no_contract) return `<div class="pv-none"><b>계약서 없음</b><div class="small muted">교부된 계약서가 있어야 급여를 계산합니다(인사정보 시급으로 만들지 않습니다).</div></div>${list ? `<ul class="pv-cts">${list}</ul>` : ''}`;
  const basis = sum.contract?.basis;
  const cards = sum.cards.map(x => `<div class="pv-card"><div class="small muted">${esc(x.label)}</div><div class="pv-amt">${cardAmount(x, basis)}</div>
     ${x.extras?.length ? `<div class="small">년급 추가분 ${W(x.extras.reduce((n, e) => n + e.amount, 0))} 포함</div>` : ''}
     ${x.check ? `<div class="small warn-t">확인 필요 ${x.check}일</div>` : ''}${x.absent_wait ? `<div class="small warn-t">결근 확인 필요 ${x.absent_wait}일</div>` : ''}</div>`).join('');
  const ot = sum.ot ? `<div class="small muted mt">초과근무는 따로 봅니다: ${sum.ot.mode === 'pay' ? `이번 달 연장수당(마감된 주) ${W(sum.ot.amount)}` : `이번 달 보상휴가 적립 ${sum.ot.hours}시간`}${sum.ot.pending.length ? ` · 마감 전 ${sum.ot.pending.length}주` : ''}</div>` : '';
  return `${wait.length && own ? `<div class="pv-alert small">교부받은 계약서가 있습니다. 내용을 확인하고 [내용 확인]을 눌러 주세요(전자서명이 아닌 워크허브 안 확인 기록).</div>` : ''}
    <ul class="pv-cts">${list}</ul>${own && (rows || []).some(r => r.kind === 'free' && r.status !== '종료') ? '<div class="small muted">프리랜서 계약: 회사 밖(비상주·원격) 근무도 my AI 에서 외근으로 기록을 남겨 주세요.</div>' : ''}<div class="pv-cards">${cards}</div>${ot}
    <div class="row mt"><button class="btn" data-act="pv-pay" data-uid="${esc(uid)}" data-cid="${esc(cid)}" data-unit="month">자세히</button><span class="small muted grow">${esc(sum.note)}</span></div>`;
}

// ---------- 모달 ----------
export async function openPay({ uid = '', cid = '', unit = 'month', date = '' } = {}) {
  PV.open = { mode: 'pay', uid, cid, unit, date, data: null };
  PV.card = null;
  await reloadPay();
}

async function reloadPay() {
  const o = PV.open;
  const q = new URLSearchParams({ unit: o.unit, ...(o.date ? { date: o.date } : {}), ...(o.uid ? { uid: o.uid } : {}), ...(o.cid ? { contract: o.cid } : {}) });
  o.data = await get('/pay?' + q);
  o.date = o.data.day;
}

export async function openDoc(id, ack = false) {
  PV.open = { mode: 'doc', id, data: await get('/contracts/' + id) };
  PV.card = ack && PV.open.data.can_ack ? ackCard(PV.open.data) : null;
}

function ackCard(v) {
  return { title: '계약서 내용 확인', lines: [contractLine({ ...v, amount: v.form.pay.amount, basis: v.form.pay.basis, divisor: v.form.pay.divisor }), v.ack_note],
    ok: '내용 확인', path: `/contracts/${v.id}/ack`, body: {}, done: '내용 확인을 기록했습니다.' };
}

function shift(o, n) {
  const d = new Date(o.date + 'T00:00:00');
  if (o.unit === 'day') d.setDate(d.getDate() + n);
  else if (o.unit === 'week') d.setDate(d.getDate() + 7 * n);
  else if (o.unit === 'month') { d.setDate(1); d.setMonth(d.getMonth() + n); } else d.setFullYear(d.getFullYear() + n);
  const p = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function periodLabel(d) {
  if (d.unit === 'day') return d.from;
  if (d.unit === 'week') return `${d.from} ~ ${d.to}`;
  if (d.unit === 'month') return `${d.from.slice(0, 4)}년 ${+d.from.slice(5, 7)}월`;
  return `${d.from.slice(0, 4)}년`;
}

function absCell(r, d) {
  if (!r.absent_state) return r.planned ? '<span class="muted">예정</span>' : '';
  const cls = r.absent_state === '결근 반영' ? 'bad' : r.absent_state === '결근 제외' ? 'ok' : 'warn';
  const btn = d.can_write ? `<span class="pv-abs">${r.absent_state !== '결근 반영' ? `<button class="btn tiny" data-act="pv-abs" data-day="${r.day}" data-dec="반영">반영</button>` : ''}${r.absent_state !== '결근 제외' ? `<button class="btn tiny" data-act="pv-abs" data-day="${r.day}" data-dec="제외">제외</button>` : ''}${r.absent_state !== '결근 확인 필요' ? `<button class="btn tiny" data-act="pv-abs" data-day="${r.day}" data-dec="">되돌림</button>` : ''}</span>` : '';
  return `${chip(r.absent_state, cls)}${btn}`;
}

function payTable(d) {
  if (d.unit === 'year') {
    const rows = d.rows.map(m => `<tr><td class="nw">${+m.month.slice(5)}월</td><td class="num">${HM(m.net)}</td><td class="num">${HM(m.recog)}</td><td class="num">${HM(m.sched)}</td>
      <td>${m.absent ? `${m.absent}일` : ''}${m.absent_wait ? ` ${chip(`확인 필요 ${m.absent_wait}`, 'warn')}` : ''}</td><td>${m.check ? chip(`${m.check}일`, 'warn') : ''}</td>
      <td class="num">${m.att_none ? '근태 기록 없음' : W(m.base)}</td><td class="num">${m.extra ? W(m.extra) : ''}</td><td class="num"><b>${m.att_none ? '—' : W(m.amount)}</b></td></tr>`).join('');
    return `<div class="tscroll"><table class="dtbl cardy pv-tbl"><thead><tr><th>월</th><th>근무</th><th>인정</th><th>소정</th><th>결근</th><th>확인 필요</th><th>기본급</th><th>년급 추가분</th><th>금액</th></tr></thead><tbody>${rows || '<tr><td colspan="9" class="muted">계약 기간의 날이 없습니다.</td></tr>'}</tbody></table></div>`;
  }
  const rows = d.rows.map(r => {
    const lv = r.leave ? `휴가 ${r.leave_frac >= 1 ? '종일' : r.leave_frac === 0.5 ? '반차' : HM(r.leave_min)}` : '';
    const ext = (r.ext || []).map(x => `${x.t_in}~${x.t_out}${x.place ? ' ' + esc(x.place) : ''}`).join(', ');
    const chk = [r.open ? '퇴근 기록 없음' : '', r.fix_wait ? '정정 확인 대기' : '', r.absent_state === '결근 확인 필요' ? '결근 확인' : ''].filter(Boolean);
    return `<tr class="${r.hol ? 'pv-hol' : ''}"><td class="nw">${r.day.slice(5)}</td><td>${r.dow}${r.hol ? ' 휴일' : ''}</td><td class="num">${CLK(r.t_in)}</td><td class="num">${CLK(r.t_out)}</td>
      <td class="num">${r.net ? HM(r.net) : ''}${r.field ? ' ' + chip('외근') : ''}${ext ? `<div class="small muted">${ext}</div>` : ''}</td><td>${lv}</td><td class="num">${r.ot ? HM(r.ot) : ''}</td>
      <td class="num">${r.basis === 'hour' ? '' : r.basis === 'day' ? (r.recog_days ? `${r.recog_days}일` : '') : HM(r.recog)}</td><td>${absCell(r, d)}</td>
      <td class="num">${d.att_none ? '' : r.amount == null ? (r.basis === 'lump' ? '건 단위' : '') : W(r.amount)}${r.note && r.note !== '건 단위 총액(근태와 무관)' ? `<div class="small muted">${esc(r.note)}</div>` : ''}</td>
      <td>${chk.length ? chip(chk.join('·'), 'warn') : ''}</td></tr>`;
  }).join('');
  return `<div class="tscroll"><table class="dtbl cardy pv-tbl"><thead><tr><th>날짜</th><th>요일</th><th>출근</th><th>퇴근</th><th>근무</th><th>휴가</th><th>초과</th><th>인정</th><th>결근</th><th>금액</th><th>확인 필요</th></tr></thead><tbody>${rows || '<tr><td colspan="11" class="muted">계약 기간의 날이 없습니다.</td></tr>'}</tbody></table></div>`;
}

function basisHtml(d) {
  const B = { hour: '시급: 실근무시간 × 시급(계약에 시급이 없으면 인사정보 시급, 없으면 그 해 최저시급)', day: '일급: 근무한 날(반차는 0.5일) × 일급',
    week: '주급: 주급 × 인정 ÷ 그 주(월~일) 소정', month: '월급: 월급 × 인정 ÷ 그 달 소정', year: '년급: 월 1회분(년급 ÷ 분할 수) × 인정 ÷ 그 달 소정 + 지급 월의 년급 추가분', lump: '건 단위 총액: 계약 금액(근태와 무관)' };
  const rules = d.bases.map(b => `<li>${B[b] || esc(b)}</li>`).join('');
  const grp = d.basis.map(b => `<li>${esc(b.span)} · 기준 ${W(b.base)} × 인정 ${HM(b.recog)} ÷ 소정 ${HM(b.sched)}${b.in_sched !== b.sched ? ` (계약 기간 소정 ${HM(b.in_sched)})` : ''} = ${b.no_sched ? '소정 없음' : W(b.amount)}</li>`).join('');
  const ex = d.extras.map(x => `<li>${esc(x.month)} 년급 추가분 ${x.parts}회분(÷${x.divisor}) ${W(x.amount)}${x.note ? ' — ' + esc(x.note) : ''}</li>`).join('');
  return `<details class="pv-basis mt" open><summary class="bold">계산 근거</summary><ul class="small">${rules}${grp}${ex}
    <li>인정 = 실근무 + 승인된 연차·보상휴가(반차는 절반). 주·월·년급은 하루 소정시간까지만 인정하고, 소정근로일이 아닌 날의 근무·초과 시간은 초과근무로 따로 봅니다.</li>
    <li>지난 소정근로일에 근무·휴가가 없으면 '결근 확인 필요'입니다. 관리자가 [반영]하면 인정에서 빼고, [제외]하거나 정하기 전에는 빼지 않습니다. 오늘·앞날의 소정근로일은 예정(소정대로)입니다.</li>
    <li>하루 금액은 반올림 전 값을 더해 기간 금액을 만들고, 원 단위로 반올림합니다.</li><li>${esc(d.note)}</li></ul></details>`;
}

function otHtml(ot) {
  if (!ot) return '';
  const pend = ot.pending.map(p => `${p.mon.slice(5)} 주 ${HM(p.ot_min)}`).join(', ');
  return `<div class="pv-sum-i"><div class="small muted">${esc(ot.name)}(따로)</div><div>${ot.mode === 'pay' ? W(ot.amount) + ` <span class="small muted">(마감된 주 ${ot.items}건)</span>` : `${ot.hours}시간`}</div>
    ${pend ? `<div class="small warn-t">마감 전: ${pend}</div>` : ''}</div>`;
}

function payModal(o) {
  const d = o.data;
  if (!d) return '<div class="small muted">불러오는 중…</div>';
  const tabs = Object.entries(UNIT).map(([k, n]) => `<button class="tab ${d.unit === k ? 'on' : ''}" data-act="pv-unit" data-unit="${k}">${n}</button>`).join('');
  const nav = `<div class="pv-nav"><div class="tabs-sub" role="tablist" aria-label="기간 단위">${tabs}</div><span class="grow"></span>
    <button class="btn tiny" data-act="pv-nav" data-n="-1" aria-label="이전">◀</button><b class="pv-per">${esc(periodLabel(d))}</b><button class="btn tiny" data-act="pv-nav" data-n="1" aria-label="다음">▶</button><button class="btn tiny" data-act="pv-nav" data-n="0">오늘</button></div>`;
  if (d.no_contract) return `${nav}<div class="pv-none mt"><b>계약서 없음</b><div class="small muted">교부된 계약서가 있어야 계산합니다.</div></div>`;
  const main = d.att_none ? '<b>근태 기록 없음</b>' : d.bases.length === 1 && d.bases[0] === 'lump' ? `건 단위 총액 ${W(d.lump[0]?.amount)}` : `<b>${W(d.total)}</b>`;
  const sum = `<div class="pv-sum"><div class="pv-sum-i"><div class="small muted">${UNIT[d.unit]} 금액(기본급${d.extras.length ? '+년급 추가분' : ''})</div><div class="pv-amt">${main}</div>
      ${d.extras.length ? `<div class="small">추가분 ${W(d.extras.reduce((n, x) => n + x.amount, 0))} 포함</div>` : ''}${d.min_wage ? `<div class="small">${chip('최저시급')} 인사정보 시급이 없어 그 해 최저시급으로 계산</div>` : ''}
      ${d.lump.length && !(d.bases.length === 1 && d.bases[0] === 'lump') ? `<div class="small">건 단위 ${W(d.lump[0].amount)}</div>` : ''}</div>
    <div class="pv-sum-i"><div class="small muted">근무 · 인정 · 소정</div><div>${HM(d.net)} · ${HM(d.recog)} · ${HM(d.sched)}</div></div>
    <div class="pv-sum-i"><div class="small muted">결근 · 확인 필요</div><div>${d.absent}일${d.absent_wait ? ` ${chip(`결근 확인 필요 ${d.absent_wait}`, 'warn')}` : ''} · ${d.check ? chip(`${d.check}일`, 'warn') : '0일'}</div></div>${otHtml(d.ot)}</div>`;
  return `${nav}<div class="small muted mt">${esc(contractLine(d.contract))} ${stChip(d.contract.status)}${d.contracts.length > 1 ? ` · 기간에 걸친 계약 ${d.contracts.length}건(날마다 그날 계약)` : ''}</div>
    ${sum}${PV.card ? cardHtml() : ''}${payTable(d)}${basisHtml(d)}`;
}

function docModal(v) {
  const d = v.doc;
  const items = d.items.map(x => `<section class="pv-it"><div class="bold">${esc(x.h)}</div>${x.lines.map(l => `<div class="pv-ln">${esc(l).replace(/\n/g, '<br>')}</div>`).join('')}</section>`).join('');
  const pairs = ps => ps.map(([k, val]) => `<div><span class="muted">${esc(k)}</span> ${esc(val)}</div>`).join('');
  const t = s => (s ? s.slice(0, 16).replace('T', ' ') : '');
  const times = [['작성', v.t], ['교부', v.issued_at], ['본인 확인', v.ack_at], ['종료', v.ended_at ? `${t(v.ended_at)} (종료일 ${v.end_date}${v.end_reason ? ' · ' + v.end_reason : ''})` : '']]
    .filter(x => x[1]).map(([k, s]) => `<li>${k} ${esc(k === '종료' ? s : t(s))}</li>`).join('');
  const hist = v.history.map(h => `<li><button class="lnk" data-act="pv-doc" data-id="${h.id}">${esc(h.start)} 시작 · ${esc(h.basis)} ${W(h.amount)}</button> ${stChip(h.status)}</li>`).join('');
  return `<div class="pv-doc" id="pv-doc-body"><div class="pv-doc-h"><h2>${esc(d.title)}</h2>${stChip(v.status)}</div>
    ${d.preamble ? `<p>${esc(d.preamble)}</p>` : ''}${items}
    <div class="pv-date">${esc(d.date || '    년   월   일')}</div>
    <div class="pv-party"><div><div class="bold">(${v.kind === 'labor' ? '사업주' : '회사'})</div>${pairs(d.employer)}<div><span class="muted">서명</span> </div></div>
     <div><div class="bold">(${v.kind === 'labor' ? '근로자' : '프리랜서'})</div>${pairs(d.worker)}<div><span class="muted">서명</span> </div></div></div>
    ${d.source ? `<div class="small muted mt">양식: ${esc(d.source)}</div>` : ''}${v.clause_note ? `<div class="small muted">${esc(v.clause_note)}</div>` : ''}</div>
    <div class="pv-meta small mt noprint"><ul>${times}</ul>${hist ? `<div class="bold">이전 계약(이력)</div><ul>${hist}</ul>` : ''}${v.next ? `<div>변경 계약: ${esc(v.next.start)} 시작 ${stChip(v.next.status)}</div>` : ''}
     <div class="muted">${esc(v.ack_note)}</div></div>${PV.card ? cardHtml() : ''}
    <div class="row mt noprint"><button class="btn" data-act="pv-print">인쇄</button>${v.can_ack ? '<button class="btn btn-p" data-act="pv-ack">내용 확인</button>' : ''}</div>`;
}

function cardHtml() {
  const c = PV.card;
  return `<div class="st-confirm pv-confirm noprint" role="group" aria-label="확인 카드"><b>확인 카드 · ${esc(c.title)} · 아직 저장되지 않았습니다</b>
    ${c.lines.filter(Boolean).map(l => `<div class="small">${esc(l)}</div>`).join('')}
    <div class="row mt"><button class="btn btn-p" data-act="pv-card-ok" ${PV.busy ? 'disabled' : ''}>${esc(c.ok)}</button><button class="btn" data-act="pv-card-no">취소</button></div></div>`;
}

export function modalHtml() {
  const o = PV.open;
  if (!o) return '';
  const title = o.mode === 'pay' ? `급여 계산 · ${esc(o.data?.who || '')}` : `${esc(o.data?.kind_name || '계약서')} · ${esc(o.data?.who || '')}`;
  return `<div class="dlg-back fl-back pv-back"><div class="fl-modal card pv-modal" role="dialog" aria-modal="true" aria-label="${title}">
    <div class="pv-head noprint"><b class="grow">${title}</b><button class="btn" data-act="pv-close" data-esc="1" aria-label="닫기">✕</button></div>
    <div class="pv-body">${o.mode === 'pay' ? payModal(o) : docModal(o.data)}</div></div></div>`;
}

function printDoc() {
  const src = document.getElementById('pv-doc-body');
  if (!src) return;
  const box = document.createElement('div');
  box.id = 'pv-print';
  box.innerHTML = src.innerHTML;
  document.body.appendChild(box);
  document.body.classList.add('pv-printing');
  const done = () => { document.body.classList.remove('pv-printing'); box.remove(); globalThis.removeEventListener('afterprint', done); };
  globalThis.addEventListener('afterprint', done);
  globalThis.print();
  setTimeout(done, 1500);
}

/** pv-* 동작. 다시 그리면 false, 처리 안 함이면 undefined. onSaved: 저장 뒤 바깥 화면 다시 불러오기 */
export async function act(a, el, onSaved) {
  if (!a.startsWith('pv-')) return undefined;
  const o = PV.open;
  if (a === 'pv-close') { PV.open = null; PV.card = null; return false; }
  if (a === 'pv-pay') { await openPay({ uid: el.dataset.uid || '', cid: el.dataset.cid || '', unit: el.dataset.unit || 'month', date: el.dataset.date || '' }); return false; }
  if (a === 'pv-doc') { await openDoc(el.dataset.id, el.dataset.ack === '1'); return false; }
  if (a === 'pv-unit' && o?.mode === 'pay') { o.unit = el.dataset.unit; PV.card = null; await reloadPay(); return false; }
  if (a === 'pv-nav' && o?.mode === 'pay') { o.date = +el.dataset.n ? shift(o, +el.dataset.n) : ''; PV.card = null; await reloadPay(); return false; }
  if (a === 'pv-print') { printDoc(); return 'keep'; }
  if (a === 'pv-ack' && o?.mode === 'doc') { PV.card = ackCard(o.data); return false; }
  if (a === 'pv-abs' && o?.mode === 'pay') {
    const dec = el.dataset.dec || null, day = el.dataset.day, d = o.data;
    const body = { day, decision: dec, ...(d.external ? { cid: d.cid } : { uid: d.uid }) };
    const pv = (await post('/admin/pay/absence', body)).preview;          // 미리보기만(저장 안 함)
    PV.card = { title: dec ? `결근 ${dec}` : '결근 결정 되돌림', lines: [`${pv.who} · ${day} · 지금 ${pv.now}`, pv.effect], ok: dec ? `결근 ${dec}` : '되돌림',
      path: '/admin/pay/absence', body, done: '결근 확인을 기록했습니다.' };
    return false;
  }
  if (a === 'pv-card-no') { PV.card = null; return false; }
  if (a === 'pv-card-ok' && PV.card && !PV.busy) {
    const c = PV.card;
    PV.busy = true;
    try {
      await post(c.path, { ...c.body, confirm: true });
      toast(c.done);
      PV.card = null;
      if (o?.mode === 'pay') await reloadPay(); else if (o?.mode === 'doc') o.data = await get('/contracts/' + o.id);
      await onSaved?.();
    } catch (e) { if (e.status === 401) throw e; toast(e.message || '처리하지 못했습니다.'); } finally { PV.busy = false; }
    return false;
  }
  return undefined;
}
