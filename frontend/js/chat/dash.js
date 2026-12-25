/**
 * my AI 맞춤 대시보드: "이번 달 근태랑 PJT 현황 분석해 줘"처럼 요청하면 뜨는 모달. 항상 본인 기준이다.
 * AI 는 주제·기간과 모양(블록별 표현·크기, 배치, 강조색, 비교, 분석 관점)을 고르고, 숫자는 서버(/me/dashboard)가 계산하며,
 * 화면은 그 모양대로 아래 부품을 조립한다(v5.1: 요청마다 형태·디자인·분석이 달라진다).
 * 대화에는 [대시보드 열기] 카드(spec 만 저장)를 남기고, 다시 열면 그때의 최신 데이터를 받는다.
 * 넓은 화면은 큰 창(2~3열), 휴대폰은 전체 화면(1열). 모달은 #dash-root 안만 다시 그려 뒤쪽 대화가 움직이지 않는다.
 */
import { post, streamPost } from '../core/api.js';
import { S } from '../core/state.js';
import { addDays, dow, md, mondayOf, DOW } from '../core/dates.js';
import { chip, esc } from '../core/util.js';
import * as M from './messages.js';

const NAME = { attendance: '근태', leave: '휴가', ot: '연장', schedule: '일정', todo: '투두', pjt: 'PJT', expense: '경비' };
const PERIODS = [['week', '이번 주'], ['month', '이번 달'], ['last_month', '지난달'], ['quarter', '최근 3개월']];
const EXTRA = { last_week: '지난주', next_week: '다음 주', custom: '선택 기간' };
const won = n => Number(n || 0).toLocaleString('ko-KR') + '원';
const n1 = v => String(Math.round(v * 10) / 10);
const n2 = v => String(Math.round((v || 0) * 100) / 100);

// ---------- 요청 알아보기 ----------
const TOPIC = /근태|출퇴근|근무|휴가|연차|연장|일정|캘린더|투두|할\s*일|PJT|프로젝트|경비|업무|내\s*(데이터|현황|일)/i;
const MINE = /(^|\s)(내|나의|제|본인)(\s|$)/;
const OTHERS = /전사|회사|조직|부서|팀|직원|사원|인원|평균|상관|매출|원가|[가-힣]{2,4}\s?(님|씨|차장|과장|부장|대리|대표)/;
const HOWTO = /방법|만드는\s*법|어떻게|엑셀|파워\s*BI|코드|환율|주가|날씨|시세|뉴스/i;
/** 본인 대시보드 요청인가. 조직·다른 사람 이야기, 만드는 방법 질문은 기존 AI 답으로 보낸다. */
export function wants(raw) {
  const t = String(raw || '').trim();
  if (/^\/대시보드(\s|$)/.test(t)) return true;
  if (!t || t.startsWith('/') || t.length > 200 || OTHERS.test(t) || HOWTO.test(t)) return false;
  if (/대시\s*보드/.test(t)) return true;
  if (!TOPIC.test(t)) return false;
  return /(현황|데이터|종합)\s*분석|한눈에|시각화/.test(t) || (MINE.test(t) && /분석|리포트|그래프|차트/.test(t));
}

export async function ask(text) {
  const typing = M.push({ who: 'bot', kind: 'typing', text: '대시보드를 만드는 중…' });
  globalThis.dispatchEvent(new Event('wh:render'));
  let spec = null, by = '', fail = '';
  try {
    await streamPost('/bot/stream', { text, history: [], dashboard: true }, ev => {
      if (ev.type === 'dashboard') spec = ev.spec;
      else if (ev.type === 'note') M.sys(ev.text);
      else if (ev.type === 'error') fail = ev.message;
      else if (ev.type === 'done') by = ev.by || '';
    });
  } catch (e) {
    if (e.status === 401) { M.remove(typing.id); throw e; }
    fail = e.status ? e.message : '연결이 끊겼습니다. 다시 시도해 주세요.';
  }
  M.remove(typing.id);
  if (!spec) return M.bot('⚠ ' + (fail || '대시보드를 만들지 못했습니다.'));
  show(spec, by);
}
/** 대시보드 카드를 남기고 모달을 연다. v5.0: my AI 답(make_dashboard 도구)에서도 부른다. */
export function show(spec, by = '') {
  const m = M.card({ type: 'dash', spec, by });
  if (S.page === 'my') open(spec, m?.id, true);
}

