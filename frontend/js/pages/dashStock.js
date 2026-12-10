/**
 * 대시보드 › 재고 (화면 구성용 UI/UX 목업 — 데이터는 더미). 매출/수주 탭과 같은 틀.
 * 구성: 기준월 이동 → KPI 4개(총 재고금액·품목/미달·재고회전일수·당월 입출고) → 월별 입고·출고·재고금액 추이 + 분류별 재고 비중(도넛)
 *       → 창고별 재고금액(분류 누적 막대) + 안전재고 점검 → 상세(품목 현황 / 입출고 내역). 차트 클릭이 상세 필터로 연동.
 * 더미는 기준월을 씨앗으로 한 고정 난수. 실데이터 연결 시 items()·moves() 두 함수만 재고 시스템 집계로 바꾼다.
 * 구현 시점: 계획 외(관리 대시보드 1차 UI)
 */
import { esc } from '../core/util.js';
import { mlist, rng, smooth } from './dashSales.js';
import { phone } from './dashAtt.js';

const CATS = [['서버·스토리지', '#3b6fe0'], ['네트워크', '#1fae7a'], ['단말·PC', '#f0a01e'], ['소모품', '#8a6ae0'], ['소프트웨어 라이선스', '#e0508a']];
const WH = ['본사 창고', '판교 센터', '부산 물류'];
const CAT_COLOR = Object.fromEntries(CATS);
const ITEMS = [
  ['개발 서버 (R760)', '서버·스토리지', '대', 6_500_000], ['스토리지 확장 셸프', '서버·스토리지', '대', 12_000_000], ['SSD 2TB', '서버·스토리지', '개', 280_000],
  ['네트워크 스위치 48P', '네트워크', '대', 1_900_000], ['방화벽 어플라이언스', '네트워크', '대', 8_400_000], ['UTP 케이블 CAT6', '네트워크', '롤', 95_000],
  ['현장 점검 태블릿', '단말·PC', '대', 800_000], ['노트북 (개발용)', '단말·PC', '대', 2_100_000], ['모니터 27"', '단말·PC', '대', 340_000],
  ['토너 카트리지', '소모품', '개', 120_000], ['A4 용지(박스)', '소모품', '박스', 32_000], ['라벨 프린터 용지', '소모품', '롤', 18_000],
  ['APM 모니터링 라이선스', '소프트웨어 라이선스', '식', 9_000_000], ['오피스 라이선스', '소프트웨어 라이선스', '식', 210_000],
];

let base = null, sel = null, view = 'items';     // sel = { cat?, wh?, month? }
export function reset() { base = null; sel = null; view = 'items'; }

const ymShift = (ym, k) => { let [y, m] = ym.split('-').map(Number); m += k; while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; } return `${y}-${String(m).padStart(2, '0')}`; };
const eok = n => (n / 1e8).toFixed(2).replace(/\.?0+$/, '') ;
const man = n => Math.round(n / 1e4).toLocaleString('ko-KR');

/** 품목·창고별 재고(더미): 현재 수량, 안전재고, 단가 */
function items(ym) {
  const out = [];
  ITEMS.forEach(([name, cat, unit, price], i) => WH.forEach((wh, w) => {
    const r = rng(ym + name + wh);
    if (r() < 0.35 && w) return;                                   // 모든 창고에 다 있지는 않다
    const safety = Math.max(1, Math.round((price > 5e6 ? 1 : price > 5e5 ? 3 : 10) * (w ? 0.6 : 1)));
    const qty = Math.round(safety * (0.3 + r() * 2.2));
    out.push({ id: `${i}-${w}`, name, cat, unit, price, wh, qty, safety, value: qty * price, low: qty < safety });
  }));
  return out;
}
/** 최근 12개월 입출고(더미): 월별 입고·출고 금액과 건별 내역 */
function moves(ym) {
  const list = [];
  for (let k = 11; k >= 0; k--) {
    const m = ymShift(ym, -k), r = rng('mv' + m);
    const n = 6 + Math.floor(r() * 8);
    for (let j = 0; j < n; j++) {
      const [name, cat, unit, price] = ITEMS[Math.floor(r() * ITEMS.length)];
      const qty = Math.max(1, Math.round((price > 5e6 ? 2 : price > 5e5 ? 8 : 30) * (0.5 + r())));
      list.push({ month: m, day: 1 + Math.floor(r() * 27), name, cat, unit, wh: WH[Math.floor(r() * WH.length)], kind: r() < 0.5 ? '입고' : '출고', qty, amount: qty * price,
        note: r() < 0.3 ? 'PJT-2026-014' : r() < 0.5 ? 'PJT-2026-022' : '' });
    }
  }
  return list;
}

