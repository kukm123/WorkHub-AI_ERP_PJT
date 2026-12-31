/**
 * 안전한 가벼운 마크다운 표시: 모델 답변(코드 블록·굵게·제목·링크)을 HTML 로 바꾼다.
 * - 입력은 먼저 모두 이스케이프하고, http(s) 링크만 만든다(스크립트·이미지·표·원시 HTML 은 지원하지 않음).
 * - ```chart 블록만 예외로, 검색된 숫자 JSON 을 검증한 뒤 SVG 꺾은선으로 그린다.
 * - 스트리밍 중 아직 닫히지 않은 ``` 코드 블록도 그대로 코드로 보여 준다.
 * 구현 시점: Phase 6
 */
import { esc } from './util.js';

const A = (url, text) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`;

function inline(t) {
  return t.split(/(`[^`\n]+`)/).map(seg => {
    if (seg.length > 2 && seg.startsWith('`') && seg.endsWith('`')) return `<code>${esc(seg.slice(1, -1))}</code>`;
    let h = esc(seg);
    const hold = [];
    const put = html => { hold.push(html); return `\u0000${hold.length - 1}\u0000`; };
    h = h.replace(/\[([^\]\n]{1,120})\]\((https?:\/\/[^\s)]+)\)/g, (_, text, url) => put(A(url, text)));            // [글](https://…)
    h = h.replace(/https?:\/\/[^\s<>"]+/g, u => {                                                                    // 맨 주소
      const m = u.match(/^(.*?)([.,;:!?)\]]*)$/);
      return put(A(m[1], m[1])) + m[2];
    });
    h = h.replace(/(^|[^\w./-])(data\.kma\.go\.kr)(\/[^\s<]*)?/g, (all, pre, host, path) => {                       // 스키마 없는 기상자료개방포털
      const rest = (path || '').match(/^(.*?)([.,;:!?)\]]*)$/);
      const href = 'https://' + host + rest[1];
      return pre + put(A(href, host + rest[1])) + rest[2];
    });
    h = h.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
    return h.replace(/\u0000(\d+)\u0000/g, (_, i) => hold[+i]);
  }).join('');
}

function fmt(n) {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

const PALETTE = ['#1f6f5c', '#c4841d', '#a73232', '#2f6f97', '#6b5b95', '#3d7a4a', '#b85c38', '#4c6b8a'];
const nums = a => (Array.isArray(a) ? a : []).filter(n => typeof n === 'number' && Number.isFinite(n));
const labs = (a, n) => (Array.isArray(a) ? a : []).slice(0, n).map(v => String(v ?? '').slice(0, 8));

function chartBox(title, unit, extra, inner, w = 420, h = 200) {
  const t = esc(String(title || '').slice(0, 60));
  const u = esc(String(unit || '').slice(0, 8));
  return `<div class="chart" role="img" aria-label="${t || '차트'}">${t ? `<div class="small bold">${t}${u ? ` (${u})` : ''}</div>` : ''}${extra || ''}
    <svg viewBox="0 0 ${w} ${h}" role="presentation">${inner}</svg></div>`;
}

function pieSvg(data, donut) {
  const y = (Array.isArray(data.y) ? data.y : []).slice(0, 12);
  const x = labs(data.x, y.length);
  const parts = y.map((v, i) => ({ name: x[i] || String(i + 1), v })).filter(p => p.v > 0);
  if (parts.length < 2) return '';
  const sum = parts.reduce((a, p) => a + p.v, 0);
  const cx = 150, cy = 100, r = 78, r0 = donut ? 46 : 0;
  let a = -Math.PI / 2;
  const slices = parts.map((p, i) => {
    const ang = (p.v / sum) * Math.PI * 2;
    const a1 = a + ang;
    const large = ang > Math.PI ? 1 : 0;
    const pt = (rr, th) => [cx + rr * Math.cos(th), cy + rr * Math.sin(th)];
    const [x0, y0] = pt(r, a), [x1, y1] = pt(r, a1);
    let d;
    if (!r0) d = `M ${cx} ${cy} L ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(1)} ${y1.toFixed(1)} Z`;
    else {
      const [ix1, iy1] = pt(r0, a1), [ix0, iy0] = pt(r0, a);
      d = `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(1)} ${y1.toFixed(1)} L ${ix1.toFixed(1)} ${iy1.toFixed(1)} A ${r0} ${r0} 0 ${large} 0 ${ix0.toFixed(1)} ${iy0.toFixed(1)} Z`;
    }
    a = a1;
    return `<path d="${d}" fill="${PALETTE[i % PALETTE.length]}"/>`;
  }).join('');
  const legend = `<div class="small muted">${parts.map((p, i) => `${esc(p.name)} ${fmt(p.v / sum * 100)}%`).join(' · ')}</div>`;
  return chartBox(data.title, data.unit, legend, slices, 300, 200);
}

function pearson(xs, ys) {
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    const a = xs[i] - mx, b = ys[i] - my;
    num += a * b; dx += a * a; dy += b * b;
  }
  if (dx === 0 || dy === 0) return null;
  return { r: num / Math.sqrt(dx * dy), mx, my, slope: num / dx };
}