export function cardHtml(m) {
  const s = m.card.spec || {};
  return `<div class="card" style="width:min(30rem,100%)"><div class="card-k">내 대시보드 · 본인 기준</div><div class="bold">${esc(s.title)}</div>
    <div class="row mt" style="gap:.25rem">${(s.blocks?.length ? s.blocks : (s.topics || []).map(t => ({ topic: t }))).map(b => chip((NAME[b.topic] || b.topic) + (b.view && VIEW_NAME[b.view] ? ' · ' + VIEW_NAME[b.view] : ''))).join('')}</div>
    ${s.layout ? `<div class="small muted mt">${LAYOUT_NAME[s.layout] || ''}${s.compare ? ' · 지난 기간 비교' : ''}${s.focus ? ' · 관점: ' + esc(s.focus) : ''}</div>` : ''}
    <div class="row mt"><button class="btn btn-p" data-act="dash-open" data-mid="${esc(m.id)}">대시보드 열기</button></div>
    <div class="small muted mt">열 때마다 최신 데이터로 보여 드립니다.${m.card.by ? ` · 구성: ${esc(m.card.by)}` : ''}</div></div>`;
}

// ---------- 상태 ----------
let D = null, seq = 0;       // { spec, data, today, state, err, table, ai:{state,lines,why,by}, back }
export const isOpen = () => !!D;
export function close() { const back = D?.back; D = null; seq++; paint(); if (back) document.querySelector(`[data-act="dash-open"][data-mid="${CSS.escape(back)}"]`)?.focus({ preventScroll: true }); }

function open(spec, mid, first = false) {
  D = { spec: { ...spec }, data: null, state: 'load', table: false, ai: { state: 'idle' }, back: mid };
  paint();
  setTimeout(() => document.getElementById('dash-x')?.focus(), 0);
  return load(first);
}
async function load(withAi = false) {
  const my = ++seq;
  D.state = 'load'; D.ai = { state: 'idle' };
  paint();
  try {
    const r = await post('/me/dashboard', D.spec);
    if (my !== seq || !D) return;
    Object.assign(D, { spec: r.spec, data: r.data, today: r.today, can: r.can_insight, state: 'ok' });
  } catch (e) {
    if (my !== seq || !D) return;
    D.state = 'fail'; D.err = e.message;
  }
  paint();
  if (withAi && D.state === 'ok' && D.can) insight();
}
async function insight() {
  const my = seq;
  D.ai = { state: 'load' }; paint();
  let r;
  try { r = await post('/me/dashboard/insight', D.spec); } catch (e) { r = { lines: [], why: e.message }; }
  if (my !== seq || !D) return;
  D.ai = { state: 'ok', ...r }; paint();
}

/** 모달만 다시 그린다. 스크롤과 초점은 그대로 둔다. */
function paint() {
  const root = document.getElementById('dash-root');
  if (!root) return;
  const top = document.getElementById('dash-body')?.scrollTop || 0, f = root.contains(document.activeElement) ? document.activeElement.id : '';
  root.innerHTML = html();
  const b = document.getElementById('dash-body');
  if (b) b.scrollTop = top;
  if (f) document.getElementById(f)?.focus({ preventScroll: true });
}
let kept = 0;
export function modalHtml() {
  if (D && !document.getElementById('dash-root')) { D = null; seq++; }      // 다른 탭에 다녀오면 닫힌 상태로 시작
  kept = document.getElementById('dash-body')?.scrollTop || 0; return `<div id="dash-root">${html()}</div>`;
}
export function afterRender() { const b = document.getElementById('dash-body'); if (b) b.scrollTop = kept; }

export function act(a, el) {
  if (a === 'dash-open') { const m = M.find(el.dataset.mid); if (m?.card?.spec) open(m.card.spec, m.id); }
  else if (a === 'dash-close') close();
  else if (!D) return;
  else if (a === 'dash-period') {
    const p = el.dataset.p;
    D.spec = { ...D.spec, period: p, title: '', from: '', to: '' };     // 모양(블록·배치·색·비교·관점)은 그대로, 제목은 서버가 기간에 맞게 다시 붙인다
    load();
  } else if (a === 'dash-table') { D.table = !D.table; paint(); }
  else if (a === 'dash-ai') insight();
  else if (a === 'dash-retry') load();
}