// ---------- 차트 ----------
function trend(months, inA, outA, val) {
  const W = phone() ? 380 : 820,  /* 휴대폰은 좁은 좌표계로 그려 글자가 작아지지 않게 */ H = 260, P = { l: 46, r: 46, t: 22, b: 40 };
  const maxB = Math.max(1, ...inA, ...outA) * 1.15, maxV = Math.max(1, ...val) * 1.15;
  const gw = (W - P.l - P.r) / months.length, yb = v => P.t + (H - P.t - P.b) * (1 - v / maxB), yv = v => P.t + (H - P.t - P.b) * (1 - v / maxV);
  const cx = i => P.l + gw * i + gw / 2;
  const V = val.map((v, i) => [cx(i), yv(v)]);
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="월별 입고·출고·재고금액 추이">
    ${[0, 0.25, 0.5, 0.75, 1].map(f => `<line x1="${P.l}" x2="${W - P.r}" y1="${yb(maxB * f)}" y2="${yb(maxB * f)}" class="grid"/><text x="${P.l - 6}" y="${yb(maxB * f) + 4}" class="ax" text-anchor="end">${man(maxB * f / 1.15 * 1.15)}</text>
      <text x="${W - P.r + 6}" y="${yv(maxV * f) + 4}" class="ax">${eok(maxV * f)}억</text>`).join('')}
    ${months.map((m, i) => `<g class="click ${sel?.month && sel.month !== m ? 'dim' : ''}" data-act="dk-month" data-id="${m}"><title>${m} 입고 ${man(inA[i])}만 · 출고 ${man(outA[i])}만 · 재고 ${eok(val[i])}억 (클릭: 그 달 입출고)</title>
      <rect x="${cx(i) - gw * 0.34}" y="${yb(inA[i])}" width="${gw * 0.32}" height="${H - P.b - yb(inA[i])}" rx="2" class="g"/>
      <rect x="${cx(i) + gw * 0.02}" y="${yb(outA[i])}" width="${gw * 0.32}" height="${H - P.b - yb(outA[i])}" rx="2" class="o"/>
      <text x="${cx(i)}" y="${H - P.b + 16}" class="ax" text-anchor="middle">${+m.slice(5)}월</text></g>`).join('')}
    <path d="${smooth(V, yv(0))}" class="ln sk"/>${V.map((p, i) => `<circle cx="${p[0]}" cy="${p[1]}" r="4" class="pt sk"/><text x="${p[0]}" y="${p[1] - 9}" class="vl sk" text-anchor="middle">${eok(val[i])}</text>`).join('')}
    <g class="lg" transform="translate(${Math.max(4, W / 2 - 165)},${H - 4})"><rect width="10" height="10" y="-9" class="g"/><text x="14">입고(만원)</text><rect x="90" width="10" height="10" y="-9" class="o"/><text x="104">출고(만원)</text><rect x="180" width="10" height="10" y="-9" class="lg-k"/><text x="194">재고금액(억, 오른쪽 축)</text></g></svg>`;
}
function donut(byCat) {
  const total = byCat.reduce((a, c) => a + c.value, 0) || 1, R = 70, r = 42, cx = 110, cy = 96;
  let a0 = -Math.PI / 2, out = '';
  for (const c of byCat) {
    if (!c.value) continue;
    const a1 = a0 + 2 * Math.PI * c.value / total - 0.0001, big = a1 - a0 > Math.PI ? 1 : 0, p = (rad, ang) => [cx + rad * Math.cos(ang), cy + rad * Math.sin(ang)];
    const [x0, y0] = p(R, a0), [x1, y1] = p(R, a1), [x2, y2] = p(r, a1), [x3, y3] = p(r, a0);
    out += `<path d="M${x0},${y0} A${R},${R} 0 ${big} 1 ${x1},${y1} L${x2},${y2} A${r},${r} 0 ${big} 0 ${x3},${y3} Z" fill="${c.color}" class="click ${sel?.cat && sel.cat !== c.cat ? 'dim' : ''}" data-act="dk-cat" data-id="${esc(c.cat)}"><title>${esc(c.cat)} ${eok(c.value)}억 (${Math.round(c.value / total * 100)}%) · 클릭: 필터</title></path>`;
    a0 = a1;
  }
  return `<svg viewBox="0 0 220 300" class="chart donut" role="img" aria-label="분류별 재고 비중">${out}
    <text x="${cx}" y="${cy - 2}" text-anchor="middle" class="dc">${eok(total)}억</text><text x="${cx}" y="${cy + 14}" text-anchor="middle" class="ax">재고금액</text>
    ${byCat.map((c, i) => `<g transform="translate(40,${196 + i * 19})" class="click" data-act="dk-cat" data-id="${esc(c.cat)}"><rect width="10" height="10" y="-9" fill="${c.color}"/><text x="14" class="ax">${esc(c.cat)} ${Math.round(c.value / total * 100)}%</text></g>`).join('')}</svg>`;
}
function whBars(byWh) {
  const ph = phone(), W = ph ? 380 : 820, H = 230, P = { l: 52, r: 10, t: 16, b: 50 }, max = Math.max(1, ...byWh.map(w => w.total)) * 1.12;
  const gw = (W - P.l - P.r) / byWh.length, y = v => P.t + (H - P.t - P.b) * (1 - v / max);
  let g = '';
  byWh.forEach((w, i) => {
    let acc = 0;
    const x = P.l + gw * i + gw * 0.28, bw = gw * 0.44;
    for (const [cat, color] of CATS) {
      const v = w.cats[cat] || 0;
      if (!v) continue;
      g += `<rect x="${x}" y="${y(acc + v)}" width="${bw}" height="${y(acc) - y(acc + v)}" fill="${color}" class="click ${(sel?.wh && sel.wh !== w.wh) || (sel?.cat && sel.cat !== cat) ? 'dim' : ''}" data-act="dk-whcat" data-wh="${esc(w.wh)}" data-cat="${esc(cat)}"><title>${esc(w.wh)} · ${esc(cat)} ${eok(v)}억 · 클릭: 필터</title></rect>`;
      acc += v;
    }
    g += `<text x="${x + bw / 2}" y="${y(w.total) - 6}" class="vl" text-anchor="middle" fill="currentColor">${eok(w.total)}억</text>
      <text x="${x + bw / 2}" y="${H - P.b + 16}" class="ax click" text-anchor="middle" data-act="dk-wh" data-id="${esc(w.wh)}">${esc(w.wh)}${w.low ? ` · 미달 ${w.low}` : ''}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="창고별 재고금액">
    ${[0, 0.25, 0.5, 0.75, 1].map(f => `<line x1="${P.l}" x2="${W - P.r}" y1="${y(max * f)}" y2="${y(max * f)}" class="grid"/><text x="${P.l - 6}" y="${y(max * f) + 4}" class="ax" text-anchor="end">${eok(max * f)}억</text>`).join('')}
    ${g}${ph ? '' : `<g transform="translate(${P.l},${H - 8})">${CATS.map(([c, col], i) => `<rect x="${i * 150}" y="-9" width="10" height="10" fill="${col}"/><text x="${i * 150 + 14}" class="ax">${esc(c)}</text>`).join('')}</g>`}</svg>
    ${ph ? `<div class="small muted">${CATS.map(([c, col]) => `<i class="lgd" style="background:${col}"></i>${esc(c)}`).join(' ')}</div>` : ''}`;
}

// ---------- 화면 ----------
export function html(now) {
  base = base || now.slice(0, 7);
  const it = items(base), prevIt = items(ymShift(base, -1)), mv = moves(base);
  const months = Array.from({ length: 12 }, (_, k) => ymShift(base, k - 11));
  const inA = months.map(m => mv.filter(x => x.month === m && x.kind === '입고').reduce((a, x) => a + x.amount, 0));
  const outA = months.map(m => mv.filter(x => x.month === m && x.kind === '출고').reduce((a, x) => a + x.amount, 0));
  const val = months.map(m => items(m).reduce((a, x) => a + x.value, 0));
  const total = it.reduce((a, x) => a + x.value, 0), prevTotal = prevIt.reduce((a, x) => a + x.value, 0);
  const low = it.filter(x => x.low), names = new Set(it.map(x => x.name));
  const cur = mv.filter(x => x.month === base);
  const out3 = outA.slice(-3).reduce((a, v) => a + v, 0) / 3;          // 최근 3개월 평균 출고
  const turnDays = out3 ? Math.round(total / out3 * 30) : null;
  const d = prevTotal ? Math.round((total - prevTotal) / prevTotal * 1000) / 10 : null;
  const byCat = CATS.map(([cat, color]) => ({ cat, color, value: it.filter(x => x.cat === cat).reduce((a, x) => a + x.value, 0) }));
  const byWh = WH.map(wh => { const l = it.filter(x => x.wh === wh); const cats = {}; l.forEach(x => { cats[x.cat] = (cats[x.cat] || 0) + x.value; }); return { wh, cats, total: l.reduce((a, x) => a + x.value, 0), low: l.filter(x => x.low).length }; });
  const f = x => (!sel?.cat || x.cat === sel.cat) && (!sel?.wh || x.wh === sel.wh);
  const lowList = low.filter(f).sort((a, b) => a.qty / a.safety - b.qty / b.safety);
  const rowsIt = it.filter(f).sort((a, b) => Number(b.low) - Number(a.low) || b.value - a.value);
  const rowsMv = mv.filter(x => f(x) && (!sel?.month || x.month === sel.month) && (sel?.month || x.month >= ymShift(base, -2))).sort((a, b) => (b.month + b.day).localeCompare(a.month + a.day) || b.day - a.day);
  const selText = sel ? [sel.wh, sel.cat, sel.month && `${+sel.month.slice(5)}월`].filter(Boolean).join(' · ') : '';
  const [y, m] = base.split('-');
  const trendTxt = d == null ? '' : `<span class="small ${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '▲' : '▼'} ${Math.abs(d)}% (전월 대비)</span>`;
  return `<div class="ds">
    <section class="pane ds-head"><div><div class="bold" style="font-size:1.1rem">📦 재고 대시보드 <span class="chip warn">더미</span></div>
      <div class="small muted">창고·분류별 재고와 입출고(최근 12개월) — 차트를 클릭하면 아래 상세가 연동됩니다.</div></div>
      <div class="row"><button class="btn" data-act="dk-month-nav" data-k="-1" aria-label="이전 달">◀</button><span class="da-month num">${y}년 ${+m}월</span><button class="btn" data-act="dk-month-nav" data-k="1" aria-label="다음 달">▶</button></div></section>
    <div class="ds-kpis">
      <div class="pane da-kpi"><span class="ic">💰</span><div><div class="v num" style="color:#3b6fe0">${eok(total)}억 <span class="small muted" style="font-weight:400">(전월 ${eok(prevTotal)}억)</span></div><div class="small muted">총 재고금액 (${y}년 ${+m}월 말)</div>${trendTxt}</div></div>
      <div class="pane da-kpi"><span class="ic">🧾</span><div><div class="v num" style="color:#5b4ad6">${names.size}종 <span class="small muted" style="font-weight:400">(${it.length}건 · 창고 ${WH.length}곳)</span></div><div class="small muted">관리 품목</div>${low.length ? `<span class="small down">안전재고 미달 ${low.length}건</span>` : '<span class="small up">안전재고 미달 없음</span>'}</div></div>
      <div class="pane da-kpi"><span class="ic">🔄</span><div><div class="v num" style="color:#d9771f">${turnDays == null ? 'N/A' : turnDays + '일'}</div><div class="small muted">재고회전일수 (재고금액 ÷ 최근 3개월 평균 출고 × 30)</div></div></div>
      <div class="pane da-kpi"><span class="ic">🚚</span><div><div class="v num" style="color:#1f9d55">${cur.filter(x => x.kind === '입고').length} / ${cur.filter(x => x.kind === '출고').length}건</div><div class="small muted">당월 입고 / 출고</div></div></div></div>
    <div class="ds-row"><section class="pane"><div class="row" style="justify-content:space-between"><b>📈 월별 입고·출고·재고금액 추이 (최근 12개월)</b><span class="small muted">막대 클릭: 그 달 입출고</span></div>${trend(months, inA, outA, val)}</section>
      <section class="pane"><div class="row" style="justify-content:space-between"><b>🟠 분류별 재고 비중</b><span class="small muted">클릭 필터</span></div>${donut(byCat)}</section></div>
    <div class="ds-row"><section class="pane"><div class="row" style="justify-content:space-between"><b>🏬 창고별 재고금액 (분류 누적)</b><span class="small muted">클릭 필터</span></div>${whBars(byWh)}</section>
      <section class="pane"><b>⚠️ 안전재고 점검${sel ? ` <span class="small muted">· ${esc(selText)}</span>` : ''}</b><div class="mt">
        ${lowList.map(x => `<div class="ds-pipe"><div class="row" style="justify-content:space-between"><span class="small">${esc(x.name)} <span class="muted">· ${esc(x.wh)}</span></span><b class="small num" style="color:var(--bad)">${x.qty} / ${x.safety}${esc(x.unit)}</b></div>
          <div class="dbar"><i style="width:${Math.min(100, x.qty / x.safety * 100)}%;background:${x.qty / x.safety < 0.5 ? 'var(--bad)' : '#f0a01e'}"></i></div></div>`).join('') || '<div class="small muted">미달 품목이 없습니다.</div>'}
        <div class="small muted mt">막대 = 현재 수량 ÷ 안전재고. 50% 미만은 빨간색(긴급 발주 권장).</div></div></section></div>
    <section class="pane"><div class="row" style="justify-content:space-between"><div class="row"><b>📄 상세</b>
        <div class="tabs-l3" style="margin:0">${[['items', '품목 현황'], ['moves', '입출고 내역']].map(([k, nm]) => `<button class="tab ${view === k ? 'on' : ''}" data-act="dk-view" data-id="${k}">${nm}</button>`).join('')}</div>
        ${selText ? `<span class="chip ok">${esc(selText)}</span>` : '<span class="small muted">(전체)</span>'}</div>${sel ? '<button class="btn tiny" data-act="dk-clear">필터 해제</button>' : ''}</div>
      ${phone() ? (view === 'items'
        ? mlist(rowsIt.map(x => [`${esc(x.cat)} · ${esc(x.wh)}`, `<span class="dot" style="background:${CAT_COLOR[x.cat]}"></span> ${esc(x.name)} ${x.low ? '<span class="chip bad">부족</span>' : ''}`, `현재 ${x.qty}${esc(x.unit)} / 안전 ${x.safety}${esc(x.unit)} · 단가 ${man(x.price)}만`, `${man(x.value)}만`]), `합계 (${rowsIt.length}건) ${man(rowsIt.reduce((a, x) => a + x.value, 0))}만원`)
        : mlist(rowsMv.map(x => [`${+x.month.slice(5)}/${x.day} · ${esc(x.wh)}`, `<span class="chip ${x.kind === '입고' ? 'ok' : ''}">${x.kind}</span> ${esc(x.name)} ${x.qty}${esc(x.unit)}`, esc(x.note), `${man(x.amount)}만`])))
      : `<div style="overflow-x:auto" class="mt">${view === 'items' ? `<table class="dtbl"><thead><tr><th>품목</th><th>분류</th><th>창고</th><th class="r">현재</th><th class="r">안전재고</th><th class="r">단가(만원)</th><th class="r">재고금액(만원)</th><th></th></tr></thead><tbody>
        ${rowsIt.map(x => `<tr class="${x.low ? 'low' : ''}"><td><span class="dot" style="background:${CAT_COLOR[x.cat]}"></span> ${esc(x.name)}</td><td class="small">${esc(x.cat)}</td><td>${esc(x.wh)}</td><td class="r num">${x.qty}${esc(x.unit)}</td><td class="r num">${x.safety}${esc(x.unit)}</td><td class="r num">${man(x.price)}</td><td class="r num">${man(x.value)}</td><td>${x.low ? '<span class="chip bad">부족</span>' : '<span class="chip ok">정상</span>'}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">해당 품목이 없습니다.</td></tr>'}
        </tbody><tfoot><tr><th colspan="6">합계 (${rowsIt.length}건)</th><th class="r num">${man(rowsIt.reduce((a, x) => a + x.value, 0))}</th><th></th></tr></tfoot></table>`
    : `<table class="dtbl"><thead><tr><th>일자</th><th>구분</th><th>품목</th><th>분류</th><th>창고</th><th class="r">수량</th><th class="r">금액(만원)</th><th>비고</th></tr></thead><tbody>
        ${rowsMv.map(x => `<tr><td class="num nw">${+x.month.slice(5)}/${x.day}</td><td><span class="chip ${x.kind === '입고' ? 'ok' : ''}">${x.kind}</span></td><td>${esc(x.name)}</td><td class="small">${esc(x.cat)}</td><td>${esc(x.wh)}</td><td class="r num">${x.qty}${esc(x.unit)}</td><td class="r num">${man(x.amount)}</td><td class="small muted">${esc(x.note)}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">내역이 없습니다.</td></tr>'}
        </tbody></table>${sel?.month ? '' : '<div class="small muted mt">최근 3개월 내역입니다. 추이 막대를 누르면 그 달 내역을 봅니다.</div>'}`}</div>`}</section></div>`;
}

export function act(a, el) {
  if (a === 'dk-month-nav') { base = ymShift(base, +el.dataset.k); sel = null; return true; }
  if (a === 'dk-month') { const m = el.dataset.id; sel = sel?.month === m ? null : { month: m }; view = 'moves'; return true; }
  if (a === 'dk-cat') { const c = el.dataset.id; sel = sel?.cat === c && !sel.wh ? null : { cat: c }; return true; }
  if (a === 'dk-wh') { const w = el.dataset.id; sel = sel?.wh === w && !sel.cat ? null : { wh: w }; return true; }
  if (a === 'dk-whcat') { const w = el.dataset.wh, c = el.dataset.cat; sel = sel?.wh === w && sel?.cat === c ? null : { wh: w, cat: c }; return true; }
  if (a === 'dk-view') { view = el.dataset.id; return true; }
  if (a === 'dk-clear') { sel = null; return true; }
  return false;
}
