/**
 * my AI 맞춤 대시보드: "이번 달 근태랑 PJT 현황 분석해 줘"처럼 요청하면 뜨는 모달. 항상 본인 기준이다.
 * AI 는 주제·기간(spec)만 고르고, 숫자는 서버(/me/dashboard)가 계산하며, 화면은 아래 부품으로 조립한다.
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
  const m = M.card({ type: 'dash', spec, by });
  if (S.page === 'my') open(spec, m?.id, true);
}

export function cardHtml(m) {
  const s = m.card.spec || {};
  return `<div class="card" style="width:min(30rem,100%)"><div class="card-k">내 대시보드 · 본인 기준</div><div class="bold">${esc(s.title)}</div>
    <div class="row mt" style="gap:.25rem">${(s.topics || []).map(t => chip(NAME[t] || t)).join('')}</div>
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
    D.spec = { topics: D.spec.topics, period: p, title: '' };     // 제목은 서버가 기간에 맞게 다시 붙인다
    load();
  } else if (a === 'dash-table') { D.table = !D.table; paint(); }
  else if (a === 'dash-ai') insight();
  else if (a === 'dash-retry') load();
}

// ---------- 부품 ----------
const pane = (key, sub, body) => `<section class="dash-card d-${key}" aria-label="${NAME[key]}"><h3>${NAME[key]}${sub ? `<span class="small muted">${sub}</span>` : ''}</h3>${body}</section>`;
const none = t => `<div class="small muted dash-none">${t}</div>`;
const list = rows => `<ul class="dash-list">${rows.join('')}</ul>`;
const li = (when, text, end = '') => `<li><span class="tabular muted dl-w">${when}</span><span class="dl-t">${text}</span>${end}</li>`;
const table = (heads, rows) => `<div class="dash-tb"><table><thead><tr>${heads.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => (i ? `<td class="tabular">${c}</td>` : `<th scope="row">${c}</th>`)).join('')}</tr>`).join('')}</tbody></table></div>`;

/** 가로 막대(한 가지 색, 값은 막대 옆 글자로). */
function hbars(rows, fmt) {
  const max = Math.max(...rows.map(r => r.v), 1);
  return `<div class="dash-hb">${rows.map(r => `<div class="hb"><span class="hb-k trunc" title="${esc(r.k)}">${esc(r.k)}</span><span class="hb-t"><i style="width:${Math.max(0, r.v / max * 100)}%"></i></span><b class="tabular">${fmt(r.v)}</b></div>`).join('')}</div>`;
}
/** 세로 막대: 날짜별(2주까지) 또는 주별. 소정은 짧은 가로선. 막대가 적을 때만 값을 적고 나머지는 누르거나 올리면 보인다. */
function columns(a) {
  const day = a.unit === 'day', max = Math.max(...a.bars.map(b => Math.max(b.v, b.goal || 0)), 1) * 1.08, few = a.bars.length <= 8;
  const now = b => !day && b.d === mondayOf(D.today);
  const name = b => (day ? md(b.d) : now(b) ? '이번 주(진행 중)' : `${+b.d.slice(5, 7)}/${+b.d.slice(8)}~${+addDays(b.d, 6).slice(5, 7)}/${+addDays(b.d, 6).slice(8)}`);
  const goal = a.bars.some(b => b.goal);
  const heads = [day ? '날짜' : '주', '실근무', '초과', ...(goal ? ['소정'] : [])];
  if (D.table) return table(heads, a.bars.map(b => [name(b), n1(b.v) + 'h', n1(b.ot) + 'h', ...(goal ? [b.goal ? n1(b.goal) + 'h' : '-'] : [])]));
  const every = Math.ceil(a.bars.length / 8);
  return `<div class="dash-cols" role="group" aria-label="${day ? '날짜별' : '주별'} 실근무 시간">${a.bars.map((b, i) => {
    const tip = `${name(b)} · ${n1(b.v)}시간${b.ot ? ` · 초과 ${n1(b.ot)}` : ''}${b.goal ? ` · 소정 ${n1(b.goal)}` : ''}`;
    const side = i < a.bars.length / 3 ? ' l' : i >= a.bars.length * 2 / 3 ? ' r' : '';
    return `<div class="dc${side}" tabindex="0" role="img" aria-label="${tip}" data-tip="${tip}"><span class="dc-p">${few && b.v ? `<b class="tabular" style="bottom:${b.v / max * 100}%">${n1(b.v)}</b>` : ''}<i style="height:${b.v / max * 100}%"></i>${b.goal ? `<u style="bottom:${b.goal / max * 100}%"></u>` : ''}</span><span class="dc-x small muted">${now(b) ? '이번 주' : i % every || (every > 1 && i === a.bars.length - 2) ? '' : day ? `${+b.d.slice(8)}<br>${DOW[dow(b.d)]}` : `${+b.d.slice(5, 7)}/${+b.d.slice(8)}`}</span></div>`;
  }).join('')}</div>${goal ? '<div class="dash-lg small muted"><span><i class="lg-b"></i>실근무</span><span><i class="lg-g"></i>소정(온전한 주만)</span></div>' : ''}`;
}

