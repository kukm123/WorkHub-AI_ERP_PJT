/**
 * 관리자 대시보드(전사 관리자·소유자만, 상단 '설정' 앞): 탭 [근태] [매출/수주] [PJT] [재고]. 탭 옆 숫자는 확인이 필요한 건수.
 * 근태·PJT 는 실제 데이터, 매출/수주·재고는 연동 전 더미(화면에 '더미' 표시). 숫자는 서버 GET /admin/dashboard.
 * 구현 시점: 계획 외(관리 대시보드 1차)
 */
import { esc, skel } from '../core/util.js';
import { get } from '../core/api.js';
import { kwon } from '../modal/approval-doc.js';
import * as att from './dashAtt.js';
import { mlist } from './dashSales.js';
import * as salesUi from './dashSales.js';
import * as stockUi from './dashStock.js';

const TABS = [['att', '근태'], ['sales', '매출/수주'], ['pjt', 'PJT'], ['stock', '재고']];
let D = null, tab = 'att';
export function reset() { D = null; tab = 'att'; att.reset(); salesUi.reset(); stockUi.reset(); }
export async function load() { D = await get('/admin/dashboard'); }

const tile = (label, value, sub = '', tone = '') => `<div class="kpi ${tone}"><div class="small muted">${esc(label)}</div><div class="kpi-v num">${value}</div>${sub ? `<div class="small muted">${sub}</div>` : ''}</div>`;
const demo = '<span class="chip warn" title="연동 전 예시 데이터">더미</span>';
const bar = (v, max, tone = '') => `<div class="dbar"><i class="${tone}" style="width:${max ? Math.min(100, v / max * 100) : 0}%"></i></div>`;

function attendance(a) {
  const max = Math.max(1, ...a.week.map(w => w.present));
  return `<section class="pane dash-card"><div class="row" style="justify-content:space-between"><h2>근태</h2><span class="small muted">${esc(a.date)} 기준</span></div>
    <div class="kpis">${tile('재직', a.total + '명')}${tile('출근', a.present + '명', a.field ? `외근 ${a.field}명 포함` : '', 'ok')}${tile('휴가', a.leave + '명')}${tile('미출근', a.absent + '명', '', a.absent ? 'warn' : '')}</div>
    <div class="row mt">${[['직출·직퇴 확인 대기', a.wait], ['의심 태그 미확인', a.flags], ['초과근무 신청 대기', a.ot_wait]].map(([n, v]) => `<span class="chip ${v ? 'warn' : ''}">${n} ${v}</span>`).join('')}
      <button class="btn tiny" data-act="page" data-id="set">근태 확인으로</button></div>
    <div class="small bold mt">최근 7일 출근 인원</div>
    <div class="vbars">${a.week.map(w => `<div class="vbar" title="${esc(w.date)} ${w.present}명"><span class="num small">${w.present}</span><i style="height:${w.present / max * 100}%"></i><span class="small muted">${esc(w.dow)}</span></div>`).join('')}</div></section>`;
}

function sales(s) {
  const max = Math.max(...s.months.flatMap(m => [m.sales, m.orders]));
  return `<section class="pane dash-card"><div class="row" style="justify-content:space-between"><h2>매출 / 수주 ${demo}</h2><span class="small muted">단위 ${esc(s.unit)}</span></div>
    <div class="kpis">${tile('연 누적 매출', s.ytd.toLocaleString('ko-KR'), `목표 ${s.target.toLocaleString('ko-KR')} · ${Math.round(s.ytd / s.target * 100)}%`, s.ytd >= s.target ? 'ok' : '')}
      ${tile('이번 달 매출', s.months.at(-1).sales.toLocaleString('ko-KR'))}${tile('이번 달 수주', s.months.at(-1).orders.toLocaleString('ko-KR'))}</div>
    ${bar(s.ytd, s.target)}
    <div class="small bold mt">월별 매출·수주 <span class="legend"><i class="s"></i>매출 <i class="o"></i>수주</span></div>
    <div class="vbars pair">${s.months.map(m => `<div class="vbar" title="${esc(m.month)} 매출 ${m.sales} · 수주 ${m.orders}"><div class="pairs"><i class="s" style="height:${m.sales / max * 100}%"></i><i class="o" style="height:${m.orders / max * 100}%"></i></div><span class="small muted">${+m.month.slice(5)}월</span></div>`).join('')}</div>
    <div class="small bold mt">수주 파이프라인</div>
    <div class="row">${s.pipeline.map(p => `<span class="chip">${esc(p.stage)} ${p.n}건 · ${p.amount.toLocaleString('ko-KR')}</span>`).join('')}</div></section>`;
}

