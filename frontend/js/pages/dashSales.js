/**
 * 대시보드 › 매출/수주 (화면 구성용 UI/UX 목업 — 데이터는 더미).
 * 구성: 연도 이동 → KPI 4개(매출 누적·수주·매출 전환율·성과 본부 수) → 월별 매출·수주 추이(전년도 매출 점선)
 *       + 본부별 수주 비중(도넛) → 본부별 분기 매출·수주 비교 + 영업 파이프라인 → 상세 내역(차트 클릭으로 연동 필터).
 * 더미는 연도를 씨앗으로 한 고정 난수. 실데이터 연결 시 deals() 한 함수만 서버(ERP·CRM) 집계로 바꾼다.
 * 구현 시점: 계획 외(관리 대시보드 1차 UI)
 */
import { phone } from './dashAtt.js';
import { esc } from '../core/util.js';

const ORGS = [['전략사업본부', '#1fae7a'], ['ICT사업본부', '#3b6fe0']];
const CLIENTS = ['한빛유통', '대성건설', '대한물류', '세진정밀', '미래에너지', '누리헬스케어', '하늘항공', '동해식품', '청림제약', '새봄교육'];
const ITEMS = ['ERP 고도화', '현장점검 앱', '물류 대시보드', 'MES 구축', '데이터 플랫폼', '보안 진단', '클라우드 이관', '유지보수 연간'];
const STAGES = ['리드', '미팅', '견적', '제안', '최종협상', 'CRM 수주완료'];
const REPORT = ['수주보고 제안중', '수주보고 계약진행중', '수주보고 계약완료'];

let year = null, sel = null;     // sel = { org?, month?, quarter? }
export function reset() { year = null; sel = null; }

