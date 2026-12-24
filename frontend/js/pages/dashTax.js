/**
 * 대시보드 › 매입/매출: 홈택스에서 자동으로 가져온 전자세금계산서(실데이터). 월별 막대 → 목록 → 세금계산서 상세.
 * 보기: 소유자·전사 관리자·매입매출 담당자. 이 탭을 보고 있는 동안 1분마다 새 갱신이 있는지 확인해 다시 그린다.
 */
import { get } from '../core/api.js';
import { S } from '../core/state.js';
import { md } from '../core/dates.js';
import { chip, esc } from '../core/util.js';
import { openPopup, sync } from './admin/tax.js';

const NAME = { SELL: '매출', BUY: '매입' };
let B = null, L = null, year = 0, f = { month: 0, kind: '', q: '', page: 1 }, V = null, asTable = false;
export function reset() { B = null; L = null; year = 0; f = { month: 0, kind: '', q: '', page: 1 }; V = null; asTable = false; }
const list = async () => { L = await get('/tax/invoices?' + new URLSearchParams({ year: B.year, ...f })); };
export async function load() { B = await get('/tax/board' + (year ? '?year=' + year : '')); year = B.year; await list(); watch(); }

let timer = null;
function watch() {
  timer ||= setInterval(async () => {
    if (S.page !== 'dash' || document.hidden || V || !document.querySelector('.tx')) return;
    try {
      const n = await get('/tax/board?year=' + year);
      if (n.year !== year || n.status.last_ok === B.status.last_ok && !!n.status.last_error === !!B.status.last_error) return;
      B = n; await list(); globalThis.dispatchEvent(new Event('wh:render'));
    } catch { /* 다음 차례에 다시 */ }
  }, 60_000);
}

const won = n => Number(n || 0).toLocaleString('ko-KR') + '원';
const short = n => { const a = Math.abs(n); return a >= 1e8 ? (n / 1e8).toFixed(2).replace(/\.?0+$/, '') + '억' : a >= 1e4 ? Math.round(n / 1e4).toLocaleString('ko-KR') + '만' : Number(n).toLocaleString('ko-KR'); };
const corpNo = c => (c?.length === 10 ? `${c.slice(0, 3)}-${c.slice(3, 5)}-${c.slice(5)}` : '');
const when = t => (t && t.length > 10 ? `${+t.slice(5, 7)}/${+t.slice(8, 10)} ${t.slice(11, 16)}` : t || '');
const kpi = (k, v, sub) => `<div class="kpi"><div class="small muted">${k}</div><div class="kpi-v num" title="${won(v)}">${short(v)}<small>원</small></div><div class="small muted">${sub}</div></div>`;

