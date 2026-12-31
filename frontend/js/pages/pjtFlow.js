/**
 * v5.7c PJT 한 건의 예산 흐름 창: 총예산 → 항목 → 집행/잔여 생키, 항목을 누르면 배정 → 원장 사용 줄 → 잔여 워터폴(또는 월별 보기).
 * PJT수행 [흐름 보기]와 관리자 대시보드 비용 구조에서 같은 창을 연다. 읽기 전용(GET /projects/{pid}, /projects/{pid}/budget-ledger).
 * 권한은 서버가 프로젝트 상세와 같게 판정한다(투입 인력·소유자·전사 관리자). 사용액 계산은 기존과 같다(반납은 빼지 않음).
 */
import { esc } from '../core/util.js';
import { get } from '../core/api.js';
import * as F from '../core/flow.js';

let st = null;          // {pid, d, lg, sel, view}

export async function open(pid) {
  close();
  const back = document.createElement('div');
  back.className = 'dlg-back fl-back';
  back.innerHTML = `<div class="fl-modal card" role="dialog" aria-modal="true" aria-label="예산 흐름"><div class="fl-body"><div class="muted small">불러오는 중…</div></div></div>`;
  document.body.appendChild(back);
  back.addEventListener('click', onClick);
  back.addEventListener('keydown', onKey);
  document.addEventListener('keydown', onEsc, true);
  try {
    const [d, lg] = await Promise.all([get(`/projects/${pid}`), get(`/projects/${pid}/budget-ledger`)]);
    st = { pid, d, lg, sel: null, view: 'wf', back };
  } catch (e) {
    back.querySelector('.fl-body').innerHTML = `<div class="row" style="justify-content:space-between"><b>예산 흐름</b><button class="btn tiny" data-fl="close">닫기</button></div><p class="muted">${esc(e.message || '불러오지 못했습니다.')}</p>`;
    st = { back };
    return;
  }
  paint();
  back.querySelector('[data-fl="close"]')?.focus();
}

export function close() {
  if (!st?.back) { st = null; return; }
  document.removeEventListener('keydown', onEsc, true);
  st.back.remove();
  st = null;
}

const onEsc = e => { if (e.key === 'Escape' && st) { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
function onKey(e) { if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-fl]')) { e.preventDefault(); onClick(e); } }
function onClick(e) {
  if (e.target === st?.back) return close();
  const el = e.target.closest('[data-fl]');
  if (!el) return;
  const a = el.dataset.fl;
  if (a === 'close') return close();
  if (a === 'item') { st.sel = st.sel === el.dataset.id ? null : el.dataset.id; paint(); return; }
  if (a === 'view') { st.view = el.dataset.id; paint(); return; }
}

function paint() {
  const { d, lg } = st, p = d.project;
  const rows = (lg.budget || d.budget).filter(b => b.alloc > 0);     // 없는 항목·배정 0 은 노드를 만들지 않는다
  const total = rows.reduce((a, b) => a + b.alloc, 0);
  const spent = rows.reduce((a, b) => a + b.spent, 0), left = rows.reduce((a, b) => a + Math.max(0, b.left), 0);
  const closedNote = p.closed ? '잔여(완료 정산 반납)' : '잔여';
  const cols = [[{ id: 'total', label: '총예산', value: total, color: '#5b6862' }],
    rows.map(b => ({ id: b.k, label: b.name, value: b.alloc, color: F.ITEM_COLOR[b.k], act: 'item', sub: `소진 ${b.pct}%` })),
    [{ id: 'spent', label: '집행', value: spent, color: '#5b6862' }, { id: 'left', label: closedNote, value: left, color: '#9aa7a1' }]];
  const links = [...rows.map(b => ({ s: 'total', t: b.k, v: b.alloc })),
    ...rows.map(b => ({ s: b.k, t: 'spent', v: Math.min(b.spent, b.alloc) })), ...rows.map(b => ({ s: b.k, t: 'left', v: Math.max(0, b.left) }))];
  const over = rows.filter(b => b.left < 0);
  let h = `<div class="row fl-head"><div><div class="small muted">${esc(p.code)} · 배정액 기준 · 사용은 예산 원장(반납은 빼지 않음)</div><h2 style="margin:.1rem 0">예산 흐름 · ${esc(p.name)}</h2></div>
    <button class="btn tiny" data-fl="close" aria-label="예산 흐름 닫기">닫기</button></div>`;
  h += F.sankey(cols, links, { sel: st.sel, title: `${p.name} 예산 흐름: 총예산 → 항목 → 집행·잔여` });
  if (over.length) h += `<div class="small" style="color:var(--bad)">초과: ${over.map(b => `${esc(b.name)} ${F.won(-b.left)}`).join(', ')}</div>`;
  h += `<div class="small muted mt">항목을 누르면 그 항목의 배정 → 사용 → 잔여 워터폴이 아래에 이어집니다.</div>`;
  h += F.table(rows.map(b => ({ label: b.name, value: b.alloc, sub: `사용 ${F.won(b.spent)} · 잔여 ${F.won(b.left)}`, act: 'item', id: b.k })), total, ['항목', '배정액', '비율']);
  if (st.sel) {
    const b = rows.find(x => x.k === st.sel);
    if (b) h += itemWaterfall(b, p);
  }
  st.back.querySelector('.fl-body').innerHTML = h;
}

function itemWaterfall(b, p) {
  const sp = (st.lg.rows || []).filter(r => r.k === b.k && r.kind === 'spend');
  const ret = (st.lg.rows || []).filter(r => r.k === b.k && r.kind === 'return').reduce((a, r) => a + r.amount, 0);
  const endLabel = b.left < 0 ? '초과' : p.closed ? '잔여(완료 정산 반납)' : '잔여';
  const endSub = p.closed && b.left >= 0 ? `반납 ${F.won(ret || b.left)}` : '';
  const months = {};
  sp.forEach(r => { const m = String(r.t).slice(0, 7); months[m] = (months[m] || 0) + r.amount; });
  const tabs = sp.length ? `<div class="row fl-views" role="tablist">${[['wf', '워터폴'], ['month', '월별']].map(([k, n]) => `<button class="btn tiny${st.view === k ? ' btn-p' : ''}" role="tab" aria-selected="${st.view === k}" data-fl="view" data-id="${k}">${n}</button>`).join('')}</div>` : '';
  let steps;
  if (st.view === 'month' && sp.length) {
    steps = [{ label: '배정', value: b.alloc, type: 'start', color: F.ITEM_COLOR[b.k] },
      ...Object.keys(months).sort().map(m => ({ label: `${m.slice(0, 4)}년 ${+m.slice(5)}월 사용`, value: months[m], type: 'down' })),
      { label: endLabel, value: b.left, type: 'end', sub: endSub }];
  } else {
    steps = [{ label: '배정', value: b.alloc, type: 'start', color: F.ITEM_COLOR[b.k] },
      ...sp.map(r => ({ label: r.reason || '사용', value: r.amount, type: 'down', sub: String(r.t).slice(0, 10) })),
      { label: endLabel, value: b.left, type: 'end', sub: endSub }];
  }
  return `<div class="fl-sub"><div class="row" style="justify-content:space-between"><h3 style="margin:0">${esc(b.name)} · 배정 → 사용 → ${esc(endLabel)}</h3>${tabs}</div>
    ${sp.length ? '' : '<div class="small muted">아직 원장에 잡힌 사용이 없습니다.</div>'}
    ${F.waterfall(steps, { title: `${b.name} 워터폴` })}</div>`;
}