function pjt(p) {
  return `<section class="pane dash-card"><div class="row" style="justify-content:space-between"><h2>PJT</h2><button class="btn tiny" data-act="page" data-id="pjt">PJT수행으로</button></div>
    <div class="kpis">${tile('진행 중', p.open + '건')}${tile('완료', p.closed + '건')}${tile('결재 중 문서', p.approvals + '건', '', p.approvals ? 'warn' : '')}${tile('진행 PJT 예산 소진', p.alloc ? Math.round(p.spent / p.alloc * 100) + '%' : '-', `${kwon(p.spent)} / ${kwon(p.alloc)}`)}</div>
    ${att.phone() ? mlist(p.rows.map(r => [`${esc(r.code)} · ${esc(r.client)}`, `<b>${esc(r.name)}</b> ${r.closed ? '<span class="chip ok">완료</span>' : `<span class="small muted">${esc(r.phase)}</span>`}${r.pending ? ` <span class="chip warn">승인 대기 ${r.pending}</span>` : ''}`,
      `${bar(r.pct, 100, r.pct >= 100 ? 'bad' : r.hot ? 'warn' : '')}예산 소진 ${r.pct}%${r.hot ? ' · 80% 초과 항목' : ''}`, `<button class="btn tiny" data-act="page" data-id="pjt" data-pid="${esc(r.id)}">열기</button>`])) : `<div style="overflow-x:auto" class="mt"><table class="dtbl"><thead><tr><th>프로젝트</th><th>단계·진척</th><th>예산 소진</th><th>승인 대기</th><th></th></tr></thead><tbody>
    ${p.rows.map(r => `<tr><td><b>${esc(r.name)}</b><div class="small muted">${esc(r.code)} · ${esc(r.client)}</div></td>
      <td class="nw">${r.closed ? '<span class="chip ok">완료</span>' : esc(r.phase)}</td>
      <td style="min-width:8rem">${bar(r.pct, 100, r.pct >= 100 ? 'bad' : r.hot ? 'warn' : '')}<span class="small num">${r.pct}%${r.hot ? ' · 80% 초과 항목' : ''}</span></td>
      <td class="num">${r.pending ? `<span class="chip warn">${r.pending}</span>` : '0'}</td>
      <td><button class="btn tiny" data-act="page" data-id="pjt" data-pid="${esc(r.id)}">열기</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">프로젝트가 없습니다.</td></tr>'}
    </tbody></table></div>`}</section>`;
}

function stock(s) {
  return `<section class="pane dash-card"><div class="row" style="justify-content:space-between"><h2>재고 ${demo}</h2>${s.low ? `<span class="chip bad">안전재고 미달 ${s.low}</span>` : ''}</div>
    <table class="dtbl"><thead><tr><th>품목</th><th>현재</th><th>안전재고</th><th></th></tr></thead><tbody>
    ${s.rows.map(r => `<tr class="${r.low ? 'low' : ''}"><td>${esc(r.item)}</td><td class="num">${r.qty}${esc(r.unit)}</td><td class="num">${r.safety}${esc(r.unit)}</td><td>${r.low ? '<span class="chip bad">부족</span>' : '<span class="chip ok">정상</span>'}</td></tr>`).join('')}
    </tbody></table>
    <div class="small bold mt">최근 입출고</div>
    ${s.moves.map(m => `<div class="small"><span class="muted num">${esc(m.date)}</span> ${esc(m.item)} <span class="chip ${m.kind === '입고' ? 'ok' : ''}">${esc(m.kind)} ${m.qty}</span></div>`).join('')}</section>`;
}

export function html() {
  if (!D) return `<div class="wrap">${skel(6, 'card')}</div>`;
  return `<div class="wrap"><div class="row mb2" style="justify-content:space-between"><div><div class="small muted">관리자 전용</div><h1>대시보드</h1></div>
      <div class="row"><span class="small muted">${esc(D.now.slice(0, 16).replace('T', ' '))} 기준 · 근태·PJT 실데이터, 매출/수주·재고는 연동 전 더미</span><button class="btn" data-act="dash-refresh">새로고침</button></div></div>
    <div class="tabs-l1 dash-tabs" role="tablist" aria-label="대시보드 영역">${TABS.map(([k, n]) => `<button class="tab ${tab === k ? 'on' : ''}" role="tab" aria-selected="${tab === k}" data-act="dash-tab" data-id="${k}">${n}${badge(k)}</button>`).join('')}</div>
    <div class="dash">${{ att: () => att.html(D.now), sales: () => salesUi.html(D.now), pjt: () => pjt(D.pjt), stock: () => stockUi.html(D.now) }[tab]()}</div></div>`;
}

/** 탭 옆 숫자: 확인이 필요한 건수(근태 대기·PJT 승인 대기·재고 미달). 더미 영역은 '더미' 표시 */
function badge(k) {
  const n = k === 'att' ? D.attendance.wait + D.attendance.flags + D.attendance.ot_wait
    : k === 'pjt' ? D.pjt.approvals + D.pjt.rows.reduce((a, r) => a + (r.closed ? 0 : r.pending), 0)
      : 0;
  return (n ? `<span class="badge">${n}</span>` : '') + (k === 'sales' || k === 'stock' ? ' <span class="small muted">(더미)</span>' : '');
}

export async function act(a, el) {
  if (a.startsWith('da-')) { att.act(a, el); return false; }
  if (a.startsWith('ds-')) { salesUi.act(a, el); return false; }
  if (a.startsWith('dk-')) { stockUi.act(a, el); return false; }
  if (a === 'dash-tab') { tab = el.dataset.id; return false; }
  if (a === 'dash-refresh') return true;
  return false;
}

export function change(el) { return att.change(el) ? 'rerender' : undefined; }
export function afterRender() { if (tab === 'att') att.afterRender(); }