// ---------- 부품 ----------
// v5.1 블록마다 고른 표현(view)·크기(size), 배치(layout), 강조색(accent), 이전 기간 비교(compare)로 조립한다. 숫자는 서버 값 그대로.
const VIEW_NAME = { bar: '막대', line: '추이', donut: '구성비', table: '표', kpi: '숫자', list: '목록', summary: '요약', cards: '카드' };
const LAYOUT_NAME = { grid: '바둑판', focus: '한 가지 크게', report: '보고서형', compact: '숫자 위주' };
const pane = (key, sub, body, size = 'm') => `<section class="dash-card d-${key} sz-${size}" aria-label="${NAME[key]}"><h3>${NAME[key]}${sub ? `<span class="small muted">${sub}</span>` : ''}</h3>${body}</section>`;
const none = t => `<div class="small muted dash-none">${t}</div>`;
const list = rows => `<ul class="dash-list">${rows.join('')}</ul>`;
const li = (when, text, end = '') => `<li><span class="tabular muted dl-w">${when}</span><span class="dl-t">${text}</span>${end}</li>`;
const table = (heads, rows) => `<div class="dash-tb"><table><thead><tr>${heads.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => (i ? `<td class="tabular">${c}</td>` : `<th scope="row">${c}</th>`)).join('')}</tr>`).join('')}</tbody></table></div>`;
const tipSide = (i, n) => (i < n / 3 ? ' l' : i >= n * 2 / 3 ? ' r' : '');

/** 이전 기간 대비: "지난 기간 12.0 · ▲ 3.2". 색 대신 화살표와 글자로(좋고 나쁨은 단정하지 않음). */
function delta(cur, prev, fmt) {
  if (prev == null) return '';
  const d = Math.round((cur - prev) * 100) / 100;
  return `<span class="dash-d">지난 기간 ${fmt(prev)} · ${d > 0 ? '▲ ' + fmt(d) : d < 0 ? '▼ ' + fmt(-d) : '변화 없음'}</span>`;
}

/** 가로 막대(한 가지 색, 값은 막대 옆 글자로). */
function hbars(rows, fmt) {
  const max = Math.max(...rows.map(r => r.v), 1);
  return `<div class="dash-hb">${rows.map(r => `<div class="hb"><span class="hb-k trunc" title="${esc(r.k)}">${esc(r.k)}</span><span class="hb-t"><i style="width:${Math.max(0, r.v / max * 100)}%"></i></span><b class="tabular">${fmt(r.v)}</b></div>`).join('')}</div>`;
}
/** 구성비 도넛: 4조각 + 그 외(회색). 조각 사이 2px 틈, 이름·값·비율은 옆 범례에 글자로(색만으로 구분하지 않음). */
function donut(rows, fmt, label = '') {
  if (!rows.some(r => r.v > 0)) return none('나눌 값이 없습니다.');
  const rest = rows.slice(4).reduce((s, r) => s + Math.max(0, r.v), 0);      // 색은 항목 자리를 따른다(빈 조각이 빠져도 다른 항목 색이 바뀌지 않게)
  const parts = [...rows.slice(0, 4).map((r, i) => ({ ...r, c: 'c' + (i + 1) })).filter(r => r.v > 0), ...(rest ? [{ k: '그 외', v: rest, c: 'cx' }] : [])];
  const tot = parts.reduce((s, r) => s + r.v, 0), gap = parts.length > 1 ? 1.2 : 0;
  let at = 0;
  const segs = parts.map(r => {
    const len = r.v / tot * 100, seg = `<circle class="dn ${r.c}" r="15.915" cx="21" cy="21" pathLength="100" stroke-dasharray="${Math.max(0.01, len - gap)} ${100 - Math.max(0.01, len - gap)}" stroke-dashoffset="${25 - at}"><title>${esc(r.k)} ${fmt(r.v)} (${Math.round(len)}%)</title></circle>`;
    at += len; return seg;
  }).join('');
  return `<div class="dash-dn"><svg viewBox="0 0 42 42" role="img" aria-label="${esc(label)} 구성비">${segs}<text x="21" y="22.6" text-anchor="middle" class="dn-t">${esc(fmt(tot))}</text></svg>
    <ul class="dn-lg">${parts.map(r => `<li><i class="sw ${r.c}"></i><span class="trunc" title="${esc(r.k)}">${esc(r.k)}</span><b class="tabular">${fmt(r.v)}</b><span class="muted tabular">${Math.round(r.v / tot * 100)}%</span></li>`).join('')}</ul></div>`;
}
/** 큰 숫자 묶음(kpi 표현): [[이름, 값, 보조]] */
const nums = rows => `<div class="dash-nums">${rows.map(([k, v, sub]) => `<div><span class="small muted">${k}</span><b>${v}</b>${sub ? `<span class="small muted">${sub}</span>` : ''}</div>`).join('')}</div>`;

const barName = (a, b) => (a.unit === 'day' ? md(b.d) : b.d === mondayOf(D.today) ? '이번 주(진행 중)' : `${+b.d.slice(5, 7)}/${+b.d.slice(8)}~${+addDays(b.d, 6).slice(5, 7)}/${+addDays(b.d, 6).slice(8)}`);
const barX = (a, b) => (a.unit === 'day' ? `${+b.d.slice(8)}<br>${DOW[dow(b.d)]}` : b.d === mondayOf(D.today) ? '이번 주' : `${+b.d.slice(5, 7)}/${+b.d.slice(8)}`);
function attTable(a) {
  const goal = a.bars.some(b => b.goal);
  return table([a.unit === 'day' ? '날짜' : '주', '실근무', '초과', ...(goal ? ['소정'] : [])], a.bars.map(b => [barName(a, b), n1(b.v) + 'h', n1(b.ot) + 'h', ...(goal ? [b.goal ? n1(b.goal) + 'h' : '-'] : [])]));
}
/** 세로 막대: 날짜별(2주까지) 또는 주별. 소정은 짧은 가로선. 막대가 적을 때만 값을 적고 나머지는 누르거나 올리면 보인다. */
function columns(a) {
  const max = Math.max(...a.bars.map(b => Math.max(b.v, b.goal || 0)), 1) * 1.08, few = a.bars.length <= 8, goal = a.bars.some(b => b.goal);
  const every = Math.ceil(a.bars.length / 8);
  return `<div class="dash-cols" role="group" aria-label="${a.unit === 'day' ? '날짜별' : '주별'} 실근무 시간">${a.bars.map((b, i) => {
    const tip = `${barName(a, b)} · ${n1(b.v)}시간${b.ot ? ` · 초과 ${n1(b.ot)}` : ''}${b.goal ? ` · 소정 ${n1(b.goal)}` : ''}`;
    return `<div class="dc${tipSide(i, a.bars.length)}" tabindex="0" role="img" aria-label="${tip}" data-tip="${tip}"><span class="dc-p">${few && b.v ? `<b class="tabular" style="bottom:${b.v / max * 100}%">${n1(b.v)}</b>` : ''}<i style="height:${b.v / max * 100}%"></i>${b.goal ? `<u style="bottom:${b.goal / max * 100}%"></u>` : ''}</span><span class="dc-x small muted">${i % every || (every > 1 && i === a.bars.length - 2) ? '' : barX(a, b)}</span></div>`;
  }).join('')}</div>${goal ? '<div class="dash-lg small muted"><span><i class="lg-b"></i>실근무</span><span><i class="lg-g"></i>소정(온전한 주만)</span></div>' : ''}`;
}
/** 추이 선: 2px 선 + 8px 점(누르거나 올리면 값). 마지막 점에만 값을 적는다. 소정은 점선. */
function line(a) {
  const n = a.bars.length, max = Math.max(...a.bars.map(b => Math.max(b.v, b.goal || 0)), 1) * 1.15;
  const x = i => (n === 1 ? 50 : 4 + i * 92 / (n - 1)), y = v => 92 - v / max * 84;
  const pts = a.bars.map((b, i) => `${x(i)},${y(b.v)}`).join(' ');
  const gpts = a.bars.map((b, i) => (b.goal ? `${x(i)},${y(b.goal)}` : null)).filter(Boolean).join(' ');
  const every = Math.ceil(n / 8), last = a.bars[n - 1];
  return `<div class="dash-ln" role="group" aria-label="${a.unit === 'day' ? '날짜별' : '주별'} 실근무 추이"><div class="ln-p">
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><line class="ln-base" x1="0" x2="100" y1="92" y2="92"/>${gpts ? `<polyline class="ln-g" points="${gpts}"/>` : ''}<polyline class="ln-l" points="${pts}"/></svg>
    ${a.bars.map((b, i) => { const tip = `${barName(a, b)} · ${n1(b.v)}시간${b.ot ? ` · 초과 ${n1(b.ot)}` : ''}`; return `<span class="lp${tipSide(i, n)}" style="left:${x(i)}%;top:${y(b.v)}%" tabindex="0" role="img" aria-label="${tip}" data-tip="${tip}"></span>`; }).join('')}
    <b class="ln-v tabular" style="left:${x(n - 1)}%;top:${y(last.v)}%">${n1(last.v)}</b></div>
    <div class="ln-x small muted">${a.bars.map((b, i) => `<span style="left:${x(i)}%">${i % every && i !== n - 1 ? '' : barX(a, b)}</span>`).join('')}</div></div>
    ${gpts ? '<div class="dash-lg small muted"><span><i class="lg-b"></i>실근무</span><span><i class="lg-g dashed"></i>소정(온전한 주만)</span></div>' : ''}`;
}
const otHours = t => { const [f, e] = String(t).split('~'); const m = s => +s.slice(0, 2) * 60 + +s.slice(3, 5); return f && e ? (m(e) - m(f)) / 60 : 0; };

const stChip = s => chip(s === '대기' ? '신청' : s, s === '승인' ? 'ok' : 'warn');
const todoRows = t => t.items.map(x => li(/^\d{4}-/.test(x.due) ? md(x.due) : esc(x.due || '기한 없음'), esc(x.title) + (x.from ? ` <span class="muted">${esc(x.from)} 지시</span>` : x.to ? ` <span class="muted">→ ${esc(x.to)}</span>` : ''), x.late ? chip('지남', 'bad') : ''));
const pv = (d, k) => d.prev?.[k];
/** 근태 비교: 첫 기록 전 기간은 0시간이 아니라 '기록 없음' */
const attDelta = (a, k, fmt) => (a.prev?.no_record ? '<span class="dash-d">지난 기간은 앱 사용 전이라 기록 없음</span>' : delta(a[k], pv(a, k), fmt));

/** 주제별 표현. 반환: [부제, 본문] */
const VIEW = {
  attendance: (a, v) => {
    if (!a.bars.some(b => b.v)) return ['', none(D.spec.from > D.today ? '아직 오지 않은 기간입니다.' : '이 기간의 근무 기록이 없습니다.')];
    const foot = `<div class="small mt">출근 <b>${a.days}일</b> · 초과 <b>${n1(a.ot_hours)}시간</b> · 지각 <b class="${a.late_days ? 'bad-t' : ''}">${a.late_days}일</b></div>${a.prev ? `<div class="mt">${attDelta(a, 'hours', x => n1(x) + 'h')}</div>` : ''}`;
    const sub = (a.unit === 'day' ? '날짜별' : '주별') + ' 실근무(시간)';
    if (v === 'table') return [sub, attTable(a)];
    if (v === 'kpi') return ['', nums([['실근무', n1(a.hours) + '<small>시간</small>', attDelta(a, 'hours', x => n1(x) + 'h')], ['초과', n1(a.ot_hours) + '<small>시간</small>', attDelta(a, 'ot_hours', x => n1(x) + 'h')], ['출근', a.days + '<small>일</small>', attDelta(a, 'days', x => x + '일')], ['지각', a.late_days + '<small>일</small>', attDelta(a, 'late_days', x => x + '일')]])];
    return [sub + (v === 'line' ? ' 추이' : ''), (v === 'line' ? line(a) : columns(a)) + foot];
  },
  leave: (l, v) => {
    const two = `<div class="dash-two"><div><span class="small muted">연차 잔여</span><b>${n2(l.annual_left)}일</b></div><div><span class="small muted">보상휴가 잔여</span><b>${n1(l.comp_left)}시간</b></div></div>`;
    const rows = l.items.map(x => li(md(x.d), esc(x.label && x.label !== x.type ? `${x.type} ${x.label}` : x.type), stChip(x.status)));
    if (v === 'table') return ['', l.items.length ? table(['날짜', '종류', '상태'], l.items.map(x => [md(x.d), esc(x.label && x.label !== x.type ? `${x.type} ${x.label}` : x.type), esc(x.status === '대기' ? '신청' : x.status)])) : none('이 기간의 휴가가 없습니다.')];
    if (v === 'kpi') return ['', nums([['연차 잔여', n2(l.annual_left) + '<small>일</small>'], ['보상휴가 잔여', n1(l.comp_left) + '<small>시간</small>'], ['승인', l.approved + '<small>건</small>', delta(l.approved, pv(l, 'approved'), x => x + '건')], ['승인 대기', l.waiting + '<small>건</small>']])];
    if (v === 'list') return ['이 기간 신청', rows.length ? list(rows) : none('이 기간의 휴가가 없습니다.')];
    return ['', two + (rows.length ? list(rows) : none('이 기간의 휴가가 없습니다.'))];
  },
  ot: (o, v) => {
    const two = `<div class="dash-two"><div><span class="small muted">승인</span><b>${n1(o.approved_hours)}시간</b></div><div><span class="small muted">승인 대기</span><b>${n1(o.waiting_hours)}시간</b></div></div>${o.prev ? delta(o.approved_hours + o.waiting_hours, pv(o, 'approved_hours') + pv(o, 'waiting_hours'), x => n1(x) + 'h') : ''}`;
    const rows = o.items.map(x => li(md(x.d), `${esc(x.time)} <span class="muted">${esc(x.reason)}</span>`, stChip(x.status)));
    if (!o.items.length) return ['신청 기준', v === 'kpi' ? nums([['연장 신청', '0<small>시간</small>', delta(0, o.prev ? pv(o, 'approved_hours') + pv(o, 'waiting_hours') : null, x => n1(x) + 'h')]]) : none('이 기간의 연장 신청이 없습니다.')];
    if (v === 'table') return ['신청 기준', table(['날짜', '시간', '상태'], o.items.map(x => [md(x.d), esc(x.time), esc(x.status === '대기' ? '신청' : x.status)]))];
    if (v === 'kpi') return ['신청 기준', nums([['승인', n1(o.approved_hours) + '<small>시간</small>'], ['승인 대기', n1(o.waiting_hours) + '<small>시간</small>'], ['건수', o.count + '<small>건</small>', delta(o.count, pv(o, 'count'), x => x + '건')]])];
    if (v === 'list') return ['신청 기준', list(rows)];
    if (v === 'bar') {
      const by = {}; for (const x of o.items) by[x.d] = (by[x.d] || 0) + otHours(x.time);
      return ['날짜별 신청 시간' + (o.count > o.items.length ? ` · 최근 ${o.items.length}건` : ''), two + hbars(Object.entries(by).map(([d, h]) => ({ k: md(d), v: h })), x => n1(x) + 'h')];
    }
    return ['신청 기준', two + list(rows)];
  },
  schedule: (s, v) => {
    if (!s.count) return ['', none('이 기간의 일정이 없습니다.')];
    const next = s.next.length ? `<h4>다가오는 일정</h4>${list(s.next.map(x => li(md(x.d), `${esc(x.time)} ${esc(x.title)}`)))}` : '';
    const dl = s.prev ? `<div class="mt">${delta(s.count, pv(s, 'count'), x => x + '건')}</div>` : '';
    if (v === 'table') return ['종류별 건수', table(['종류', '건수'], s.kinds.map(k => [esc(k.k), k.v + '건']))];
    if (v === 'kpi') return ['', nums([['일정', s.count + '<small>건</small>', delta(s.count, pv(s, 'count'), x => x + '건')], ['가장 많은 종류', esc(s.kinds[0]?.k || '-'), s.kinds[0] ? s.kinds[0].v + '건' : ''], ['다음 일정', s.next[0] ? md(s.next[0].d) : '-', s.next[0] ? esc(s.next[0].title) : '']])];
    if (v === 'list') return ['다가오는 일정', s.next.length ? list(s.next.map(x => li(md(x.d), `${esc(x.time)} ${esc(x.title)}`))) : none('남은 일정이 없습니다.')];
    if (v === 'donut') return ['종류별 구성비', donut(s.kinds, x => x + '건', '일정') + dl];
    return ['종류별 건수', hbars(s.kinds, x => x + '건') + dl + next];
  },
  todo: (t, v) => {
    if (t.open + t.done === 0) return ['지금 기준', none('등록한 투두가 없습니다.')];
    if (v === 'table') return ['지금 기준', t.items.length ? table(['기한', '할 일', '상태'], t.items.map(x => [/^\d{4}-/.test(x.due) ? md(x.due) : esc(x.due || '기한 없음'), esc(x.title), x.late ? '지남' : '남음'])) : none('남은 투두가 없습니다.')];
    if (v === 'kpi') return ['지금 기준', nums([['남은 투두', t.open + '<small>건</small>'], ['기한 지남', `<span class="${t.late ? 'bad-t' : ''}">${t.late}</span><small>건</small>`], ['오늘 마감', t.today + '<small>건</small>'], ['완료', t.done + '<small>건</small>']])];
    if (v === 'donut') return ['지금 기준 · 상태 비율', donut([{ k: '남음(기한 전)', v: t.open - t.late }, { k: '기한 지남', v: t.late }, { k: '완료', v: t.done }], x => x + '건', '투두')];
    const rows = t.items.length ? list(todoRows(t)) + (t.open > t.items.length ? `<div class="small muted">외 ${t.open - t.items.length}건</div>` : '') : none('남은 투두가 없습니다.');
    if (v === 'list') return ['지금 기준 · 남은 일', rows];
    return ['지금 기준', `<div class="dash-two"><div><span class="small muted">기한 지남</span><b class="${t.late ? 'bad-t' : ''}">${t.late}건</b></div><div><span class="small muted">오늘 마감</span><b>${t.today}건</b></div><div><span class="small muted">완료</span><b>${t.done}건</b></div></div>` + rows];
  },
  pjt: (p, v) => {
    if (!p.items.length) return ['지금 기준', none('투입된 진행 중 PJT가 없습니다.')];
    if (v === 'table') return ['지금 기준', table(['PJT', '역할', '단계', '예산 소진', '내 할일', '승인 대기'], p.items.map(r => [esc(r.title), esc(r.role), esc(r.phase), r.pct + '%', r.my_tasks, r.approvals]))];
    if (v === 'kpi') return ['지금 기준', nums([['진행 중 PJT', p.count + '<small>개</small>'], ['내 할일', p.items.reduce((s, r) => s + r.my_tasks, 0) + '<small>건</small>'], ['지난 할일', p.items.reduce((s, r) => s + r.late_tasks, 0) + '<small>건</small>'], ['내 승인 대기', p.items.reduce((s, r) => s + r.approvals, 0) + '<small>건</small>']])];
    if (v === 'bar') {
      const warn = p.items.filter(r => r.warn);
      return ['지금 기준 · 예산 소진율', hbars(p.items.map(r => ({ k: r.title, v: r.pct })), x => x + '%') + (warn.length ? `<div class="small mt">⚠ 80% 넘은 항목 있음: ${warn.map(r => esc(r.title)).join(', ')}</div>` : '')];
    }
    return ['지금 기준 · 예산 소진율', p.items.map(r => `<div class="dash-pj"><div class="row" style="flex-wrap:nowrap;gap:.4rem"><b class="grow trunc" title="${esc(r.title)}">${esc(r.title)}</b>${r.warn ? chip('⚠ 80% 넘은 항목 있음', 'warn') : ''}</div>
      <div class="hb"><span class="hb-t m"><i style="width:${Math.min(100, r.pct)}%"></i></span><b class="tabular">${r.pct}%</b></div>
      <div class="small muted">${esc(r.role || '-')} · ${esc(r.phase || '-')} · 내 할일 ${r.my_tasks}건${r.late_tasks ? ` <span class="bad-t">(지남 ${r.late_tasks})</span>` : ''}${r.approvals ? ` · <b>내 승인 대기 ${r.approvals}건</b>` : ''}</div></div>`).join('')];
  },
  expense: (e, v) => {
    if (!e.count) return ['', v === 'kpi' ? nums([['경비', '0<small>원</small>', delta(0, pv(e, 'total'), won)]]) : none('이 기간의 경비가 없습니다.')];
    const dl = e.prev ? `<div class="mt">${delta(e.total, pv(e, 'total'), won)}</div>` : '';
    if (v === 'table') return ['항목별 금액', table(['항목', '금액'], e.by.map(b => [esc(b.k), won(b.v)]))];
    if (v === 'kpi') return ['', nums([['합계', Number(e.total).toLocaleString('ko-KR') + '<small>원</small>', delta(e.total, pv(e, 'total'), won)], ['건수', e.count + '<small>건</small>', delta(e.count, pv(e, 'count'), x => x + '건')], ['가장 큰 항목', esc(e.by[0]?.k || '-'), e.by[0] ? won(e.by[0].v) : '']])];
    if (v === 'donut') return ['항목별 구성비', donut(e.by, won, '경비') + dl];
    return ['항목별 금액', hbars(e.by, won) + dl];
  },
};
const KPI = {
  attendance: a => ['실근무', n1(a.hours) + '<small>시간</small>', a.prev ? attDelta(a, 'hours', x => n1(x) + 'h') : `출근 ${a.days}일`],
  leave: l => ['연차 잔여', n2(l.annual_left) + '<small>일</small>', l.waiting ? `승인 대기 ${l.waiting}건` : `이 기간 승인 ${l.approved}건`],
  ot: o => ['연장 신청', n1(o.approved_hours + o.waiting_hours) + '<small>시간</small>', o.prev ? delta(o.approved_hours + o.waiting_hours, pv(o, 'approved_hours') + pv(o, 'waiting_hours'), x => n1(x) + 'h') : `${o.count}건`],
  schedule: s => ['일정', s.count + '<small>건</small>', s.prev ? delta(s.count, pv(s, 'count'), x => x + '건') : s.next.length ? `다음 ${md(s.next[0].d)}` : '남은 일정 없음'],
  todo: t => ['남은 투두', t.open + '<small>건</small>', t.late ? `<span class="bad-t">기한 지남 ${t.late}건</span>` : '기한 지난 것 없음'],
  pjt: p => ['진행 중 PJT', p.count + '<small>개</small>', `내 할일 ${p.items.reduce((s, r) => s + r.my_tasks, 0)}건`],
  expense: e => ['경비', Number(e.total).toLocaleString('ko-KR') + '<small>원</small>', e.prev ? delta(e.total, pv(e, 'total'), won) : `${e.count}건`],
};

function aiBox() {
  const a = D.ai, focus = D.spec.focus ? `<span class="small muted">관점: ${esc(D.spec.focus)}</span>` : '';
  if (a.state === 'load') return '<div class="dash-ai small muted" role="status">AI가 숫자를 읽고 있습니다…</div>';
  if (a.state === 'ok') return a.lines?.length
    ? `<div class="dash-ai"><div class="card-k">AI 해설 ${focus}</div><ul>${a.lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul><div class="small muted">${esc(a.by || '')}</div></div>`
    : `<div class="dash-ai small muted">${esc(a.why || '')}</div>`;
  return D.can ? `<div class="dash-ai row"><span class="small muted grow">집계 숫자와 PJT 이름만 AI로 보내 해설을 받습니다.${D.spec.focus ? ' 관점: ' + esc(D.spec.focus) : ''}</span><button class="btn" id="dash-aib" data-act="dash-ai">AI 해설 보기</button></div>`
    : '<div class="dash-ai small muted">설정 › 내 계정 › \'my AI 서버 조회 허용\'을 켜면 AI 해설을 볼 수 있습니다.</div>';
}

/** 블록 목록(서버가 정리한 spec.blocks, 예전 카드는 topics 만 있음) → 배치에 맞춘 크기 */
function blocks() {
  const s = D.spec, raw = s.blocks?.length ? s.blocks : s.topics.map(t => ({ topic: t, view: '', size: 'm' }));
  return raw.filter(b => D.data[b.topic]).map((b, i) => ({ ...b, size: s.layout === 'report' ? 'l' : s.layout === 'compact' ? 's' : s.layout === 'focus' ? (i ? 's' : 'l') : b.size || 'm' }));
}

function html() {
  if (!D) return '';
  const s = D.spec, ps = PERIODS.some(p => p[0] === s.period) ? PERIODS : [[s.period, EXTRA[s.period] || '선택 기간'], ...PERIODS];
  const bl = D.data ? blocks() : [];
  const kpiTopics = bl.filter(b => b.view !== 'kpi').map(b => b.topic);
  const grid = `<div class="dash-grid">${bl.map(b => { const [sub, body] = VIEW[b.topic](D.data[b.topic], D.table ? 'table' : b.view); return pane(b.topic, sub, body, b.size); }).join('')}</div>`;
  const kpis = `<div class="dash-kpis">${kpiTopics.map(t => { const [k, v, sub] = KPI[t](D.data[t]); return `<div class="dash-kpi"><span class="small muted">${k}</span><b>${v}</b><span class="small muted">${sub}</span></div>`; }).join('')}</div>`;
  const body = D.state === 'load' && !D.data ? '<div class="spin-wrap" role="status"><div class="spin" aria-hidden="true"></div><div class="small muted">데이터를 모으는 중…</div></div>'
    : D.state === 'fail' ? `<div class="center" style="padding:2rem"><div class="mb">⚠ ${esc(D.err)}</div><button class="btn" data-act="dash-retry">다시 시도</button></div>`
      : (s.layout === 'report' ? `${aiBox()}${kpis}${grid}` : `${kpiTopics.length ? kpis : ''}${aiBox()}${grid}`);
  const shape = `${LAYOUT_NAME[s.layout] || LAYOUT_NAME.grid}${s.compare ? ' · 지난 기간 비교' : ''}`;
  return `<div class="sheet-back" data-act="dash-close" aria-hidden="true"></div>
  <div class="demo-view dash-view lay-${esc(s.layout || 'grid')} acc-${esc(s.accent || 'green')}" role="dialog" aria-modal="true" aria-label="${esc(s.title || '내 대시보드')}">
    <div class="sheet-head"><div class="grow" style="min-width:0"><div class="bold trunc">${esc(s.title || '내 대시보드')}</div><div class="small muted trunc">${esc(S.user?.name || '')} 본인 기준${D.data && s.from ? ` · ${md(s.from)}~${md(s.to)}` : ''} · ${shape}</div></div>
      <button class="btn" id="dash-x" data-act="dash-close" data-esc="1" aria-label="대시보드 닫기">✕</button></div>
    <div class="dash-bar"><div class="dash-ps" role="group" aria-label="기간">${ps.map(([k, n]) => `<button class="tab${k === s.period ? ' on' : ''}" id="dash-p-${k}" data-act="dash-period" data-p="${k}" aria-pressed="${k === s.period}">${n}</button>`).join('')}</div><button class="btn tiny" id="dash-tb" data-act="dash-table" aria-pressed="${D.table}">${D.table ? '그래프로 보기' : '표로 보기'}</button></div>
    <div id="dash-body" class="dash-body${D.state === 'load' && D.data ? ' dim' : ''}" tabindex="-1">${body}</div>
    <div class="dash-foot"><button class="btn" data-act="page" data-id="att">캘린더/근태로 이동 →</button>${s.topics.includes('pjt') ? '<button class="btn" data-act="page" data-id="pjt">PJT로 이동 →</button>' : ''}</div></div>`;
}
