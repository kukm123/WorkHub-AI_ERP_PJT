/**
 * 대시보드 › 재고. 수량은 서버 재고 원장(my AI 입고·불출)이다.
 * 구성: KPI 4개(품목 수·안전재고 미달·이번 달 입고·이번 달 불출) → 안전재고 미달 → 품목 표 → 최근 입출고.
 */
import { esc } from '../core/util.js';
import { phone } from './dashAtt.js';

let view = 'items';
export function reset() { view = 'items'; }

const when = at => String(at || '').slice(0, 16).replace('T', ' ');
const kindName = k => (k === 'in' ? '입고' : '불출');

export function html(data) {
  const d = data || { count: 0, low: 0, month_in: 0, month_out: 0, rows: [], moves: [] };
  const rows = d.rows || [], moves = d.moves || [];
  const low = rows.filter(r => r.low);
  const codes = r => (r.barcodes || []).join(', ');
  const itemTable = phone()
    ? rows.map(r => `<div class="da-card${r.low ? ' low' : ''}"><div class="row"><b>${esc(r.name)}</b>${r.low ? '<span class="chip bad">미달</span>' : ''}</div><div class="small muted">${esc(codes(r))}</div><div class="da-kv"><div><div class="small muted">현재</div><div class="num">${r.qty}${esc(r.unit)}</div></div><div><div class="small muted">안전재고</div><div class="num">${r.safety}${esc(r.unit)}</div></div></div></div>`).join('') || '<div class="muted small">등록된 품목이 없습니다. my AI 재고 [등록]에서 바코드를 넣으세요.</div>'
    : `<div style="overflow-x:auto"><table class="dtbl"><thead><tr><th>품목</th><th>바코드</th><th>단위</th><th class="r">현재</th><th class="r">안전재고</th><th></th></tr></thead><tbody>
      ${rows.map(r => `<tr class="${r.low ? 'low' : ''}"><td><b>${esc(r.name)}</b></td><td class="small num">${esc(codes(r))}</td><td>${esc(r.unit)}</td><td class="r num">${r.qty}</td><td class="r num">${r.safety}</td><td>${r.low ? '<span class="chip bad">미달</span>' : '<span class="chip ok">정상</span>'}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">등록된 품목이 없습니다. my AI 재고 [등록]에서 바코드를 넣으세요.</td></tr>'}
      </tbody></table></div>`;
  const moveTable = phone()
    ? moves.map(m => `<div class="small"><span class="muted num">${esc(when(m.at))}</span> ${esc(m.name)} <span class="chip ${m.kind === 'in' ? 'ok' : ''}">${kindName(m.kind)} ${m.qty}${esc(m.unit)}</span> <span class="muted">${esc(m.by_name || '')}</span></div>`).join('') || '<div class="muted small">입출고가 없습니다.</div>'
    : `<div style="overflow-x:auto"><table class="dtbl"><thead><tr><th>시각</th><th>구분</th><th>품목</th><th class="r">수량</th><th>처리</th></tr></thead><tbody>
      ${moves.map(m => `<tr><td class="num nw">${esc(when(m.at))}</td><td><span class="chip ${m.kind === 'in' ? 'ok' : ''}">${kindName(m.kind)}</span></td><td>${esc(m.name)}</td><td class="r num">${m.qty}${esc(m.unit)}</td><td class="small">${esc(m.by_name || '')}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">입출고가 없습니다.</td></tr>'}
      </tbody></table></div>`;
  return `<div class="ds">
    <section class="pane ds-head"><div><div class="bold" style="font-size:1.1rem">📦 재고 대시보드</div>
      <div class="small muted">my AI에서 바코드로 등록하고 입고·불출한 수량입니다.</div></div></section>
    <div class="ds-kpis">
      <div class="pane da-kpi"><span class="ic">🧾</span><div><div class="v num" style="color:#5b4ad6">${d.count}</div><div class="small muted">관리 품목 (종)</div></div></div>
      <div class="pane da-kpi"><span class="ic">⚠️</span><div><div class="v num" style="color:var(--bad)">${d.low}</div><div class="small muted">안전재고 미달 (종)</div></div></div>
      <div class="pane da-kpi"><span class="ic">📥</span><div><div class="v num" style="color:#1f9d55">${d.month_in}</div><div class="small muted">이번 달 입고 (수량)</div></div></div>
      <div class="pane da-kpi"><span class="ic">📤</span><div><div class="v num" style="color:#d9771f">${d.month_out}</div><div class="small muted">이번 달 불출 (수량)</div></div></div></div>
    <section class="pane"><b>⚠️ 안전재고 미달</b><div class="mt">
      ${low.map(r => `<div class="ds-pipe"><div class="row" style="justify-content:space-between"><span class="small">${esc(r.name)}</span><b class="small num" style="color:var(--bad)">${r.qty} / ${r.safety}${esc(r.unit)}</b></div>
        <div class="dbar"><i style="width:${Math.min(100, r.safety ? r.qty / r.safety * 100 : 0)}%;background:${r.safety && r.qty / r.safety < 0.5 ? 'var(--bad)' : '#f0a01e'}"></i></div></div>`).join('') || '<div class="small muted">미달 품목이 없습니다.</div>'}
    </div></section>
    <section class="pane"><div class="row"><b>📄 상세</b>
      <div class="tabs-l3" style="margin:0">${[['items', '품목 현황'], ['moves', '입출고 내역']].map(([k, nm]) => `<button class="tab ${view === k ? 'on' : ''}" data-act="dk-view" data-id="${k}">${nm}</button>`).join('')}</div></div>
      <div class="mt">${view === 'items' ? itemTable : moveTable}</div></section></div>`;
}

export function act(a, el) {
  if (a === 'dk-view') { view = el.dataset.id; return true; }
  return false;
}
