/**
 * 대시보드 › 근태 (화면 구성용 UI/UX 목업 — 데이터는 더미).
 * 구성: 필터(근무유형 내근직/외근 간주직 · 직급 · 월 이동 · 월간 결산) → KPI 3개 → AI 근태 분석 요약
 *       → 차트 2개(개인별 총 근무시간 / 보상휴가 적립·소진·잔여) → 직원별 근무 상세 표 → GPS 출퇴근 지도 + 당일 기록 목록.
 * 더미는 월·날짜를 씨앗으로 한 고정 난수라 같은 달은 늘 같은 값이 나온다. 실데이터 연결 시 data()·gps() 두 함수만 서버 집계로 바꾼다.
 * 구현 시점: 계획 외(관리 대시보드 1차 UI)
 */
import { esc } from '../core/util.js';
import { toast } from '../core/toast.js';
import { ATTR, OSM, loadLeaflet } from '../core/mapPicker.js';

const RANKS = ['임원', '수석', '책임', '선임', '인턴/사원'];
const ORG_TONE = { 운영본부: 'a', 전략사업본부: 'b', TECH본부: 'c' };
const COLORS = ['#3b6fe0', '#e04848', '#1f9d6b', '#e0a020', '#8a5cd6', '#e0508a'];
const HQ = [37.5348, 126.9023];
// 더미 직원(가상 인물). 실데이터 연결 시 users 로 바뀐다.
const PEOPLE = [
  ['운영본부', '강하연', '책임', 'in'], ['운영본부', '김나율', '선임', 'in'], ['운영본부', '백지후', '수석', 'in'], ['운영본부', '오세라', '인턴/사원', 'in'],
  ['운영본부', '오지안', '책임', 'in'], ['운영본부', '황예린', '임원', 'in'], ['운영본부', '문시우', '선임', 'in'], ['전략사업본부', '김도현', '책임', 'in'],
  ['전략사업본부', '이서빈', '선임', 'in'], ['전략사업본부', '천승현', '수석', 'in'], ['전략사업본부', '박준서', '인턴/사원', 'in'], ['TECH본부', '김태희', '책임', 'in'],
  ['전략사업본부', '주정우', '선임', 'field'], ['전략사업본부', '함지철', '책임', 'field'], ['TECH본부', '류하람', '선임', 'field'], ['운영본부', '신동욱', '인턴/사원', 'field'],
];

let type = 'in', ranks = new Set(RANKS), month = null, day = null, focus = null, map = null;
export function reset() { type = 'in'; ranks = new Set(RANKS); month = null; day = null; focus = null; }

function rng(seedStr) {        // 고정 난수(mulberry32)
  let h = 1779033703;
  for (const c of seedStr) h = Math.imul(h ^ c.charCodeAt(0), 3432918353), h = (h << 13) | (h >>> 19);
  return () => { h = (h + 0x6D2B79F5) | 0; let t = Math.imul(h ^ (h >>> 15), 1 | h); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const r1 = n => Math.round(n * 10) / 10;
const workdays = ym => { const [y, m] = ym.split('-').map(Number), last = new Date(y, m, 0).getDate(); let n = 0; for (let d = 1; d <= last; d++) { const w = new Date(y, m - 1, d).getDay(); if (w && w < 6) n++; } return n; };
const shiftMonth = (ym, k) => { let [y, m] = ym.split('-').map(Number); m += k; while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; } return `${y}-${String(m).padStart(2, '0')}`; };
const shiftDay = (d, k) => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + k); return x.toISOString().slice(0, 10); };

/** 월별 직원 근무 집계(더미) */
function data(ym) {
  const wd = workdays(ym);
  return PEOPLE.map(([org, name, rank, kind], i) => {
    const r = rng(ym + name);
    const days = Math.max(2, Math.round(wd * (0.55 + r() * 0.45)));
    const ot = r1(r() < 0.25 ? 15 + r() * 30 : r() * 14);
    const work = r1(days * (6.2 + r() * 1.6) + ot * 0.4);
    const acc = r1(ot * 1.5), used = r1(r() * acc * 0.9), prev = r1(r() * 20 - 4);
    return { i, org, name, rank, kind, days, work, avg: r1(work / Math.max(days, 1)), field: kind === 'field' ? Math.round(days * (0.6 + r() * 0.4)) : Math.round(r() * 3),
      ot, acc, used, balance: r1(prev + acc - used), leave: Math.round(r() * 4), compLeave: Math.round(r() * 3), late: r() < 0.15 ? 2 + Math.round(r() * 2) : Math.round(r() * 1.2),
      weekMax: r1(40 + ot / 4.3 + r() * 6) };
  });
}

