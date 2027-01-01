/**
 * v5.8 설정 › 관리 › 근태 › 급여 계산: 직원별 월·년 합계(계약서 기준, 근태는 기존 주간 계산을 읽기만).
 * 행을 누르면 그 사람의 일·주·월·년 상세(날짜 표·계산 근거). 결근 반영/제외는 상세 표에서 확인 카드로(소유자·전사 관리자).
 * 조직 관리자는 담당 조직 직원만 보기만 한다. 외부 인력 프리랜서는 소유자·전사 관리자만 본다.
 */
import { get } from '../../core/api.js';
import * as PV from '../../core/payView.js';
import { chip, esc } from '../../core/util.js';

let P = { unit: 'month', date: '', data: null };

export async function load() {
  const q = new URLSearchParams({ unit: P.unit, ...(P.date ? { date: P.date } : {}) });
  P.data = await get('/admin/pay/list?' + q);
  P.date = P.data.day;
}
export function reset() { PV.PV.open = null; }

function shift(n) {
  const d = new Date(P.date + 'T00:00:00');
  if (P.unit === 'month') { d.setDate(1); d.setMonth(d.getMonth() + n); } else d.setFullYear(d.getFullYear() + n);
  const p = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function amountCell(r) {
  if (r.no_contract) return '<span class="muted">계약서 없음</span>';
  if (!r.in_contract_days && !(r.lump || []).length) return '<span class="muted">계약 기간 밖</span>';
  if (r.contract?.basis === 'lump') return r.lump?.length ? `건 단위 ${PV.W(r.lump[0].amount)}` : '—';
  if (r.att_none) return '<span class="muted">근태 기록 없음</span>';
  const ex = (r.extras || []).reduce((n, x) => n + x.amount, 0);
  return `<b>${PV.W(r.total)}</b>${ex ? `<div class="small muted">년급 추가분 ${PV.W(ex)} 포함</div>` : ''}`;
}

function otCell(r) {
  const o = r.ot;
  if (!o) return '';
  return `${o.mode === 'pay' ? PV.W(o.amount) : `${o.hours}시간`}${o.pending?.length ? ` ${chip(`마감 전 ${o.pending.length}주`, 'warn')}` : ''}`;
}

export function html() {
  const d = P.data;
  if (!d) return '<div class="small muted">불러오는 중…</div>';
  const label = P.unit === 'month' ? `${d.from.slice(0, 4)}년 ${+d.from.slice(5, 7)}월` : `${d.from.slice(0, 4)}년`;
  const rows = d.rows.map(r => `<tr class="${r.no_contract ? 'muted' : ''}"><td>${r.no_contract ? esc(r.who) : `<button class="lnk" data-act="pv-pay" data-${r.external ? 'cid' : 'uid'}="${esc(r.external ? r.cid : r.uid)}" data-unit="${P.unit}" data-date="${esc(P.date)}">${esc(r.who)}</button>`}${r.external ? ' ' + chip('외부 인력') : ''}</td>
    <td>${r.no_contract ? '' : esc(`${r.contract.kind_name} · ${r.contract.basis_name}`) + ' ' + PV.stChip(r.contract.status)}</td><td class="num">${amountCell(r)}</td>
    <td class="num">${r.no_contract ? '' : `${PV.HM(r.net)} / ${PV.HM(r.recog)}`}</td><td>${r.absent ? `${r.absent}일` : ''}${r.absent_wait ? ` ${chip(`결근 확인 ${r.absent_wait}`, 'warn')}` : ''}</td>
    <td>${r.check ? chip(`${r.check}일`, 'warn') : ''}</td><td class="num">${otCell(r)}</td></tr>`).join('');
  const total = d.rows.filter(r => r.total != null && r.contract?.basis !== 'lump' && !r.att_none).reduce((n, r) => n + r.total, 0);
  return `<div class="row mb pv-nav"><div class="tabs-sub" role="tablist" aria-label="기간 단위"><button class="tab ${P.unit === 'month' ? 'on' : ''}" data-act="pay-unit" data-unit="month">월</button><button class="tab ${P.unit === 'year' ? 'on' : ''}" data-act="pay-unit" data-unit="year">년</button></div>
     <span class="grow"></span><button class="btn tiny" data-act="pay-nav" data-n="-1" aria-label="이전">◀</button><b class="pv-per">${esc(label)}</b><button class="btn tiny" data-act="pay-nav" data-n="1" aria-label="다음">▶</button><button class="btn tiny" data-act="pay-nav" data-n="0">오늘</button></div>
    ${d.can_write ? '' : `<div class="small muted mb">${chip('조회만')} 담당 조직 직원의 계약서·급여를 보기만 합니다.</div>`}
    <div class="tscroll"><table class="dtbl cardy pay-tbl"><thead><tr><th>직원</th><th>계약</th><th>금액(기본급)</th><th>근무/인정</th><th>결근</th><th>확인 필요</th><th>초과근무(따로)</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="7" class="muted">직원이 없습니다.</td></tr>'}</tbody></table></div>
    <div class="small muted mt">기본급 합계(근태 기록 있는 시간·일·주·월·년 기준) ${PV.W(total)} · 건 단위 총액과 초과근무는 따로입니다(합치지 않음). ${esc(d.note)}</div>
    ${PV.modalHtml()}`;
}

export async function act(a, el) {
  const pv = await PV.act(a, el, load);
  if (pv !== undefined) return pv;
  if (a === 'pay-unit') { P.unit = el.dataset.unit; await load(); return false; }
  if (a === 'pay-nav') { P.date = +el.dataset.n ? shift(+el.dataset.n) : ''; await load(); return false; }
  return 'keep';
}
export const crumb = () => [];
