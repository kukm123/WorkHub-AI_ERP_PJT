/**
 * 관리자 대시보드(전사 관리자·소유자만, 상단 '설정' 앞): 탭 [근태] [매입/매출] [매출/수주] [PJT] [재고]. 탭 옆 숫자는 확인이 필요한 건수.
 * 근태·PJT·재고는 실제 데이터, 매출/수주는 연동 전 더미(화면에 '더미' 표시). 숫자는 서버 GET /admin/dashboard.
 * 구현 시점: 계획 외(관리 대시보드 1차)
 */
import { esc, skel } from '../core/util.js';
import { get } from '../core/api.js';
import { won } from '../modal/approval-doc.js';
import * as att from './dashAtt.js';
import { mlist } from './dashSales.js';
import * as salesUi from './dashSales.js';
import { S, isGlobalAdmin } from '../core/state.js';
import * as tax from './dashTax.js';
import * as stockUi from './dashStock.js';
import * as F from '../core/flow.js';
import * as pjtFlow from './pjtFlow.js';

const TABS = [['att', '근태'], ['tax', '매입/매출'], ['sales', '매출/수주'], ['pjt', 'PJT'], ['stock', '재고']];
let D = null, tab = 'att';
let CF = { year: '', d: null, item: null, dept: null, person: null };       // v5.7c 비용 구조(생키·워터폴)
export function reset() { D = null; tab = 'att'; CF = { year: '', d: null, item: null, dept: null, person: null }; att.reset(); salesUi.reset(); stockUi.reset(); tax.reset(); }
async function loadCF(year) { CF = { year, d: await get(`/admin/dashboard/cost-flow?year=${encodeURIComponent(year || '')}`), item: null, dept: null, person: null }; CF.year = CF.d.year; }
const full = () => isGlobalAdmin(S.user);      // 매입·매출 담당자(일반 직원)는 매입/매출 탭만 본다
const tabs = () => (full() ? TABS : TABS.filter(t => t[0] === 'tax'));
export async function load() {
  if (!full()) tab = 'tax';
  const [d] = await Promise.all([full() ? get('/admin/dashboard') : null, tab === 'tax' ? tax.load() : null, full() ? loadCF(CF.year).catch(() => { CF.d = null; }) : null]);
  D = d;
}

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