/** 날짜별 GPS 기록(더미): 본사 근처 좌표, 사람별 1~2건 */
function gps(d, rows) {
  return rows.map(p => {
    const r = rng(d + p.name), n = r() < 0.15 ? 2 : 1, near = p.kind === 'field' ? 0.02 : 0.0015;
    const pts = Array.from({ length: n }, (_, k) => ({ lat: HQ[0] + (r() - 0.5) * near * 2, lng: HQ[1] + (r() - 0.5) * near * 2, t: k ? '18:0' + Math.floor(r() * 9) : `0${8 + Math.floor(r() * 2)}:${String(Math.floor(r() * 60)).padStart(2, '0')}` }));
    return { ...p, color: COLORS[p.i % COLORS.length], pts };
  }).filter((_, k) => rng(d + k)() > 0.12);
}

const filtered = rows => rows.filter(p => p.kind === type && ranks.has(p.rank));

// 휴대폰(좁은 화면): 막대가 많은 세로 차트·13칸 표는 글자가 읽히지 않으므로 가로 막대 목록·카드로 바꿔 그린다
const PHONE = '(max-width:560px)';
export const phone = () => globalThis.matchMedia?.(PHONE).matches;
let phoneWatch = false;
function watchPhone() {          // 화면 폭이 휴대폰 경계를 넘나들면 다시 그린다(가로·세로 회전)
  if (phoneWatch || !globalThis.matchMedia) return;
  phoneWatch = true;
  matchMedia(PHONE).addEventListener?.('change', () => globalThis.dispatchEvent(new Event('wh:render')));
}

/** 가로 막대 목록: 이름 | 막대(기준선 표시) | 값 */
function barList(rows, ref) {
  const max = Math.max(ref * 1.1, ...rows.map(r => r.work), 1);
  return `<div class="hbars" role="list" aria-label="개인별 총 근무시간"><div class="small muted mb">점선 = 소정 ${ref}h</div>
    ${rows.map(r => `<div class="hb" role="listitem"><span class="hb-n">${esc(r.name)}</span><span class="hb-t"><i class="b1" style="width:${r.work / max * 100}%"></i><b class="hb-ref" style="left:${ref / max * 100}%"></b></span><span class="hb-v num">${r.work}h</span></div>`).join('')}</div>`;
}
function compList(rows) {
  const max = Math.max(10, ...rows.flatMap(r => [r.acc, r.used])) * 1.05;
  return `<div class="hbars" role="list" aria-label="보상휴가 적립·소진·잔여"><div class="small muted mb"><i class="lgd g"></i>당월 적립 <i class="lgd o"></i>당월 소진 · 오른쪽 숫자 = 순잔여</div>
    ${rows.map(r => `<div class="hb" role="listitem"><span class="hb-n">${esc(r.name)}</span><span class="hb-t two"><i class="g" style="width:${r.acc / max * 100}%"></i><i class="o" style="width:${r.used / max * 100}%"></i></span><span class="hb-v num ${r.balance >= 30 ? 'hot' : ''}">${r.balance}h</span></div>`).join('')}</div>`;
}