const stChip = s => chip(s === '대기' ? '신청' : s, s === '승인' ? 'ok' : 'warn');
const PART = {
  attendance: a => pane('attendance', a.unit === 'day' ? '날짜별 실근무(시간)' : '주별 실근무(시간)', a.bars.some(b => b.v)
    ? columns(a) + `<div class="small mt">출근 <b>${a.days}일</b> · 초과 <b>${n1(a.ot_hours)}시간</b> · 지각 <b class="${a.late_days ? 'bad-t' : ''}">${a.late_days}일</b></div>` : none(D.spec.from > D.today ? '아직 오지 않은 기간입니다.' : '이 기간의 근무 기록이 없습니다.')),
  leave: l => pane('leave', '', `<div class="dash-two"><div><span class="small muted">연차 잔여</span><b>${n2(l.annual_left)}일</b></div><div><span class="small muted">보상휴가 잔여</span><b>${n1(l.comp_left)}시간</b></div></div>`
    + (l.items.length ? list(l.items.map(x => li(md(x.d), esc(x.label && x.label !== x.type ? `${x.type} ${x.label}` : x.type), stChip(x.status)))) : none('이 기간의 휴가가 없습니다.'))),
  ot: o => pane('ot', '신청 기준', `<div class="dash-two"><div><span class="small muted">승인</span><b>${n1(o.approved_hours)}시간</b></div><div><span class="small muted">승인 대기</span><b>${n1(o.waiting_hours)}시간</b></div></div>`
    + (o.items.length ? list(o.items.map(x => li(md(x.d), `${esc(x.time)} <span class="muted">${esc(x.reason)}</span>`, stChip(x.status)))) : none('이 기간의 연장 신청이 없습니다.'))),
  schedule: s => pane('schedule', '종류별 건수', s.count
    ? (D.table ? table(['종류', '건수'], s.kinds.map(k => [esc(k.k), k.v + '건'])) : hbars(s.kinds, v => v + '건')) + (s.next.length ? `<h4>다가오는 일정</h4>${list(s.next.map(x => li(md(x.d), `${esc(x.time)} ${esc(x.title)}`)))}` : '') : none('이 기간의 일정이 없습니다.')),
  todo: t => pane('todo', '지금 기준', t.open + t.done === 0 ? none('등록한 투두가 없습니다.')
    : `<div class="dash-two"><div><span class="small muted">기한 지남</span><b class="${t.late ? 'bad-t' : ''}">${t.late}건</b></div><div><span class="small muted">오늘 마감</span><b>${t.today}건</b></div><div><span class="small muted">완료</span><b>${t.done}건</b></div></div>`
    + (t.items.length ? list(t.items.map(x => li(/^\d{4}-/.test(x.due) ? md(x.due) : esc(x.due || '기한 없음'), esc(x.title) + (x.from ? ` <span class="muted">${esc(x.from)} 지시</span>` : x.to ? ` <span class="muted">→ ${esc(x.to)}</span>` : ''), x.late ? chip('지남', 'bad') : ''))) + (t.open > t.items.length ? `<div class="small muted">외 ${t.open - t.items.length}건</div>` : '') : none('남은 투두가 없습니다.'))),
  pjt: p => pane('pjt', '지금 기준 · 예산 소진율', !p.items.length ? none('투입된 진행 중 PJT가 없습니다.')
    : D.table ? table(['PJT', '역할', '단계', '예산 소진', '내 할일', '승인 대기'], p.items.map(r => [esc(r.title), esc(r.role), esc(r.phase), r.pct + '%', r.my_tasks, r.approvals]))
    : p.items.map(r => `<div class="dash-pj"><div class="row" style="flex-wrap:nowrap;gap:.4rem"><b class="grow trunc" title="${esc(r.title)}">${esc(r.title)}</b>${r.warn ? chip('⚠ 80% 넘은 항목 있음', 'warn') : ''}</div>
      <div class="hb"><span class="hb-t m"><i style="width:${Math.min(100, r.pct)}%"></i></span><b class="tabular">${r.pct}%</b></div>
      <div class="small muted">${esc(r.role || '-')} · ${esc(r.phase || '-')} · 내 할일 ${r.my_tasks}건${r.late_tasks ? ` <span class="bad-t">(지남 ${r.late_tasks})</span>` : ''}${r.approvals ? ` · <b>내 승인 대기 ${r.approvals}건</b>` : ''}</div></div>`).join('')),
  expense: e => pane('expense', '항목별 금액', e.count ? (D.table ? table(['항목', '금액'], e.by.map(b => [esc(b.k), won(b.v)])) : hbars(e.by, won)) : none('이 기간의 경비가 없습니다.')),
};
const KPI = {
  attendance: a => ['실근무', n1(a.hours) + '<small>시간</small>', `출근 ${a.days}일`],
  leave: l => ['연차 잔여', n2(l.annual_left) + '<small>일</small>', l.waiting ? `승인 대기 ${l.waiting}건` : `이 기간 승인 ${l.approved}건`],
  ot: o => ['연장 신청', n1(o.approved_hours + o.waiting_hours) + '<small>시간</small>', `${o.count}건`],
  schedule: s => ['일정', s.count + '<small>건</small>', s.next.length ? `다음 ${md(s.next[0].d)}` : '남은 일정 없음'],
  todo: t => ['남은 투두', t.open + '<small>건</small>', t.late ? `<span class="bad-t">기한 지남 ${t.late}건</span>` : '기한 지난 것 없음'],
  pjt: p => ['진행 중 PJT', p.count + '<small>개</small>', `내 할일 ${p.items.reduce((s, r) => s + r.my_tasks, 0)}건`],
  expense: e => ['경비', Number(e.total).toLocaleString('ko-KR') + '<small>원</small>', `${e.count}건`],
};