function scatterSvg(data) {
  const xs = nums(data.x).slice(0, 80);
  const ys = nums(data.y).slice(0, xs.length);
  if (xs.length < 2 || ys.length !== xs.length) return '';
  const fit = pearson(xs, ys);
  const extra = fit ? `<div class="small muted">상관계수 r = ${fmt(fit.r)}</div>` : '';
  let minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  if (minX === maxX) { minX -= 1; maxX += 1; }
  if (minY === maxY) { minY -= 1; maxY += 1; }
  const W = 420, H = 200, L = 40, R = 12, T = 12, B = 28, iw = W - L - R, ih = H - T - B;
  const px = v => L + (v - minX) / (maxX - minX) * iw;
  const py = v => T + (1 - (v - minY) / (maxY - minY)) * ih;
  const dots = xs.map((v, i) => `<circle cx="${px(v).toFixed(1)}" cy="${py(ys[i]).toFixed(1)}" r="3" fill="#1f6f5c"/>`).join('');
  let line = '';
  if (fit) {
    const yAt = x => fit.my + fit.slope * (x - fit.mx);
    line = `<line x1="${px(minX).toFixed(1)}" y1="${py(yAt(minX)).toFixed(1)}" x2="${px(maxX).toFixed(1)}" y2="${py(yAt(maxX)).toFixed(1)}" stroke="#c4841d" stroke-width="1.5"/>`;
  }
  const xn = esc(String(data.xName || 'x').slice(0, 8)), yn = esc(String(data.yName || 'y').slice(0, 8));
  const inner = `<line x1="${L}" y1="${T}" x2="${L}" y2="${T + ih}" stroke="var(--line)"/><line x1="${L}" y1="${T + ih}" x2="${L + iw}" y2="${T + ih}" stroke="var(--line)"/>${line}${dots}
    <text x="${L + iw}" y="${H - 8}" text-anchor="end">${xn}</text><text x="4" y="${T + 8}">${yn}</text>`;
  return chartBox(data.title, data.unit, extra, inner, W, H);
}