function head() {
  const s = B.status;
  return `<div class="row" style="justify-content:space-between;flex-wrap:wrap"><h2>매입 / 매출 ${s.test ? chip('테스트 환경 자료', 'warn') : ''}</h2>
      <div class="row"><button class="btn" data-act="tx-year" data-k="-1" aria-label="이전 연도">◀</button><b class="num">${B.year}년</b><button class="btn" data-act="tx-year" data-k="1" aria-label="다음 연도" ${B.year >= +B.today.slice(0, 4) ? 'disabled' : ''}>▶</button></div></div>
    <div class="row small muted" style="flex-wrap:wrap"><span class="grow">홈택스 전자세금계산서 · 작성일자 기준 · ${s.last_ok ? `마지막 갱신 ${esc(when(s.last_ok))}` : '아직 가져온 적 없음'}${s.running ? ' · 가져오는 중' : s.on && s.connected ? ` · ${s.every}시간마다 자동` : ' · 자동 갱신 꺼짐'}</span>
      ${B.can_manage && s.connected ? '<button class="btn" data-act="tx-sync">지금 가져오기</button>' : ''}</div>
    ${s.last_error ? `<div class="warn-box mt" role="alert"><b>마지막 갱신 실패</b> (${esc(when(s.last_error.at))}) ${esc(s.last_error.message)}</div>` : ''}`;
}
function chart() {
  const max = Math.max(1, ...B.months.flatMap(m => [m.SELL.supply, m.BUY.supply]));
  if (asTable) return `<div class="scroll"><table class="dtbl"><thead><tr><th>월</th><th>매출</th><th>매입</th><th>매출세액</th><th>매입세액</th></tr></thead><tbody>${B.months.map((m, i) => `<tr><td>${i + 1}월</td>${[m.SELL.supply, m.BUY.supply, m.SELL.tax, m.BUY.tax].map(v => `<td class="r num">${won(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  return `<div class="tx-cols" role="group" aria-label="월별 매출·매입 공급가액">${B.months.map((m, i) => {
    const tip = `${i + 1}월 매출 ${won(m.SELL.supply)} (${m.SELL.n}건) · 매입 ${won(m.BUY.supply)} (${m.BUY.n}건)`;
    return `<button type="button" class="tx-m${f.month === i + 1 ? ' on' : ''} ${i < 4 ? 'l' : i > 7 ? 'r' : ''}" data-act="tx-month" data-m="${i + 1}" aria-pressed="${f.month === i + 1}" aria-label="${tip}" data-tip="${tip}"><span class="tx-b"><i class="s" style="height:${Math.max(0, m.SELL.supply) / max * 100}%"></i><i class="b" style="height:${Math.max(0, m.BUY.supply) / max * 100}%"></i></span><span class="small muted">${i + 1}<span class="tx-w">월</span></span></button>`;
  }).join('')}</div>`;
}
const top = k => `<div class="grow" style="min-width:min(100%,15rem)"><div class="small bold mt">${NAME[k]} 상위 거래처</div>${B.top[k].map(t => `<div class="row small tx-top"><span class="grow trunc" title="${esc(t.name)}">${esc(t.name)}</span><b class="num">${won(t.v)}</b></div>`).join('') || '<div class="small muted">내역이 없습니다.</div>'}</div>`;
const tags = r => `${chip(NAME[r.kind], r.kind === 'SELL' ? 'ok' : '')}${r.modified ? ' ' + chip('수정', 'warn') : ''}${r.tax_type && r.tax_type !== '과세' ? ' ' + chip(r.tax_type) : ''}`;
function rows() {
  const sum = L.sum, none = B.status.last_ok ? '조건에 맞는 세금계산서가 없습니다.' : '아직 가져온 세금계산서가 없습니다.';
  return `<div class="row mt" style="flex-wrap:wrap;gap:.4rem"><div class="seg" role="group" aria-label="구분">${[['', '전체'], ['SELL', '매출'], ['BUY', '매입']].map(([k, n]) => `<button class="tab ${f.kind === k ? 'on' : ''}" data-act="tx-kind" data-k="${k}" aria-pressed="${f.kind === k}">${n}</button>`).join('')}</div>
      <select class="sel" id="tx-month" aria-label="월">${[0, ...B.months.map((_, i) => i + 1)].map(m => `<option value="${m}" ${m === f.month ? 'selected' : ''}>${m ? m + '월' : '연간'}</option>`).join('')}</select>
      <input class="fld" id="tx-q" style="flex:1;min-width:9rem;max-width:20rem" value="${esc(f.q)}" placeholder="거래처·품목·사업자번호" aria-label="세금계산서 검색"><span class="small muted">${L.total.toLocaleString('ko-KR')}건</span></div>
    <div class="small mt">매출 <b class="num">${won(sum.SELL.supply)}</b> (${sum.SELL.n}건, 세액 ${won(sum.SELL.tax)}) · 매입 <b class="num">${won(sum.BUY.supply)}</b> (${sum.BUY.n}건, 세액 ${won(sum.BUY.tax)})</div>
    <div class="tx-list mt">${L.rows.map(r => `<button type="button" class="tx-row" data-act="tx-open" data-id="${esc(r.id)}"><span class="num muted">${md(r.date)}</span><span class="tx-k">${tags(r)}</span><span class="tx-p"><b class="trunc">${esc(r.partner || '(이름 없음)')}</b><span class="small muted trunc">${esc(r.item)}</span></span><span class="tx-a num"><b>${won(r.supply)}</b><span class="small muted">세액 ${won(r.tax)}</span></span></button>`).join('') || `<div class="small muted" style="padding:1rem 0">${none}</div>`}</div>
    ${L.pages > 1 ? `<div class="row mt" style="justify-content:center"><button class="btn" data-act="tx-page" data-k="-1" ${L.page <= 1 ? 'disabled' : ''}>이전</button><span class="small num">${L.page} / ${L.pages}</span><button class="btn" data-act="tx-page" data-k="1" ${L.page >= L.pages ? 'disabled' : ''}>다음</button></div>` : ''}`;
}
export function html() {
  if (!B || !L) return '';
  const s = B.status, t = B.total, cur = B.year === +B.today.slice(0, 4) ? B.months[+B.today.slice(5, 7) - 1] : null;
  if (!s.connected && !s.last_ok) return `<section class="pane dash-card tx"><h2>매입 / 매출</h2><p class="muted">홈택스가 아직 연결되지 않았습니다. 연결하면 전자세금계산서의 매출·매입이 자동으로 표시됩니다.</p>
    ${B.can_manage ? '<button class="btn btn-p" data-act="page" data-id="set">설정으로 이동</button><div class="small muted mt">설정 › AI·MCP 연결 › 홈택스 매입·매출</div>' : '<div class="small muted">소유자 또는 매입·매출 담당자에게 연결을 요청하세요.</div>'}</section>`;
  return `<section class="pane dash-card tx">${head()}
    <div class="kpis">${kpi(`${B.year}년 매출`, t.SELL.supply, `${t.SELL.n}건 · 공급가액`)}${kpi(`${B.year}년 매입`, t.BUY.supply, `${t.BUY.n}건 · 공급가액`)}${kpi('매출 − 매입', t.SELL.supply - t.BUY.supply, '세금계산서 기준')}
      ${cur ? kpi('이번 달 매출', cur.SELL.supply, `${cur.SELL.n}건`) + kpi('이번 달 매입', cur.BUY.supply, `${cur.BUY.n}건`) : ''}${kpi('매출세액 − 매입세액', t.SELL.tax - t.BUY.tax, '참고용, 신고액 아님')}</div>
    <div class="row small bold mt"><span class="grow">월별 공급가액 <span class="legend"><i class="s"></i>매출 <i class="o"></i>매입</span></span><button class="btn tiny" data-act="tx-table" aria-pressed="${asTable}">${asTable ? '그래프로 보기' : '표로 보기'}</button></div>${chart()}
    <div class="row" style="align-items:flex-start;gap:1.5rem;flex-wrap:wrap">${top('SELL')}${top('BUY')}</div></section>
    <section class="pane dash-card"><h2>세금계산서</h2>${rows()}</section>${modal()}`;
}

function modal() {
  if (!V) return '';
  const r = V, d = r.detail || {}, it = d.items || [];
  const who = (p, k, n) => `<div class="tx-who"><div class="small muted">${n}</div><b>${esc(p.name || '-')}</b><div class="small">${p.type === '사업자' ? esc(corpNo(p.num)) : `${esc(p.type)} (등록번호는 저장하지 않음)`}${p.ceo ? ` · 대표 ${esc(p.ceo)}` : ''}</div>${d[k]?.biz ? `<div class="small muted">${esc(d[k].biz)}</div>` : ''}${d[k]?.addr ? `<div class="small muted">${esc(d[k].addr)}</div>` : ''}</div>`;
  const num = v => (v && Number.isFinite(+v) ? (+v).toLocaleString('ko-KR') : esc(v || ''));
  return `<div class="sheet-back" data-act="tx-close" aria-hidden="true"></div><div class="demo-view tx-view" role="dialog" aria-modal="true" aria-label="세금계산서 상세">
    <div class="sheet-head"><div class="grow" style="min-width:0"><div class="bold trunc">${NAME[r.kind]} ${r.tax_type === '면세' ? '계산서' : '세금계산서'} · ${esc(r.partner)}</div><div class="small muted trunc">승인번호 ${esc(r.nts)}</div></div><button class="btn" id="tx-x" data-act="tx-close" data-esc="1" aria-label="닫기">✕</button></div>
    <div class="tx-body"><div class="row" style="gap:.3rem;flex-wrap:wrap">${tags(r)} ${r.tax_type === '과세' ? chip('과세') : ''} ${r.purpose ? chip(r.purpose) : ''}</div>
      <div class="tx-two mt">${who(r.seller, 'seller', '공급자')}${who(r.buyer, 'buyer', '공급받는자')}</div>
      <div class="tx-two tx-amt mt"><div><span class="small muted">공급가액</span><b class="num">${won(r.supply)}</b></div><div><span class="small muted">세액</span><b class="num">${won(r.tax)}</b></div><div><span class="small muted">합계</span><b class="num">${won(r.total)}</b></div></div>
      <div class="small muted mt">작성 ${esc(r.date)}${r.issued ? ` · 발급 ${esc(r.issued)}` : ''}${r.sent ? ` · 국세청 전송 ${esc(r.sent)}` : ''}</div>
      ${r.modified ? `<div class="warn-box mt"><b>수정 세금계산서</b> ${esc(d.modify || '')}${r.org_nts ? `<div class="small">당초 승인번호 ${esc(r.org_nts)}</div>` : ''}</div>` : ''}
      ${r.note ? `<div class="warn-box mt">${esc(r.note)}</div>` : ''}
      <div class="bold mt mb">품목</div>${it.length ? it.map(x => `<div class="tx-it"><div class="row" style="flex-wrap:nowrap"><b class="grow" style="overflow-wrap:anywhere">${esc(x.name || '-')}</b><b class="num nw">${won(x.supply)}</b></div><div class="small muted">${[x.d && md(x.d), x.spec && esc(x.spec), x.qty && `수량 ${num(x.qty)}`, x.unit && `단가 ${num(x.unit)}`, `세액 ${won(x.tax)}`, x.remark && esc(x.remark)].filter(Boolean).join(' · ')}</div></div>`).join('') : `<div class="small muted">${esc(r.item || '품목 정보가 없습니다.')}</div>`}
      ${Object.keys(d.pay || {}).length ? `<div class="small mt">${Object.entries(d.pay).map(([k, v]) => `${esc(k)} <b class="num">${won(v)}</b>`).join(' · ')}</div>` : ''}
      ${(d.remarks || (r.remark ? [r.remark] : [])).length ? `<div class="small mt"><b>비고</b> ${(d.remarks || [r.remark]).map(esc).join(' / ')}</div>` : ''}</div>
    <div class="dash-foot">${r.can_print ? '<button class="btn" data-act="tx-print">원본 양식 보기·인쇄</button>' : ''}<button class="btn btn-p" data-act="tx-close">닫기</button></div></div>`;
}

export async function act(a, el) {
  const d = el.dataset;
  if (a === 'tx-close') { V = null; return; }
  if (a === 'tx-open') { V = await get('/tax/invoices/' + encodeURIComponent(d.id)); setTimeout(() => document.getElementById('tx-x')?.focus(), 0); return; }
  if (a === 'tx-print') return openPopup(`/tax/invoices/${encodeURIComponent(V.id)}/print`);
  if (a === 'tx-table') { asTable = !asTable; return; }
  if (a === 'tx-sync') { await sync(); return load(); }
  if (a === 'tx-year') { year += +d.k; f = { ...f, month: 0, page: 1 }; return load(); }
  if (a === 'tx-month') f = { ...f, month: f.month === +d.m ? 0 : +d.m, page: 1 };
  if (a === 'tx-kind') f = { ...f, kind: d.k, page: 1 };
  if (a === 'tx-page') f = { ...f, page: L.page + +d.k };
  await list();
}
export async function change(el) {
  if (el.id === 'tx-month') f = { ...f, month: +el.value, page: 1 };
  else if (el.id === 'tx-q') f = { ...f, q: el.value.trim(), page: 1 };
  else return undefined;
  await list();
  return 'rerender';
}