/** v5.7c 비용 구조: 연간 항목 생키 → 항목별 프로젝트 구성, 부서별 인건비 생키 → 사람 → 프로젝트, 부서→사람 생키. 매출이 없어 이익은 없다 */
function costFlow() {
  const c = CF.d;
  if (!c) return '';
  const y = +c.year;
  const nav = `<div class="row" style="gap:.3rem"><button class="btn tiny" data-act="cf-year" data-id="${y - 1}" aria-label="이전 해">‹ ${y - 1}</button><b class="num">${y}년</b><button class="btn tiny" data-act="cf-year" data-id="${y + 1}" aria-label="다음 해">${y + 1} ›</button></div>`;
  let h = `<section class="pane dash-card cf"><div class="row" style="justify-content:space-between"><h2>비용 구조</h2>${nav}</div>
    <div class="small muted">프로젝트 매출이 없어 이익은 계산하지 않습니다. 매출/수주 더미·홈택스 매출은 쓰지 않습니다.</div>`;
  if (!c.items.length) return h + `<p class="muted">${y}년에 착수한 프로젝트가 없습니다.</p></section>`;
  const sel = CF.item;
  h += `<h3 class="cf-h">연간 프로젝트 비용 <span class="small muted">${esc(c.basis)}</span></h3>`;
  h += F.sankey([[{ id: 'y', label: `${y}년 프로젝트 비용`, value: c.total, color: '#5b6862' }],
    c.items.map(i => ({ id: 'i:' + i.k, label: i.name, value: i.alloc, color: F.ITEM_COLOR[i.k], act: 'cf-item', sub: F.pct(i.alloc, c.total) }))],
    c.items.map(i => ({ s: 'y', t: 'i:' + i.k, v: i.alloc })), { key: 'act', sel, title: `${y}년 프로젝트 비용 구성` });
  h += `<div class="cf-two">${F.table(c.items.map(i => ({ label: i.name, value: i.alloc, act: 'cf-item', id: 'i:' + i.k })), c.total, ['항목', '배정액', '비율'], { key: 'act' })}
    ${F.table(c.projects.map(p => ({ label: `${p.code} ${p.name}`, value: p.alloc, sub: p.closed ? '완료' : '진행', act: 'cf-pjt', id: p.id })), c.total, ['프로젝트(누르면 예산 흐름)', '배정액', '비율'], { key: 'act' })}</div>`;
  const it = sel && c.items.find(i => 'i:' + i.k === sel);
  if (it) h += `<div class="fl-sub"><h3 style="margin:0">${esc(it.name)} · 프로젝트별 배정액 <span class="small muted">막대를 누르면 그 프로젝트의 예산 흐름</span></h3>
    ${F.waterfall([...it.projects.map(p => ({ label: `${p.code} ${p.name}`, value: p.alloc, type: 'up', act: 'cf-pjt', id: p.id, color: F.ITEM_COLOR[it.k] })), { label: '합계', value: it.alloc, type: 'end' }], { key: 'act', title: `${it.name} 프로젝트별 구성` })}</div>`;
  // 부서별·사람별 계획 인건비
  h += `<h3 class="cf-h">부서별 투입 인력 인건비 <span class="small muted">${esc(c.labor_basis)} · 부서 = 사람의 현재 소속</span></h3>`;
  if (!c.depts.length) return h + '<p class="muted">투입 인력이 없습니다.</p></section>';
  const dcol = name => F.SERIES[c.depts.findIndex(d => d.name === name) % F.SERIES.length];
  h += F.sankey([[{ id: 'L', label: `${y}년 투입 인력 인건비`, value: c.labor_total, color: '#5b6862' }],
    c.depts.map(d => ({ id: 'd:' + d.name, label: d.name, value: d.cost, color: dcol(d.name), act: 'cf-dept', sub: `${d.people.length}명` }))],
    c.depts.map(d => ({ s: 'L', t: 'd:' + d.name, v: d.cost })), { key: 'act', sel: CF.dept, title: `${y}년 부서별 인건비` });
  const dept = CF.dept && c.depts.find(d => 'd:' + d.name === CF.dept);
  if (dept) {
    const ps = c.people.filter(p => p.dept === dept.name);
    h += `<div class="fl-sub"><h3 style="margin:0">${esc(dept.name)} · 사람별 인건비 <span class="small muted">사람을 누르면 프로젝트별 인건비</span></h3>
      ${F.waterfall([...ps.map(p => ({ label: p.name, value: p.cost, type: 'up', act: 'cf-person', id: p.uid, color: dcol(dept.name) })), { label: '합계', value: dept.cost, type: 'end' }], { key: 'act', sel: CF.person, title: `${dept.name} 사람별 인건비` })}</div>`;
  }
  const pe = CF.person && c.people.find(p => p.uid === CF.person);
  if (pe) h += `<div class="fl-sub"><h3 style="margin:0">${esc(pe.name)} · 프로젝트별 인건비 <span class="small muted">${esc(pe.dept)}</span></h3>
    ${F.waterfall([...pe.projects.map(p => ({ label: `${p.code} ${p.name}`, sub: p.role, value: p.cost, type: 'up', act: 'cf-pjt', id: p.id })), { label: '합계', value: pe.cost, type: 'end' }], { key: 'act', title: `${pe.name} 프로젝트별 인건비` })}</div>`;
  h += `<h3 class="cf-h">사람별 인건비 <span class="small muted">부서 → 사람 · 한 사람이 여러 프로젝트면 합침</span></h3>`;
  h += F.sankey([c.depts.map(d => ({ id: 'd:' + d.name, label: d.name, value: d.cost, color: dcol(d.name), act: 'cf-dept' })),
    c.people.map(p => ({ id: 'p:' + p.uid, label: p.name, value: p.cost, color: dcol(p.dept), act: 'cf-person' }))],
    c.people.map(p => ({ s: 'd:' + p.dept, t: 'p:' + p.uid, v: p.cost })), { key: 'act', sel: CF.person ? 'p:' + CF.person : CF.dept, title: `${y}년 부서→사람 인건비` });
  h += F.table(c.people.map(p => ({ label: p.name, sub: p.dept, value: p.cost, act: 'cf-person', id: 'p:' + p.uid })), c.labor_total, ['사람', '계획 인건비', '비율'], { key: 'act' });
  return h + '</section>';
}