function heatSvg(data) {
  const cols = labs(data.x, 12);
  const rows = labs(data.rows, 8);
  const z = Array.isArray(data.z) ? data.z.slice(0, rows.length) : [];
  if (cols.length < 2 || rows.length < 1 || z.length !== rows.length) return '';
  if (!z.every(row => Array.isArray(row) && row.length >= cols.length && cols.every((_, i) => typeof row[i] === 'number' && Number.isFinite(row[i])))) return '';
  const vals = z.flatMap(row => cols.map((_, i) => row[i]));
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (lo === hi) { lo -= 1; hi += 1; }
  const cellW = Math.min(48, 320 / cols.length), cellH = Math.min(28, 140 / rows.length);
  const L = 52, T = 8;
  const cells = rows.map((row, ri) => cols.map((col, ci) => {
    const t = (z[ri][ci] - lo) / (hi - lo);
    const c = [217, 238, 231].map((v, i) => Math.round(v + ([31, 111, 92][i] - v) * t));
    const x = L + ci * cellW, y = T + ri * cellH;
    return `<rect x="${x}" y="${y}" width="${cellW - 2}" height="${cellH - 2}" fill="rgb(${c.join(',')})"/>
      <text x="${x + (cellW - 2) / 2}" y="${y + cellH / 2}" text-anchor="middle" fill="${t > 0.62 ? '#fff' : '#1c2420'}">${fmt(z[ri][ci])}</text>`;
  }).join('')).join('');
  const clabs = cols.map((c, i) => `<text x="${L + i * cellW + cellW / 2}" y="${T + rows.length * cellH + 12}" text-anchor="middle">${esc(c)}</text>`).join('');
  const rlabs = rows.map((r, i) => `<text x="${L - 4}" y="${T + i * cellH + cellH / 2}" text-anchor="end">${esc(r)}</text>`).join('');
  return chartBox(data.title, data.unit, '', cells + clabs + rlabs, L + cols.length * cellW + 8, T + rows.length * cellH + 24);
}

function histSvg(data) {
  const vals = nums(data.y).slice(0, 200);
  if (vals.length < 2) return '';
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const bins = Math.max(4, Math.min(12, Number(data.bins) || 6));
  if (lo === hi) { lo -= 0.5; hi += 0.5; }
  const w = (hi - lo) / bins;
  const counts = Array(bins).fill(0);
  vals.forEach(v => { let i = Math.floor((v - lo) / w); if (i < 0) i = 0; if (i >= bins) i = bins - 1; counts[i]++; });
  return chartSvg(JSON.stringify({
    type: 'bar', title: data.title || '', unit: data.unit || '개',
    x: counts.map((_, i) => fmt(lo + w * (i + 0.5))), y: counts,
  }));
}