// ---------- 차트(SVG, 외부 라이브러리 없음) ----------
function barChart(rows, ref) {
  const W = 760, H = 240, P = { l: 40, r: 10, t: 14, b: 34 }, max = Math.max(ref * 1.1, ...rows.map(r => r.work), 1);
  const bw = (W - P.l - P.r) / Math.max(rows.length, 1), y = v => P.t + (H - P.t - P.b) * (1 - v / max);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => Math.round(max * f / 10) * 10);
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="개인별 총 근무시간">
    ${ticks.map(v => `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${P.l - 6}" y="${y(v) + 4}" class="ax" text-anchor="end">${v}</text>`).join('')}
    ${rows.map((r, k) => `<g><title>${esc(r.name)} ${r.work}h</title><rect x="${P.l + k * bw + bw * 0.15}" y="${y(r.work)}" width="${bw * 0.7}" height="${H - P.b - y(r.work)}" rx="3" class="b1"/>
      <text x="${P.l + k * bw + bw / 2}" y="${H - P.b + 16}" class="ax" text-anchor="middle">${esc(r.name)}</text></g>`).join('')}
    <line x1="${P.l}" x2="${W - P.r}" y1="${y(ref)}" y2="${y(ref)}" class="ref"/><text x="${W - P.r}" y="${y(ref) - 4}" class="ax ref-t" text-anchor="end">소정 ${ref}h</text></svg>`;
}
function compChart(rows) {
  const W = 760, H = 240, P = { l: 34, r: 10, t: 30, b: 34 };
  const max = Math.max(10, ...rows.flatMap(r => [r.acc, r.used, Math.abs(r.balance)])) * 1.1;
  const bw = (W - P.l - P.r) / Math.max(rows.length, 1), y = v => P.t + (H - P.t - P.b) * (1 - Math.max(0, v) / max);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => Math.round(max * f));
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="보상휴가 적립·소진·잔여">
    <g class="lg"><rect x="${W - 410}" y="6" width="10" height="10" class="refbox"/><text x="${W - 396}" y="15">기준(8h)</text>
      <circle cx="${W - 330}" cy="11" r="5" class="dot"/><text x="${W - 322}" y="15">순잔여</text><rect x="${W - 265}" y="6" width="10" height="10" class="g"/><text x="${W - 251}" y="15">당월 적립</text>
      <rect x="${W - 185}" y="6" width="10" height="10" class="o"/><text x="${W - 171}" y="15">당월 소진(신청 기준)</text></g>
    ${ticks.map(v => `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${P.l - 6}" y="${y(v) + 4}" class="ax" text-anchor="end">${v}</text>`).join('')}
    ${rows.map((r, k) => { const x = P.l + k * bw; return `<g><title>${esc(r.name)} 적립 ${r.acc}h · 소진 ${r.used}h · 잔여 ${r.balance}h</title>
      <rect x="${x + bw * 0.14}" y="${y(r.acc)}" width="${bw * 0.34}" height="${H - P.b - y(r.acc)}" rx="2" class="g"/>
      <rect x="${x + bw * 0.52}" y="${y(r.used)}" width="${bw * 0.34}" height="${H - P.b - y(r.used)}" rx="2" class="o"/>
      <circle cx="${x + bw / 2}" cy="${y(r.balance)}" r="5" class="dot"/>
      <text x="${x + bw / 2}" y="${H - P.b + 16}" class="ax" text-anchor="middle">${esc(r.name)}</text></g>`; }).join('')}
    <line x1="${P.l}" x2="${W - P.r}" y1="${y(8)}" y2="${y(8)}" class="ref dark"/></svg>`;
}

/** 휴대폰: 직원별 근무 상세를 사람마다 카드(핵심 숫자 6개)로 */
function cards(rows, delta) {
  if (!rows.length) return '<div class="muted small">조건에 맞는 직원이 없습니다.</div>';
  const kv = (k, v, cls = '') => `<div><div class="small muted">${k}</div><div class="num ${cls}">${v}</div></div>`;
  return `<div class="da-cards">${rows.map(r => `<div class="da-card org-${ORG_TONE[r.org] || 'a'}"><div class="row"><b>${esc(r.name)}</b><span class="small muted">${esc(r.rank)} · ${esc(r.org)}</span></div>
    <div class="da-kv">${kv('근무(h/월)', `${r.work} ${delta(r)}`)}${kv('평균(h/일)', r.avg)}${kv('출근일', r.days)}${kv('초과(h)', r.ot, r.ot >= 20 ? 'hot' : '')}${kv('보상 잔여(h)', r.balance, 'blue')}${kv('지각', r.late, r.late >= 2 ? 'hot' : '')}</div></div>`).join('')}</div>`;
}

// ---------- 화면 ----------
export function html(now) {
  month = month || now.slice(0, 7);
  day = day || now.slice(0, 10);
  const all = data(month), rows = filtered(all), prevRows = filtered(data(shiftMonth(month, -1)));
  const wd = workdays(month), ref = wd * 8;
  const n = rows.length || 1;
  const avgDay = r1(rows.reduce((a, r) => a + r.avg, 0) / n), otSum = r1(rows.reduce((a, r) => a + r.ot, 0));
  const near = rows.filter(r => r.weekMax >= 48), heavy = rows.filter(r => r.ot >= 20), late = rows.filter(r => r.late >= 2);
  const expiring = rows.filter(r => r.balance >= 30);
  const names = list => (list.length ? `<b>${list.slice(0, 4).map(r => esc(r.name)).join(', ')}</b>${list.length > 4 ? ` 외 ${list.length - 4}명` : ''}` : '<span class="muted">해당 없음</span>');
  const [y, m] = month.split('-');
  const g = gps(day, rows);
  const filter = `<section class="pane da-filter"><span class="small bold muted">근무유형</span>
      <div class="seg">${[['in', '내근직'], ['field', '외근(간주직)']].map(([k, nm]) => `<button class="${type === k ? 'on' : ''}" data-act="da-type" data-id="${k}" aria-pressed="${type === k}">${nm}</button>`).join('')}</div>
      <span class="sep"></span><span class="small bold muted">직급</span>
      <label class="small"><input type="checkbox" data-da-rank="all" ${ranks.size === RANKS.length ? 'checked' : ''}> 전체</label>
      ${RANKS.map(rk => `<label class="small"><input type="checkbox" data-da-rank="${rk}" ${ranks.has(rk) ? 'checked' : ''}> ${rk}</label>`).join('')}
      <span class="grow"></span>
      <button class="btn" data-act="da-month" data-k="-1" aria-label="이전 달">◀</button><span class="da-month num">${y}년 ${+m}월</span><button class="btn" data-act="da-month" data-k="1" aria-label="다음 달">▶</button>
      <button class="btn btn-p" data-act="da-close">📋 월간 결산</button></section>`;
  const kpi = `<div class="da-kpis">
      <div class="pane da-kpi"><span class="ic">⏱️</span><div><div class="v num" style="color:#3b6fe0">${avgDay}</div><div class="small muted">평균 근무시간 (시간/일)</div></div></div>
      <div class="pane da-kpi"><span class="ic">🔥</span><div><div class="v num" style="color:#d9771f">${otSum}</div><div class="small muted">인당 평균 ${r1(otSum / n)}h</div><div class="small muted">초과근무시간 총합 (시간)</div></div></div>
      <div class="pane da-kpi"><span class="ic">⚠️</span><div><div class="v num" style="color:var(--bad)">${near.length}</div><div class="small muted">법정시간 근접 인원 (주 48h 이상, 명)</div></div></div></div>`;
  const ai = `<section class="da-ai"><div class="small bold" style="color:#5b4ad6">✨ AI 근태 분석 요약 <span class="muted" style="font-weight:400">· ${y}년 ${+m}월 기준 · 더미</span></div>
      <div class="da-ai-grid">
        <div>⚠️ <b>법정시간 임박</b> — ${names(near)}</div><div>🔥 <b>초과근무 주의</b> — ${names(heavy)} <span class="small muted">(월 20h 이상)</span></div>
        <div>⏰ <b>지각 다발</b> — ${names(late)} <span class="small muted">(월 2회 이상)</span></div><div>🏖️ <b>보상휴가 적체</b> — ${names(expiring)} <span class="small muted">(잔여 30h 이상, 소진 권장)</span></div></div></section>`;
  const byWork = [...rows].sort((a, b) => b.work - a.work), byAcc = [...rows].sort((a, b) => b.acc - a.acc);
  const ph = phone();
  const charts = `<div class="da-charts"><section class="pane"><div class="bold mb">📈 개인별 총 근무시간 <span class="muted">(${y}년 ${+m}월)</span></div>${rows.length ? (ph ? barList(byWork, ref) : barChart(byWork, ref)) : '<div class="muted small">해당 직원 없음</div>'}</section>
      <section class="pane"><div class="bold mb">🏖️ 보상휴가 사용 및 소진 현황 <span class="muted">(${y}년 ${+m}월)</span></div>${rows.length ? (ph ? compList(byAcc) : compChart(byAcc)) : '<div class="muted small">해당 직원 없음</div>'}</section></div>`;
  const delta = r => { const p = prevRows.find(x => x.name === r.name); if (!p) return ''; const d = r1(r.work - p.work); return `<span class="small ${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '▲' : '▼'}${Math.abs(d)}</span>`; };
  const table = `<section class="pane da-table"><div class="row" style="justify-content:space-between"><div class="bold">📋 직원별 근무 상세</div><span class="small muted">⏳ 이번 달은 집계 중 — 확정은 월간 결산 후 · 더미</span></div>
    ${ph ? cards(rows, delta) : `<div style="overflow-x:auto"><table class="dtbl"><thead><tr><th>본부</th><th>이름</th><th>직급</th><th class="r">근무시간<small>(h/월)</small></th><th class="r">평균시간<small>(h/일)</small></th><th class="r">출근일수</th><th class="r">외근횟수</th>
      <th class="r">초과근무<small>(h)</small></th><th class="r">보상휴가<small>(적립 h)</small></th><th class="r">보상휴가<small>(잔여 h)</small></th><th class="r">연차<small>(회)</small></th><th class="r">보상휴가<small>(사용 회)</small></th><th class="r">지각</th></tr></thead><tbody>
    ${rows.map(r => `<tr class="org-${ORG_TONE[r.org] || 'a'}"><td>${esc(r.org)}</td><td><b>${esc(r.name)}</b></td><td>${esc(r.rank)}</td><td class="r num">${r.work} ${delta(r)}</td><td class="r num">${r.avg}</td><td class="r num">${r.days}</td><td class="r num">${r.field}</td>
      <td class="r num ${r.ot >= 20 ? 'hot' : ''}">${r.ot}</td><td class="r num blue">${r.acc}</td><td class="r num blue">${r.balance}</td><td class="r num">${r.leave}</td><td class="r num">${r.compLeave}</td><td class="r num ${r.late >= 2 ? 'hot' : ''}">${r.late}</td></tr>`).join('') || '<tr><td colspan="13" class="muted">조건에 맞는 직원이 없습니다.</td></tr>'}
    </tbody></table></div>`}</section>`;
  const gpsBox = `<section class="pane da-gps"><div class="row" style="justify-content:space-between"><div class="bold">📍 GPS 출퇴근 현황 <span class="muted small" style="font-weight:400">· 더미 좌표</span></div>
      <div class="row"><button class="btn" data-act="da-day" data-k="-1">◀ 이전날</button><b class="num">${day.replace(/-/g, '.')}</b><button class="btn" data-act="da-day" data-k="1">다음날 ▶</button><button class="btn" data-act="da-all">🎯 전체보기</button></div></div>
    <div class="da-gps-body"><div id="da-map" class="da-map" role="img" aria-label="당일 GPS 기록 지도"></div>
      <div class="da-gps-list"><div class="small bold mb">🗒️ 당일 GPS 기록 <span class="muted">${g.length}명</span></div>
      ${g.map(p => `<button class="da-gps-item ${focus === p.name ? 'on' : ''}" data-act="da-focus" data-id="${esc(p.name)}"><span class="dot" style="background:${p.color}"></span><b>${esc(p.name)}</b><span class="small muted">${p.pts.length}건 · ${p.pts[0].t}</span>
        <span class="grow"></span><span class="small muted num">${p.pts[0].lat.toFixed(4)}, ${p.pts[0].lng.toFixed(4)}</span><span aria-hidden="true">▶</span></button>`).join('') || '<div class="small muted">기록 없음</div>'}</div></div></section>`;
  return `<div class="da">${filter}${kpi}${ai}${charts}${table}${gpsBox}</div>`;
}