function aiBox() {
  const a = D.ai;
  if (a.state === 'load') return '<div class="dash-ai small muted" role="status">AI가 숫자를 읽고 있습니다…</div>';
  if (a.state === 'ok') return a.lines?.length
    ? `<div class="dash-ai"><div class="card-k">AI 해설</div><ul>${a.lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul><div class="small muted">${esc(a.by || '')}</div></div>`
    : `<div class="dash-ai small muted">${esc(a.why || '')}</div>`;
  return D.can ? '<div class="dash-ai row"><span class="small muted grow">집계 숫자와 PJT 이름만 AI로 보내 해설을 받습니다.</span><button class="btn" id="dash-aib" data-act="dash-ai">AI 해설 보기</button></div>'
    : '<div class="dash-ai small muted">설정 › 내 계정 › \'my AI 서버 조회 허용\'을 켜면 AI 해설을 볼 수 있습니다.</div>';
}

function html() {
  if (!D) return '';
  const s = D.spec, ps = PERIODS.some(p => p[0] === s.period) ? PERIODS : [[s.period, EXTRA[s.period] || '선택 기간'], ...PERIODS];
  const body = D.state === 'load' && !D.data ? '<div class="spin-wrap" role="status"><div class="spin" aria-hidden="true"></div><div class="small muted">데이터를 모으는 중…</div></div>'
    : D.state === 'fail' ? `<div class="center" style="padding:2rem"><div class="mb">⚠ ${esc(D.err)}</div><button class="btn" data-act="dash-retry">다시 시도</button></div>`
      : `<div class="dash-kpis">${s.topics.filter(t => D.data[t]).map(t => { const [k, v, sub] = KPI[t](D.data[t]); return `<div class="dash-kpi"><span class="small muted">${k}</span><b>${v}</b><span class="small muted">${sub}</span></div>`; }).join('')}</div>
      ${aiBox()}<div class="dash-grid">${s.topics.filter(t => D.data[t]).map(t => PART[t](D.data[t])).join('')}</div>`;
  return `<div class="sheet-back" data-act="dash-close" aria-hidden="true"></div>
  <div class="demo-view dash-view" role="dialog" aria-modal="true" aria-label="${esc(s.title || '내 대시보드')}">
    <div class="sheet-head"><div class="grow" style="min-width:0"><div class="bold trunc">${esc(s.title || '내 대시보드')}</div><div class="small muted trunc">${esc(S.user?.name || '')} 본인 기준${D.data && s.from ? ` · ${md(s.from)}~${md(s.to)}` : ''}</div></div>
      <button class="btn" id="dash-x" data-act="dash-close" data-esc="1" aria-label="대시보드 닫기">✕</button></div>
    <div class="dash-bar"><div class="dash-ps" role="group" aria-label="기간">${ps.map(([k, n]) => `<button class="tab${k === s.period ? ' on' : ''}" id="dash-p-${k}" data-act="dash-period" data-p="${k}" aria-pressed="${k === s.period}">${n}</button>`).join('')}</div><button class="btn tiny" id="dash-tb" data-act="dash-table" aria-pressed="${D.table}">${D.table ? '그래프로 보기' : '표로 보기'}</button></div>
    <div id="dash-body" class="dash-body${D.state === 'load' && D.data ? ' dim' : ''}" tabindex="-1">${body}</div>
    <div class="dash-foot"><button class="btn" data-act="page" data-id="att">캘린더/근태로 이동 →</button>${s.topics.includes('pjt') ? '<button class="btn" data-act="page" data-id="pjt">PJT로 이동 →</button>' : ''}</div></div>`;
}
