/**
 * v5.7c 비용 구조 그림: 생키(SVG)·워터폴(가로 막대)·표 보기. 라이브러리 없이 직접 그린다.
 * - 금액은 원 단위 쉼표(480,000,000원). 이름은 항상 글자로 붙여 색만으로 구분하지 않는다.
 * - 누를 수 있는 노드·막대는 data-<key>(기본 data-fl)·data-id 를 단다(부르는 쪽이 클릭을 처리). 고른 것은 .sel.
 */
import { esc } from './util.js';

export const won = n => `${Math.round(Number(n) || 0).toLocaleString('ko-KR')}원`;
export const pct = (v, t) => (t ? `${(Math.round(v / t * 1000) / 10).toLocaleString('ko-KR')}%` : '-');
// 항목 색(고정 순서: 인건비·외주비·재료/장비비·기타비용·제경비). 상태색(빨강)은 쓰지 않는다
export const ITEM_COLOR = { labor: '#1f6f5c', out: '#c4841d', mat: '#2f6f97', etc: '#6b5b95', ovh: '#b85c38' };
export const SERIES = ['#1f6f5c', '#c4841d', '#2f6f97', '#6b5b95', '#b85c38', '#3d7a4a', '#4c6b8a', '#8a6d3b'];
const NEUTRAL = '#7b8a84';

/**
 * cols: [[{id, label, value, color?, act?, sub?}]] (왼쪽 → 오른쪽), links: [{s, t, v}] (노드 id).
 * opt: {sel, key='fl', title}
 */
export function sankey(cols, links, opt = {}) {
  const key = opt.key || 'fl';
  const nodes = {};
  cols.forEach((c, ci) => c.forEach(n => { nodes[n.id] = { ...n, ci }; }));
  const nmax = Math.max(...cols.map(c => c.length));
  const W = 760, padL = 170, padR = 190, nodeW = 14, padT = 12, gap = nmax > 6 ? 18 : 22;
  const H = Math.max(200, nmax * 34 + padT * 2);
  const colX = ci => (cols.length === 1 ? padL : padL + ci * (W - padL - padR - nodeW) / (cols.length - 1));
  const tot = c => c.reduce((a, n) => a + Math.max(0, n.value), 0);
  const k = Math.min(...cols.map(c => (H - padT * 2 - gap * (c.length - 1)) / Math.max(1, tot(c))));
  cols.forEach((c, ci) => {
    const used = c.reduce((a, n) => a + Math.max(3, n.value * k), 0) + gap * (c.length - 1);
    let y = padT + Math.max(0, (H - padT * 2 - used) / 2);
    c.forEach(n => { const o = nodes[n.id]; o.x = colX(ci); o.y = y; o.h = Math.max(3, n.value * k); o.out = 0; o.in = 0; y += o.h + gap; });
  });
  const sel = opt.sel;
  const band = links.filter(l => nodes[l.s] && nodes[l.t] && l.v > 0).map(l => {
    const a = nodes[l.s], b = nodes[l.t], w = Math.max(1, l.v * k);
    const x1 = a.x + nodeW, x2 = b.x, xm = (x1 + x2) / 2;
    const y1 = a.y + a.out, y2 = b.y + b.in;
    a.out += w; b.in += w;
    const color = (a.ci === 0 ? b.color : a.color) || NEUTRAL;          // 첫 열에서 나가는 흐름은 받는 쪽 색, 그 뒤는 보내는 항목 색
    const on = sel && (sel === l.s || sel === l.t);
    return `<path class="fl-link${on ? ' on' : ''}" d="M${x1},${y1} C${xm},${y1} ${xm},${y2} ${x2},${y2} L${x2},${y2 + w} C${xm},${y2 + w} ${xm},${y1 + w} ${x1},${y1 + w} Z" fill="${color}"><title>${esc(a.label)} → ${esc(b.label)} ${won(l.v)}</title></path>`;
  }).join('');
  const last = cols.length - 1;
  const rects = Object.values(nodes).map(n => {
    const cy = n.y + n.h / 2, two = n.h >= 26 || nmax <= 4;
    const right = n.ci !== 0, tx = right ? n.x + nodeW + 6 : n.x - 6, anchor = right ? 'start' : 'end';
    const name = `<tspan class="fl-n">${esc(n.label)}</tspan>`, amt = `<tspan class="fl-a">${won(n.value)}${n.sub ? ' · ' + esc(n.sub) : ''}</tspan>`;
    const label = two
      ? `<text x="${tx}" y="${cy - 3}" text-anchor="${anchor}">${name}</text><text x="${tx}" y="${cy + 11}" text-anchor="${anchor}">${amt}</text>`
      : `<text x="${tx}" y="${cy + 4}" text-anchor="${anchor}">${name} ${amt}</text>`;
    const click = n.act ? ` data-${key}="${esc(n.act)}" data-id="${esc(n.id)}" role="button" tabindex="0"` : '';
    return `<g class="fl-node${n.act ? ' act' : ''}${sel === n.id ? ' sel' : ''}${n.ci === last ? ' last' : ''}"${click}><title>${esc(n.label)} ${won(n.value)}${n.sub ? ' · ' + esc(n.sub) : ''}</title>
      <rect x="${n.x}" y="${n.y}" width="${nodeW}" height="${n.h}" rx="3" fill="${n.color || NEUTRAL}"/>${label}</g>`;
  }).join('');
  return `<div class="flow-scroll"><svg class="flow-svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(opt.title || '비용 흐름')}">${band}${rects}</svg></div>`;
}