/** 지도는 매번 다시 그린다(화면 전체를 다시 그리는 구조). 고른 사람이 있으면 그 위치로 */
export async function afterRender() {
  watchPhone();
  const el = document.getElementById('da-map');
  if (!el) return;
  try { map?.remove(); } catch { /* 이미 사라진 지도 */ }
  map = null;
  const L = await loadLeaflet().catch(() => null);
  if (!L || !document.getElementById('da-map')) { if (el) el.innerHTML = '<div class="muted small" style="padding:1rem">지도를 불러오지 못했습니다(오프라인).</div>'; return; }
  const g = gps(day, filtered(data(month)));
  map = L.map(el, { zoomControl: true, attributionControl: true }).setView(HQ, 16);
  L.tileLayer(OSM, { maxZoom: 19, attribution: ATTR }).addTo(map);
  const all = [];
  for (const p of g) for (const pt of p.pts) {
    const mk = L.circleMarker([pt.lat, pt.lng], { radius: 7, color: '#fff', weight: 2, fillColor: p.color, fillOpacity: 0.95 }).addTo(map)
      .bindPopup(`<b>${esc(p.name)}</b> ${esc(p.rank)}<br>${pt.t} · ${pt.lat.toFixed(5)}, ${pt.lng.toFixed(5)}`);
    all.push([pt.lat, pt.lng]);
    if (focus === p.name) { map.setView([pt.lat, pt.lng], 17); mk.openPopup(); }
  }
  if (!focus && all.length) map.fitBounds(all, { padding: [30, 30], maxZoom: 17 });
}

export function act(a, el) {
  if (a === 'da-type') { type = el.dataset.id; focus = null; return true; }
  if (a === 'da-month') { month = shiftMonth(month, +el.dataset.k); return true; }
  if (a === 'da-day') { day = shiftDay(day, +el.dataset.k); focus = null; return true; }
  if (a === 'da-all') { focus = null; return true; }
  if (a === 'da-focus') { focus = focus === el.dataset.id ? null : el.dataset.id; return true; }
  if (a === 'da-close') { toast('월간 결산은 실데이터 연결 후 동작합니다(지금은 화면 구성용).'); return true; }
  return false;
}

export function change(el) {
  const k = el.dataset.daRank;
  if (!k) return false;
  if (k === 'all') ranks = el.checked ? new Set(RANKS) : new Set();
  else if (el.checked) ranks.add(k); else ranks.delete(k);
  return true;
}