function pjt(p) {
  return costFlow() + `<section class="pane dash-card"><div class="row" style="justify-content:space-between"><h2>PJT</h2><button class="btn tiny" data-act="page" data-id="pjt">PJT수행으로</button></div>
    <div class="kpis">${tile('진행 중', p.open + '건')}${tile('완료', p.closed + '건')}${tile('결재 중 문서', p.approvals + '건', '', p.approvals ? 'warn' : '')}${tile('진행 PJT 예산 소진', p.alloc ? Math.round(p.spent / p.alloc * 100) + '%' : '-', `${won(p.spent)} / ${won(p.alloc)}`)}</div>
    ${att.phone() ? mlist(p.rows.map(r => [`${esc(r.code)} · ${esc(r.client)}`, `<b>${esc(r.name)}</b> ${r.closed ? '<span class="chip ok">완료</span>' : `<span class="small muted">${esc(r.phase)}</span>`}${r.pending ? ` <span class="chip warn">승인 대기 ${r.pending}</span>` : ''}`,
      `${bar(r.pct, 100, r.pct >= 100 ? 'bad' : r.hot ? 'warn' : '')}예산 소진 ${r.pct}%${r.hot ? ' · 80% 초과 항목' : ''}`, `<button class="btn tiny" data-act="page" data-id="pjt" data-pid="${esc(r.id)}">열기</button>`])) : `<div style="overflow-x:auto" class="mt"><table class="dtbl"><thead><tr><th>프로젝트</th><th>단계·진척</th><th>예산 소진</th><th>승인 대기</th><th></th></tr></thead><tbody>
    ${p.rows.map(r => `<tr><td><b>${esc(r.name)}</b><div class="small muted">${esc(r.code)} · ${esc(r.client)}</div></td>
      <td class="nw">${r.closed ? '<span class="chip ok">완료</span>' : esc(r.phase)}</td>
      <td style="min-width:8rem">${bar(r.pct, 100, r.pct >= 100 ? 'bad' : r.hot ? 'warn' : '')}<span class="small num">${r.pct}%${r.hot ? ' · 80% 초과 항목' : ''}</span></td>
      <td class="num">${r.pending ? `<span class="chip warn">${r.pending}</span>` : '0'}</td>
      <td><button class="btn tiny" data-act="page" data-id="pjt" data-pid="${esc(r.id)}">열기</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">프로젝트가 없습니다.</td></tr>'}
    </tbody></table></div>`}</section>`;
}

export function html() {
  if (!D && full()) return `<div class="wrap">${skel(6, 'card')}</div>`;
  return `<div class="wrap"><div class="row mb2" style="justify-content:space-between"><div><div class="small muted">${full() ? '관리자 전용' : '매입·매출 담당자'}</div><h1>대시보드</h1></div>
      <div class="row"><span class="small muted">${full() ? `${esc(D.now.slice(0, 16).replace('T', ' '))} 기준 · 매출/수주는 연동 전 더미, 나머지는 실데이터` : ''}</span><button class="btn" data-act="dash-refresh">새로고침</button></div></div>
    <div class="tabs-l1 dash-tabs" role="tablist" aria-label="대시보드 영역">${tabs().map(([k, n]) => `<button class="tab ${tab === k ? 'on' : ''}" role="tab" aria-selected="${tab === k}" data-act="dash-tab" data-id="${k}">${n}${badge(k)}</button>`).join('')}</div>
    <div class="dash">${{ att: () => att.html(D.now), tax: () => tax.html(), sales: () => salesUi.html(D.now), pjt: () => pjt(D.pjt), stock: () => stockUi.html(D.stock) }[tab]()}</div></div>`;
}

/** 탭 옆 숫자: 확인이 필요한 건수(근태 대기·PJT 승인 대기·재고 미달). 더미 영역은 '더미' 표시 */
function badge(k) {
  if (!D) return '';
  const n = k === 'att' ? D.attendance.wait + D.attendance.flags + D.attendance.ot_wait
    : k === 'pjt' ? D.pjt.approvals + D.pjt.rows.reduce((a, r) => a + (r.closed ? 0 : r.pending), 0)
      : k === 'stock' ? (D.stock?.low || 0)
        : 0;
  return (n ? `<span class="badge">${n}</span>` : '') + (k === 'sales' ? ' <span class="small muted">(더미)</span>' : '');
}

export async function act(a, el) {
  if (a.startsWith('da-')) { att.act(a, el); return false; }
  if (a.startsWith('ds-')) { salesUi.act(a, el); return false; }
  if (a.startsWith('dk-')) { stockUi.act(a, el); return false; }
  if (a.startsWith('tx-')) { await tax.act(a, el); return false; }
  if (a === 'cf-year') { await loadCF(el.dataset.id); return false; }
  if (a === 'cf-item') { CF.item = CF.item === el.dataset.id ? null : el.dataset.id; return false; }
  if (a === 'cf-dept') { CF.dept = CF.dept === el.dataset.id ? null : el.dataset.id; CF.person = null; return false; }
  if (a === 'cf-person') {
    const uid = el.dataset.id.replace(/^p:/, ''), p = CF.d?.people.find(x => x.uid === uid);
    CF.person = CF.person === uid ? null : uid;
    if (p && CF.person) CF.dept = 'd:' + p.dept;
    return false;
  }
  if (a === 'cf-pjt') { pjtFlow.open(el.dataset.id); return 'keep'; }
  if (a === 'dash-tab') { tab = el.dataset.id; if (tab === 'tax') await tax.load(); return false; }
  if (a === 'dash-refresh') return true;
  return false;
}

export function change(el) { return tab === 'tax' ? tax.change(el) : att.change(el) ? 'rerender' : undefined; }
export function afterRender() { if (tab === 'att') att.afterRender(); }