/** ```chart JSON → SVG. 숫자·길이가 맞지 않으면 빈 문자열(호출부가 코드로 보여 줌). */
function chartSvg(raw) {
  let data;
  try { data = JSON.parse(raw); } catch { return ''; }
  if (!data || typeof data !== 'object') return '';
  const type = String(data.type || 'line').toLowerCase();
  if (type === 'pie' || type === 'donut') return pieSvg(data, type === 'donut');
  if (type === 'scatter' || type === 'corr') return scatterSvg(data);
  if (type === 'heatmap') return heatSvg(data);
  if (type === 'histogram' || type === 'hist') return histSvg(data);
  if (!Array.isArray(data.x)) return '';
  const x = data.x.slice(0, 24).map(v => String(v ?? '').slice(0, 8));
  let series = Array.isArray(data.series) ? data.series.slice(0, 3).map(s => ({
    name: String(s?.name ?? '').slice(0, 20), y: Array.isArray(s?.y) ? s.y : [],
  })) : (Array.isArray(data.y) ? [{ name: '', y: data.y }] : []);
  series = series.filter(s => s.y.length === x.length && x.length >= 2 && s.y.every(n => typeof n === 'number' && Number.isFinite(n)));
  if (!series.length) return '';
  const bar = String(data.type || '').toLowerCase() === 'bar';
  const ys = series.flatMap(s => s.y);
  const yTop = Math.max(...ys), yBot = Math.min(...ys);
  let min = yBot, max = yTop;
  if (bar && min > 0) min = 0;
  if (bar && max < 0) max = 0;
  if (min === max) { min -= 1; max += 1; }
  const span = (max - min) * (bar ? 0.08 : 0.12);
  if (!(bar && yBot >= 0)) min -= span;
  if (!(bar && yTop <= 0)) max += span;
  const W = 420, H = 188, L = 40, R = 10, T = 12, B = 28;
  const iw = W - L - R, ih = H - T - B;
  const px = i => L + (x.length === 1 ? iw / 2 : (i / (x.length - 1)) * iw);
  const py = v => T + (1 - (v - min) / (max - min)) * ih;
  const colors = ['var(--accent)', 'var(--warn)', 'var(--bad)'];
  const marks = bar ? (() => {
    const slot = iw / x.length, gap = 3;
    const bw = Math.max(6, Math.min(22, (slot * 0.72 - gap * (series.length - 1)) / series.length));
    const base = py(0);
    return series.map((s, si) => s.y.map((v, i) => {
      const cx = L + slot * i + slot / 2 + (si - (series.length - 1) / 2) * (bw + gap);
      const yv = py(v);
      const top = Math.min(yv, base), h = Math.max(1, Math.abs(yv - base));
      return `<rect x="${(cx - bw / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="${colors[si]}" rx="1"/>`;
    }).join('')).join('');
  })() : series.map((s, si) => {
    const pts = s.y.map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`).join(' ');
    const dots = s.y.map((v, i) => `<circle cx="${px(i).toFixed(1)}" cy="${py(v).toFixed(1)}" r="2.6" fill="${colors[si]}"/>`).join('');
    return `<polyline fill="none" stroke="${colors[si]}" stroke-width="2" points="${pts}"/>${dots}`;
  }).join('');
  const step = x.length > 8 ? Math.ceil(x.length / 6) : 1;
  const xlabAt = i => bar ? (L + (iw / x.length) * i + iw / x.length / 2) : px(i);
  const xlabs = x.map((lab, i) => (!bar && i % step && i !== x.length - 1) ? ''
    : `<text x="${xlabAt(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(lab)}</text>`).join('');
  const title = esc(String(data.title || '').slice(0, 60));
  const unit = esc(String(data.unit || '').slice(0, 8));
  const legend = series.some(s => s.name)
    ? `<div class="small muted">${series.map((s, i) => esc(s.name)).join(' · ')}</div>` : '';
  return `<div class="chart" role="img" aria-label="${title || '차트'}">${title ? `<div class="small bold">${title}${unit ? ` (${unit})` : ''}</div>` : ''}${legend}
    <svg viewBox="0 0 ${W} ${H}" role="presentation">
      <line x1="${L}" y1="${T}" x2="${L}" y2="${T + ih}" stroke="var(--line)"/>
      <line x1="${L}" y1="${T + ih}" x2="${L + iw}" y2="${T + ih}" stroke="var(--line)"/>
      ${marks}${xlabs}
      <text x="${L - 4}" y="${(py(yTop) + 4).toFixed(1)}" text-anchor="end">${fmt(yTop)}</text>
      <text x="${L - 4}" y="${(py(yBot) + 4).toFixed(1)}" text-anchor="end">${fmt(yBot)}</text>
    </svg></div>`;
}

/** '1월 -0.5℃, 2월 3.8℃'처럼 한 줄에 월 기온이 둘 이상이면 그 점만으로 꺾은선을 만든다. */
function monthChart(line) {
  const pairs = [...line.matchAll(/(\d{1,2})월(?:은|의|이)?\s*(-?\d+(?:\.\d+)?)\s*(?:℃|°C)/g)];
  if (new Set(pairs.map(m => m[1])).size < 6) return '';   // 여름 석 달처럼 짧은 나열은 비교용 막대 요청을 꺾은선으로 바꾸지 않는다
  const year = (line.match(/20\d{2}/) || [])[0];
  return chartSvg(JSON.stringify({
    title: year ? `${year}년 월평균기온` : '월평균기온',
    unit: '℃',
    x: pairs.map(m => `${m[1]}월`),
    y: pairs.map(m => Number(m[2])),
  }));
}

export function mdHtml(src) {
  const parts = String(src ?? '').split('```');
  let out = '', olN = 0;          // v5.7e 누르면 보내는 번호 = 이 답 안 화면 순서(예전 답처럼 번호가 프로젝트마다 다시 시작해도 그 줄)
  parts.forEach((p, i) => {
    if (i % 2 === 1) {
      const lang = (p.split('\n', 1)[0] || '').trim().toLowerCase();
      const body = p.replace(/^[A-Za-z0-9_+.-]*\n/, '').replace(/\n+$/, '');
      const chart = (lang === 'chart' || lang === 'json' || lang === '') ? chartSvg(body) : '';
      out += chart || `<pre class="mdpre"><code>${esc(body)}</code></pre>`;
      return;
    }
    let t = p;
    if (i > 0) t = t.replace(/^\n/, '');
    if (i < parts.length - 1) t = t.replace(/\n$/, '');
    out += t.split('\n').map(line => {
      const bare = line.trim();
      if (bare.startsWith('{') && bare.endsWith('}')) {
        const chart = chartSvg(bare);
        if (chart) return chart + '\n';
      }
      const months = monthChart(line);
      const h = line.match(/^\s{0,3}#{1,4}\s+(.+)$/);
      const ol = !h && line.match(/^\s{0,3}(\d{1,2})[.)]\s+(.+)$/);           // v5.7c 번호 목록: 누르면 '1번'을 보낸 것과 같다(my.js chat-listpick)
      const ul = !h && !ol && line.match(/^\s{0,3}[-•]\s+(.+)$/);
      const body = h ? `<div class="mdh">${inline(h[1])}</div>`
        : ol ? `<div class="mdli mdol" data-act="chat-listpick" data-n="${++olN}" role="button" tabindex="0" title="${olN}번 고르기"><span class="mdn">${+ol[1]}.</span><span>${inline(ol[2])}</span></div>`
        : ul ? `<div class="mdli"><span class="mdn">•</span><span>${inline(ul[1])}</span></div>`
        : inline(line) + '\n';
      return months ? body + months + '\n' : body;
    }).join('');
  });
  return out.replace(/\n$/, '');
}

/**
 * 문서 보기용 마크다운(업로드 문서 → 서버가 만든 md, v4.49): 제목(#~######)·표(| a | b |)·목록·인용·코드 블록·구분선·문단.
 * mdHtml 과 같이 모두 이스케이프한 뒤 inline 만 적용(원시 HTML·이미지·스크립트 없음). <!-- 주석 --> 은 작은 표시로.
 */
export function docMdHtml(src) {
  const L = String(src ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  const isSep = r => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(r || '');
  let i = 0, para = [];
  const flush = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
  while (i < L.length) {
    const ln = L[i], t = ln.trim();
    if (t.startsWith('```')) {
      flush();
      const buf = [];
      for (i++; i < L.length && !L[i].trim().startsWith('```'); i++) buf.push(L[i]);
      out.push(`<pre class="mdpre"><code>${esc(buf.join('\n'))}</code></pre>`); i++; continue;
    }
    if (!t) { flush(); i++; continue; }
    let m;
    if ((m = t.match(/^<!--\s*(.*?)\s*-->$/))) { flush(); out.push(`<div class="dm-note">${esc(m[1])}</div>`); i++; continue; }
    if ((m = t.match(/^(#{1,6})\s+(.+)$/))) { flush(); const n = Math.min(m[1].length + 1, 6); out.push(`<h${n} class="dm-h">${inline(m[2])}</h${n}>`); i++; continue; }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) { flush(); out.push('<hr>'); i++; continue; }
    if (t.startsWith('|') && isSep(L[i + 1])) {
      flush();
      const head = cells(t);
      const rows = [];
      for (i += 2; i < L.length && L[i].trim().startsWith('|'); i++) rows.push(cells(L[i]));
      out.push(`<div class="dm-tbl"><table><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (/^([-*+]|\d+[.)])\s+/.test(t)) {
      flush();
      const ordered = /^\d/.test(t), items = [];
      for (; i < L.length && /^\s*([-*+]|\d+[.)])\s+/.test(L[i]); i++) items.push(L[i].trim().replace(/^([-*+]|\d+[.)])\s+/, ''));
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map(x => `<li>${inline(x)}</li>`).join('')}</${tag}>`);
      continue;
    }
    if (t.startsWith('>')) {
      flush();
      const buf = [];
      for (; i < L.length && L[i].trim().startsWith('>'); i++) buf.push(L[i].trim().replace(/^>\s?/, ''));
      out.push(`<blockquote>${buf.map(inline).join('<br>')}</blockquote>`);
      continue;
    }
    para.push(t); i++;
  }
  flush();
  return out.join('');
}