/**
 * 워터폴(가로): steps [{label, value, type: 'start'|'down'|'up'|'end', sub?, act?, id?, color?}].
 * start: 0→value, down: 앞 누계에서 빼기, up: 앞 누계에 더하기(구성 막대), end: 0→value(음수면 '초과').
 */
export function waterfall(steps, opt = {}) {
  const key = opt.key || 'fl';
  let cur = 0;
  const spans = steps.map(s => {
    let a, b;
    if (s.type === 'start' || s.type === 'end') { a = Math.min(0, s.value); b = Math.max(0, s.value); cur = s.value; }
    else if (s.type === 'down') { a = cur - s.value; b = cur; cur = a; }
    else { a = cur; b = cur + s.value; cur = b; }
    return { ...s, a, b };
  });
  const lo = Math.min(0, ...spans.map(s => s.a)), hi = Math.max(1, ...spans.map(s => s.b)), span = hi - lo || 1;
  const pos = v => ((v - lo) / span * 100).toFixed(2);
  return `<div class="wf" role="list" aria-label="${esc(opt.title || '워터폴')}">${spans.map(s => {
    const tone = s.type === 'down' ? 'down' : s.type === 'end' ? (s.value < 0 ? 'over' : 'end') : s.type === 'start' ? 'start' : 'up';
    const click = s.act ? ` data-${key}="${esc(s.act)}" data-id="${esc(s.id)}" role="button" tabindex="0"` : ' role="listitem"';
    const sign = s.type === 'down' ? '−' : s.type === 'up' ? '+' : '';
    return `<div class="wf-row ${tone}${s.act ? ' act' : ''}${opt.sel && opt.sel === s.id ? ' sel' : ''}"${click}>
      <span class="wf-l"><span class="wf-name">${esc(s.label)}</span>${s.sub ? `<span class="wf-sub">${esc(s.sub)}</span>` : ''}</span>
      <span class="wf-track"><i style="left:${pos(s.a)}%;width:${Math.max(0.4, (s.b - s.a) / span * 100).toFixed(2)}%${s.color ? `;background:${s.color}` : ''}"></i>${lo < 0 ? `<b class="wf-zero" style="left:${pos(0)}%"></b>` : ''}</span>
      <span class="wf-v num">${sign}${won(Math.abs(s.value))}</span></div>`;
  }).join('')}</div>`;
}

/** 표 보기(접근성·인쇄·좁은 화면): rows [{label, value, sub?, act?, id?}], total 로 비율 */
export function table(rows, total, head = ['항목', '금액', '비율'], opt = {}) {
  const key = opt.key || 'fl';
  return `<div class="fl-tbl"><table class="dtbl"><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr${r.act ? ` class="act" data-${key}="${esc(r.act)}" data-id="${esc(r.id)}" role="button" tabindex="0"` : ''}>
    <td>${esc(r.label)}${r.sub ? ` <span class="small muted">${esc(r.sub)}</span>` : ''}</td><td class="num">${won(r.value)}</td><td class="num">${pct(r.value, total)}</td></tr>`).join('')}
    <tr class="fl-sum"><td>합계</td><td class="num">${won(total)}</td><td class="num">${total ? '100%' : '-'}</td></tr></tbody></table></div>`;
}