export function rng(seedStr) {
  let h = 2166136261;
  for (const c of seedStr) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => { h += 0x6D2B79F5; let t = Math.imul(h ^ (h >>> 15), 1 | h); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const eok = n => (Math.round(n * 10) / 10).toFixed(1);           // 억 단위 표기

/** 연간 거래 더미: 매출(월별 계상)·수주(계약)·파이프라인 단계 */
function deals(y, upto) {
  const r = rng('sales' + y), out = [];
  for (let i = 0; i < 46; i++) {
    const org = ORGS[i % 2][0], month = 1 + Math.floor(r() * 12);
    const amount = Math.round((1 + r() * 12) * 10) / 10;                          // 억
    const kind = r() < 0.62 ? '매출' : '수주';
    const pick = r();      // 수주 단계 분포: 완료(CRM 수주완료·계약완료) 약 35%, 나머지는 진행 단계
    const stage = kind !== '수주' ? '매출 계상' : pick < 0.2 ? 'CRM 수주완료' : pick < 0.35 ? '수주보고 계약완료'
      : pick < 0.6 ? REPORT[Math.floor(r() * 2)] : STAGES[Math.floor(r() * (STAGES.length - 1))];
    out.push({ id: i, org, month, quarter: Math.ceil(month / 3), amount, kind, stage, client: CLIENTS[Math.floor(r() * CLIENTS.length)], item: ITEMS[Math.floor(r() * ITEMS.length)] });
  }
  return out.filter(d => d.month <= upto);
}

// ---------- 차트 ----------
export function smooth(pts, floor) {   // Catmull-Rom → 베지어. floor(0선 y)보다 아래로 곡선이 넘치지 않게 제어점을 자른다
  if (pts.length < 2) return '';
  const c = v => (floor == null ? v : Math.min(v, floor));
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    d += ` C${p1[0] + (p2[0] - p0[0]) / 6},${c(p1[1] + (p2[1] - p0[1]) / 6)} ${p2[0] - (p3[0] - p1[0]) / 6},${c(p2[1] - (p3[1] - p1[1]) / 6)} ${p2[0]},${p2[1]}`;
  }
  return d;
}
function lineChart(sales, orders, prev, upto) {
  const W = phone() ? 380 : 820,  /* 휴대폰은 좁은 좌표계로 그려 글자가 작아지지 않게 */ H = 260, P = { l: 40, r: 16, t: 22, b: 34 };
  const max = Math.max(10, ...sales, ...orders, ...prev) * 1.15;
  const x = i => P.l + (W - P.l - P.r) * i / 11, y = v => P.t + (H - P.t - P.b) * (1 - v / max);
  const step = Math.ceil(max / 6 / 10) * 10 || 10;
  const ticks = []; for (let v = 0; v <= max; v += step) ticks.push(v);
  const S = sales.map((v, i) => [x(i), y(v)]), O = orders.map((v, i) => [x(i), y(v)]), PV = prev.map((v, i) => [x(i), y(v)]);
  const label = (pts, vals, cls, dy) => pts.map((p, i) => ((i < upto || cls === 'pv') && vals[i] > 0) ? `<text x="${p[0]}" y="${p[1] + dy}" class="vl ${cls}" text-anchor="middle">${eok(vals[i])}억</text>` : '').join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="월별 매출·수주 추이">
    ${ticks.map(v => `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${P.l - 6}" y="${y(v) + 4}" class="ax" text-anchor="end">${v}억</text>`).join('')}
    ${Array.from({ length: 12 }, (_, i) => `<text x="${x(i)}" y="${H - P.b + 18}" class="ax" text-anchor="middle">${i + 1}월</text>`).join('')}
    <path d="${smooth(S, y(0))} L${x(11)},${y(0)} L${x(0)},${y(0)} Z" class="area"/>
    <path d="${smooth(PV, y(0))}" class="ln pv"/><path d="${smooth(O, y(0))}" class="ln od"/><path d="${smooth(S, y(0))}" class="ln sl"/>
    ${PV.map(p => `<circle cx="${p[0]}" cy="${p[1]}" r="3.5" class="pt pv"/>`).join('')}
    ${O.map(p => `<circle cx="${p[0]}" cy="${p[1]}" r="3.5" class="pt od"/>`).join('')}
    ${S.map((p, i) => `<circle cx="${p[0]}" cy="${p[1]}" r="${sel?.month === i + 1 ? 7 : 4.5}" class="pt sl click" data-act="ds-month" data-id="${i + 1}"><title>${i + 1}월 매출 ${eok(sales[i])}억 · 수주 ${eok(orders[i])}억 (클릭: 상세)</title></circle>`).join('')}
    ${label(S, sales, 'sl', -9)}${label(PV, prev, 'pv', -9)}
    <g class="lg" transform="translate(${W / 2 - 120},${H - 4})"><rect width="10" height="10" y="-9" class="lg-s"/><text x="14">매출</text><rect x="62" width="10" height="10" y="-9" class="lg-o"/><text x="76">수주</text><rect x="124" width="10" height="10" y="-9" class="lg-p"/><text x="138">전년도 매출</text></g></svg>`;
}
function donut(byOrg) {
  const total = byOrg.reduce((a, o) => a + o.orders, 0) || 1, R = 70, r = 42, cx = 110, cy = 100;
  let a0 = -Math.PI / 2, out = '';
  for (const o of byOrg) {
    const a1 = a0 + 2 * Math.PI * (o.orders / total) - (byOrg.length > 1 && o.orders ? 0.0001 : 0), big = a1 - a0 > Math.PI ? 1 : 0;
    const p = (rad, ang) => [cx + rad * Math.cos(ang), cy + rad * Math.sin(ang)];
    const [x0, y0] = p(R, a0), [x1, y1] = p(R, a1), [x2, y2] = p(r, a1), [x3, y3] = p(r, a0);
    if (o.orders) out += `<path d="M${x0},${y0} A${R},${R} 0 ${big} 1 ${x1},${y1} L${x2},${y2} A${r},${r} 0 ${big} 0 ${x3},${y3} Z" fill="${o.color}" class="click ${sel?.org && sel.org !== o.org ? 'dim' : ''}" data-act="ds-org" data-id="${esc(o.org)}"><title>${esc(o.org)} 수주 ${eok(o.orders)}억 (${Math.round(o.orders / total * 100)}%) · 클릭: 필터</title></path>`;
    a0 = a1;
  }
  return `<svg viewBox="0 0 220 190" class="chart donut" role="img" aria-label="본부별 수주 비중">${out}
    <text x="${cx}" y="${cy - 2}" text-anchor="middle" class="dc">${eok(total)}억</text><text x="${cx}" y="${cy + 14}" text-anchor="middle" class="ax">수주 합계</text>
    </svg><div class="lg-html">${byOrg.map(o => `<button class="chipbtn ${sel?.org === o.org ? 'on' : ''}" data-act="ds-org" data-id="${esc(o.org)}"><i class="lgd" style="background:${o.color}"></i>${esc(o.org)} ${Math.round(o.orders / total * 100)}%</button>`).join('')}</div>`;
}
function quarterBars(byOQ) {
  const ph = phone(), W = ph ? 380 : 820, H = 250, P = { l: 40, r: 10, t: 26, b: 52 };
  const max = Math.max(10, ...byOQ.flatMap(o => o.q.flatMap(q => [q.sales, q.orders]))) * 1.15;
  const y = v => P.t + (H - P.t - P.b) * (1 - v / max), gw = (W - P.l - P.r) / byOQ.length, bw = gw / 10;
  const shade = ['#4ccf84', '#3bb36f', '#2f9a5e', '#3f6e52'], blue = ['#5b8ff0', '#3b6fe0', '#2f58c0', '#4a5a9a'];
  const step = Math.ceil(max / 6 / 5) * 5 || 5;
  const ticks = []; for (let v = 0; v <= max; v += step) ticks.push(v);
  let bars = '';
  byOQ.forEach((o, gi) => {
    o.q.forEach((q, qi) => {
      [['sales', shade[qi], '매출'], ['orders', blue[qi], '수주']].forEach(([k, col, nm], ki) => {
        const x = P.l + gi * gw + bw * (1 + qi * 2 + ki), v = q[k], on = (!sel?.org || sel.org === o.org) && (!sel?.quarter || sel.quarter === qi + 1);
        bars += `<g class="click ${on ? '' : 'dim'}" data-act="ds-oq" data-org="${esc(o.org)}" data-q="${qi + 1}"><title>${esc(o.org)} ${qi + 1}분기 ${nm} ${eok(v)}억 · 클릭: 상세</title>
          <rect x="${x}" y="${y(v)}" width="${bw * 0.9}" height="${Math.max(1, H - P.b - y(v))}" rx="2" fill="${col}"/>
          <text x="${x + bw * 0.45}" y="${y(v) - 4}" class="vl" fill="${k === 'sales' ? '#1f8a55' : '#2f58c0'}" text-anchor="start" transform="rotate(-90 ${x + bw * 0.45} ${y(v) - 4})">${eok(v)}억</text></g>`;
      });
    });
    bars += `<text x="${P.l + gi * gw + gw / 2}" y="${H - P.b + 18}" class="ax" text-anchor="middle">${esc(o.org)}</text>`;
    if (gi) bars += `<line x1="${P.l + gi * gw}" x2="${P.l + gi * gw}" y1="${P.t}" y2="${H - P.b}" class="grid"/>`;
  });
  const lg = [1, 2, 3, 4].map((q, i) => `<rect x="${i * 150}" y="-9" width="10" height="10" fill="${shade[i]}"/><text x="${i * 150 + 14}" class="ax">${q}분기 매출</text><rect x="${i * 150 + 74}" y="-9" width="10" height="10" fill="${blue[i]}"/><text x="${i * 150 + 88}" class="ax">${q}분기 수주</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="본부별 분기 매출·수주 비교">
    ${ticks.map(v => `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${P.l - 6}" y="${y(v) + 4}" class="ax" text-anchor="end">${v}억</text>`).join('')}
    ${bars}${ph ? '' : `<g transform="translate(${W / 2 - 300},${H - 8})">${lg}</g>`}</svg>${ph ? '<div class="small muted"><i class="lgd" style="background:#3bb36f"></i>매출 <i class="lgd" style="background:#3b6fe0"></i>수주 · 각 본부 안 왼쪽부터 1~4분기(진할수록 뒤 분기)</div>' : ''}`;
}

/** 휴대폰: 표 대신 한 건 = 두 줄 목록. rows: [윗줄 왼쪽, 본문, 아랫줄 메모, 오른쪽 금액] */
export function mlist(rows, foot = '') {
  const li = ([a, b, c, v]) => `<div class="mli"><div class="mli-l"><div class="small muted">${a}</div><div>${b}</div>${c ? `<div class="small muted">${c}</div>` : ''}</div><b class="num">${v}</b></div>`;
  const N = 10;                     // 처음 10건만 펼치고 나머지는 [더 보기]로 접는다(긴 화면 스크롤 줄이기)
  const more = rows.length > N ? `<details class="mli-more"><summary>나머지 ${rows.length - N}건 더 보기</summary>${rows.slice(N).map(li).join('')}</details>` : '';
  return `<div class="mlist">${rows.slice(0, N).map(li).join('') || '<div class="small muted">내역이 없습니다.</div>'}${more}
    ${foot ? `<div class="mli foot"><b>${foot}</b></div>` : ''}</div>`;
}

// ---------- 화면 ----------
export function html(now) {
  const cy = +now.slice(0, 4), cm = +now.slice(5, 7);
  year = year || cy;
  const upto = year < cy ? 12 : year > cy ? 0 : cm - 1 || 1;         // 올해는 최신 입력월(전월)까지
  const ds = deals(year, upto), prevDs = deals(year - 1, 12), prevSame = deals(year - 1, upto);
  const sum = (list, f = () => true) => list.filter(f).reduce((a, d) => a + d.amount, 0);
  const sales = Array.from({ length: 12 }, (_, i) => i < upto ? sum(ds, d => d.kind === '매출' && d.month === i + 1) : 0);
  const orders = Array.from({ length: 12 }, (_, i) => i < upto ? sum(ds, d => d.kind === '수주' && d.month === i + 1) : 0);
  const prev = Array.from({ length: 12 }, (_, i) => sum(prevDs, d => d.kind === '매출' && d.month === i + 1));
  const sTot = sum(ds, d => d.kind === '매출'), oTot = sum(ds, d => d.kind === '수주');
  const sPrev = sum(prevSame, d => d.kind === '매출'), oPrev = sum(prevSame, d => d.kind === '수주');
  const won = sum(ds, d => d.kind === '수주' && (d.stage === 'CRM 수주완료' || d.stage === '수주보고 계약완료'));
  const rate = oTot ? Math.round(won / oTot * 100) : null;
  const byOrg = ORGS.map(([org, color]) => ({ org, color, orders: sum(ds, d => d.kind === '수주' && d.org === org), sales: sum(ds, d => d.kind === '매출' && d.org === org) }));
  const perform = byOrg.filter(o => o.sales + o.orders > 0).length;
  const byOQ = ORGS.map(([org]) => ({ org, q: [1, 2, 3, 4].map(q => ({ sales: sum(ds, d => d.kind === '매출' && d.org === org && d.quarter === q), orders: sum(ds, d => d.kind === '수주' && d.org === org && d.quarter === q) })) }));
  const pipeSrc = ds.filter(d => d.kind === '수주' && (!sel?.org || d.org === sel.org));
  const pmax = Math.max(1, ...[...STAGES, ...REPORT].map(s => pipeSrc.filter(d => d.stage === s).length));
  const pipe = s => { const n = pipeSrc.filter(d => d.stage === s).length; return `<div class="ds-pipe"><div class="row" style="justify-content:space-between"><span class="small">${esc(s.replace('수주보고 ', '수주보고 '))}</span><b class="small num">${n}</b></div><div class="dbar"><i style="width:${n / pmax * 100}%;background:${PIPE_COLOR[s] || 'var(--accent)'}"></i></div></div>`; };
  const pct = (a, b) => (b ? Math.round((a - b) / b * 1000) / 10 : null);
  const d1 = pct(sTot, sPrev), d2 = pct(oTot, oPrev);
  const trend = v => v == null ? '<span class="small muted">전년동기 -</span>' : `<span class="small ${v >= 0 ? 'up' : 'down'}">${v >= 0 ? '▲' : '▼'} ${Math.abs(v)}% (전년동기 대비)</span>`;
  const detail = ds.filter(d => (!sel?.org || d.org === sel.org) && (!sel?.month || d.month === sel.month) && (!sel?.quarter || d.quarter === sel.quarter))
    .sort((a, b) => a.month - b.month || b.amount - a.amount);
  const selText = sel ? [sel.org, sel.quarter && `${sel.quarter}분기`, sel.month && `${sel.month}월`].filter(Boolean).join(' · ') : '';
  return `<div class="ds">
    <section class="pane ds-head"><div><div class="bold" style="font-size:1.1rem">📈 매출·수주 대시보드 <span class="chip warn">더미</span></div>
      <div class="small muted">본부별 수주·매출 현황(연초~최신 입력월 누적) — 차트를 클릭하면 아래 상세 내역이 연동됩니다.</div></div>
      <div class="row"><button class="btn" data-act="ds-year" data-k="-1" aria-label="이전 연도">◀</button><span class="da-month num">${year}년</span><button class="btn" data-act="ds-year" data-k="1" aria-label="다음 연도">▶</button></div></section>
    <div class="ds-kpis">
      <div class="pane da-kpi"><span class="ic">💰</span><div><div class="v num" style="color:#1f9d55">${eok(sTot)}억 <span class="small muted" style="font-weight:400">(전년동기 ${eok(sPrev)}억)</span></div><div class="small muted">${year}년 ${upto}월 매출입력값 기준</div>${trend(d1)}</div></div>
      <div class="pane da-kpi"><span class="ic">🏆</span><div><div class="v num" style="color:#3b6fe0">${eok(oTot)}억 <span class="small muted" style="font-weight:400">(전년동기 ${eok(oPrev)}억)</span></div><div class="small muted">수주 (진행+완료)</div>${trend(d2)}</div></div>
      <div class="pane da-kpi"><span class="ic">📊</span><div><div class="v num" style="color:#d9771f">${rate == null ? 'N/A' : rate + '%'}</div><div class="small muted">매출 전환율 (수주 완료 ÷ 수주)</div></div></div>
      <div class="pane da-kpi"><span class="ic">📋</span><div><div class="v num" style="color:#5b4ad6">${perform}</div><div class="small muted">성과 본부 수</div></div></div></div>
    <div class="ds-row"><section class="pane"><div class="row" style="justify-content:space-between"><b>🗓️ ${year}년 월별 매출·수주 추이</b><span class="small muted">점 클릭: 그 달 상세</span></div>${lineChart(sales, orders, prev, upto)}</section>
      <section class="pane"><div class="row" style="justify-content:space-between"><b>🟠 본부별 수주 비중</b><span class="small muted">클릭 필터</span></div>${donut(byOrg)}</section></div>
    <div class="ds-row"><section class="pane"><div class="row" style="justify-content:space-between"><b>📊 본부별 분기 매출·수주 비교 (${year}년)</b><span class="small muted">클릭 필터</span></div>${quarterBars(byOQ)}</section>
      <section class="pane"><b>🔄 영업 파이프라인${sel?.org ? ` <span class="small muted">· ${esc(sel.org)}</span>` : ''}</b><div class="mt">${STAGES.map(pipe).join('')}<div class="small muted mt">↓ 수주보고 등록</div>${REPORT.map(pipe).join('')}</div></section></div>
    <section class="pane"><div class="row" style="justify-content:space-between"><b>📄 상세 내역 ${selText ? `<span class="chip ok">${esc(selText)}</span>` : '<span class="small muted">(전체)</span>'}</b>
      ${sel ? '<button class="btn tiny" data-act="ds-clear">필터 해제</button>' : ''}</div>
      ${phone() ? mlist(detail.map(d => [`${d.month}월 · ${esc(d.org)}`, `<span class="chip ${d.kind === '매출' ? 'ok' : ''}">${d.kind}</span> ${esc(d.client)} — ${esc(d.item)}`, esc(d.stage), `${eok(d.amount)}억`]), `합계 (${detail.length}건) ${eok(detail.reduce((a, d) => a + d.amount, 0))}억`) : `<div style="overflow-x:auto" class="mt"><table class="dtbl"><thead><tr><th>월</th><th>본부</th><th>구분</th><th>고객사</th><th>건명</th><th>단계</th><th class="r">금액(억)</th></tr></thead><tbody>
      ${detail.map(d => `<tr><td class="num">${d.month}월</td><td>${esc(d.org)}</td><td><span class="chip ${d.kind === '매출' ? 'ok' : ''}">${d.kind}</span></td><td>${esc(d.client)}</td><td>${esc(d.item)}</td><td class="small">${esc(d.stage)}</td><td class="r num">${eok(d.amount)}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">내역이 없습니다.</td></tr>'}
      </tbody><tfoot><tr><th colspan="6">합계 (${detail.length}건)</th><th class="r num">${eok(detail.reduce((a, d) => a + d.amount, 0))}</th></tr></tfoot></table></div>`}</section></div>`;
}
const PIPE_COLOR = { 리드: '#9aa5b8', 미팅: '#4f7fe0', 견적: '#5bb0d8', 제안: '#3fbf9a', 최종협상: '#f0b030', 'CRM 수주완료': '#1f9d55', '수주보고 제안중': '#8a6ae0', '수주보고 계약진행중': '#e08a20', '수주보고 계약완료': '#2f9a5e' };

export function act(a, el) {
  if (a === 'ds-year') { year += +el.dataset.k; sel = null; return true; }
  if (a === 'ds-month') { const m = +el.dataset.id; sel = sel?.month === m && !sel.org ? null : { month: m }; return true; }
  if (a === 'ds-org') { const o = el.dataset.id; sel = sel?.org === o && !sel.quarter ? null : { org: o }; return true; }
  if (a === 'ds-oq') { const o = el.dataset.org, q = +el.dataset.q; sel = sel?.org === o && sel?.quarter === q ? null : { org: o, quarter: q }; return true; }
  if (a === 'ds-clear') { sel = null; return true; }
  return false;
}
