/**
 * PJT수행: 좌측 프로젝트·스레드 목록 · 중앙 대화방 · 우측 패널(승인 대기·단계·예산 게이지·발주·투입 인력·칸반·내 권한).
 * 명령: /할일 @담당 내용 ~12/20 · /발주 품목 수량 단가 · /스레드 이름 · /단계 · @에이전트 질문(읽기·제안만).
 * 카드(할일·발주·단계 게이트·에이전트 제안)의 버튼은 역할 권한에 맞춰 보이고, 실제 차단은 서버가 한다.
 * 완료된 프로젝트는 읽기 전용. 대화는 8초마다 새 메시지를 확인한다.
 * 구현 시점: Phase 5
 */
import { S } from '../core/state.js';
import { esc, pjtTitle } from '../core/util.js';
import { get, patch, post, put } from '../core/api.js';
import { toast } from '../core/toast.js';
import { kwon } from '../modal/approval-doc.js';
import { nowIso } from '../core/clock.js';
import { guideHtml, shouldAutoOpen } from './pjtGuide.js';
import { ACCEPT, makeDocs } from './pjtDocs.js';

export const fill = true;
const ST = { todo: '할일', doing: '진행중', done: '완료' };
const LVN = { none: '차단', read: '읽기', propose: '제안', approve: '승인' };
const LV = { none: 0, read: 1, propose: 2, approve: 3 };
const docs = makeDocs({ files: '/pjt-files', upload: pid => `/projects/${pid}/files`, get notice() { return d?.doc_notice || ''; }, label: '증빙 문서' });
let list = [], d = null, th = 'main', draft = '', drawer = null, showPerm = false, sig = '', timer = null, goThread = null, guide = false, gFocus = '';

export function reset() { list = []; d = null; th = 'main'; draft = ''; drawer = null; showPerm = false; guide = false; gFocus = ''; S.pjtId = null; docs.reset(); }

const signature = x => x ? `${(x.files || []).map(f => f.status).join()}:${x.project.metric?.value ?? ''}:${x.purchases?.rows.map(r => r.status).join()}:${x.msgs.length}:${x.msgs.at(-1)?.id}:${x.tasks.map(t => t.status + t.asg).join()}:${x.orders.map(o => o.status).join()}:${x.gates.map(g => g.status).join()}:${x.proposals.map(p => p.status).join()}` : '';

export async function load() {
  list = await get('/projects');
  const want = S.pjtId || d?.project.id || list.find(p => !p.closed)?.id || list[0]?.id;
  S.pjtId = null;
  d = want ? await get('/projects/' + want) : null;
  if (d && goThread) { const t = d.project.threads.find(x => x.name === goThread); if (t) th = t.id; goThread = null; }   // /스레드 로 만든 스레드로 이동
  if (d && !d.project.threads.some(t => t.id === th)) th = 'main';
  sig = signature(d);
  if (d && shouldAutoOpen(S.user.id)) guide = true;          // 처음 들어온 사람에게 한 번 사용 방법을 펼쳐 준다
  if (!timer) timer = setInterval(poll, 8000);
}

async function poll() {
  if (S.page !== 'pjt' || !d || document.hidden || document.body.classList.contains('busy')) return;
  try {
    const x = await get('/projects/' + d.project.id);
    if (signature(x) !== sig) { d = x; sig = signature(x); globalThis.dispatchEvent(new Event('wh:render')); }
  } catch { /* 다음 주기에 다시 */ }
}

const lv = srv => LV[d?.perm_codes?.[srv] || 'none'] || 0;
const can = (srv, need) => !d.readonly && !d.closing && lv(srv) >= LV[need];   // 완료 보고 결재 중엔 업무 처리 잠금
const nm = uid => d.names[uid] || (uid === 'bot' ? '워크 허브' : uid === 'ai' ? '에이전트' : uid || '미지정');
const hm = iso => String(iso || '').slice(11, 16);
const mdd = s => (s ? `${+s.slice(5, 7)}/${+s.slice(8, 10)}` : '');
const byId = (arr, id) => arr.find(x => x.id === id);
const initial = s => esc(String(s || '?').slice(0, 1));
const hue = uid => { let h = 0; for (const c of String(uid)) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${h} 40% 42%)`; };

// ---------- 좌측 ----------
function left() {
  const open = list.filter(p => !p.closed), done = list.filter(p => p.closed);
  const item = p => `<button class="item ${d?.project.id === p.id ? 'on' : ''}" data-act="pjt-open" data-id="${esc(p.id)}" data-skel="#pjt-center" data-skel-kind="card" data-skel-n="4" ${d?.project.id === p.id ? 'aria-current="page"' : ''}>
    <span style="min-width:0"><span class="block">${pjtTitle(p)}</span><span class="sub">${esc(p.code)} · ${p.closed ? '완료(읽기 전용)' : `${esc(p.my_role || '열람')} · ${esc(p.phase)} · 예산 ${p.pct}%`}</span></span></button>`;
  const threads = d ? d.project.threads.map(t => `<button class="item ${th === t.id ? 'on' : ''}" data-act="pjt-th" data-id="${esc(t.id)}" style="padding-left:1.6rem"># ${esc(t.name)}</button>`).join('') : '';
  return `<aside class="m-left ${drawer === 'left' ? 'open' : ''}" aria-label="프로젝트 목록">
    <div style="padding:1rem 1rem .5rem"><div class="bold" style="font-size:1rem">PJT수행</div><div class="small side-muted">${esc(S.user.name)} · 참여 ${open.length}건</div></div>
    <div class="grp">진행 중</div>${open.map(item).join('') || '<div class="side-note">참여 중인 프로젝트가 없습니다.</div>'}
    ${d ? `<div class="grp">스레드 · ${esc(d.project.code)}</div>${threads}` : ''}
    ${done.length ? `<div class="grp">완료 보관</div>${done.map(item).join('')}` : ''}
    <div style="margin-top:auto;padding:1rem"><button class="side-btn" style="opacity:1" data-act="page" data-id="reg">+ 새 PJT 등록(예산 결의)</button></div>
  </aside>`;
}

// ---------- 카드 ----------
function stepper(st) {
  if (st === '반려') return '<div class="steps"><span class="step no">반려됨</span></div>';
  if (st === '취소') return '<div class="steps"><span class="step no">취소됨(프로젝트 완료)</span></div>';
  const i = ['요청', '승인완료', '입고완료'].indexOf(st);
  return `<div class="steps">${['발주 요청', '승인·예산 차감', '입고 완료'].map((n, k) => `<span class="step ${k <= i ? 'on' : ''}">${n}</span>`).join('')}</div>`;
}
function taskCard(t, from) {
  if (!t) return '<div class="card muted small">삭제된 할일</div>';
  const mine = t.asg === S.user.id, edit = !d.readonly && !d.closing && (mine || can('pjt', 'propose'));
  const btn = !edit ? '' : t.status === 'todo' ? `<button class="btn btn-p" data-act="pjt-task" data-id="${t.id}" data-to="doing">진행 시작</button>`
    : t.status === 'doing' ? `<button class="btn btn-p" data-act="pjt-task" data-id="${t.id}" data-to="done">완료 처리</button><button class="btn" data-act="pjt-task" data-id="${t.id}" data-to="todo">되돌리기</button>`
      : `<button class="btn" data-act="pjt-task" data-id="${t.id}" data-to="doing">다시 열기</button>`;
  const asg = t.asg ? `<span class="chip">담당 ${esc(nm(t.asg))}</span>` : edit
    ? `<select class="sel" data-tk-asg="${t.id}" aria-label="담당자 지정"><option value="">담당자 지정</option>${d.roster.map(r => `<option value="${r.uid}">${esc(r.name)} (${esc(r.role)})</option>`).join('')}</select>` : '<span class="chip">미지정</span>';
  return `<div class="card"><div class="card-k">${from === 'msg' ? '말풍선에서 할일로 등록 · 칸반 반영됨' : '할일 · 칸반 반영됨'}</div><div class="bold">${esc(t.title)}</div>
    <div class="row mt">${asg}${t.due ? `<span class="chip">마감 ${mdd(t.due)}</span>` : ''}<span class="chip ${t.status === 'done' ? 'ok' : t.status === 'doing' ? 'warn' : ''}">${ST[t.status]}</span></div>
    ${btn ? `<div class="row mt">${btn}</div>` : ''}</div>`;
}
function orderCard(o) {
  if (!o) return '';
  const b = d.budget.find(x => x.k === o.cat) || {};
  let act = '';
  if (o.status === '요청') act = can('budget', 'approve') ? `<button class="btn btn-p" data-act="pjt-ord" data-do="approve" data-id="${o.id}">승인 · 예산 차감</button><button class="btn btn-d" data-act="pjt-ord" data-do="reject" data-id="${o.id}">반려</button>`
    : `<span class="small muted">PM 승인 대기 중${d.my_role ? ` (내 역할: ${esc(d.my_role)})` : ''}</span>`;
  else if (o.status === '승인완료' && can('budget', 'propose')) act = `<button class="btn btn-p" data-act="pjt-ord" data-do="receive" data-id="${o.id}">입고 처리</button>`;
  return `<div class="card"><div class="card-k">발주 · 결재 카드</div><div class="row" style="justify-content:space-between"><span class="bold">${esc(o.item)}</span><span class="bold num">${kwon(o.amount)}</span></div>
    <div class="small muted num">${o.qty.toLocaleString('ko-KR')}개 × ${o.price.toLocaleString('ko-KR')}원 · 요청 ${esc(nm(o.by))}</div>${o.plan ? `<div class="mt"><span class="chip ok">구매 계획 · ${esc(d.purchases.rows.find(x => x.id === o.plan)?.item || '')}</span></div>` : ''}${stepper(o.status)}
    <div class="small muted mt">${esc(b.name || '')} 잔여 <span class="num">${kwon(b.left || 0)}</span></div>${act ? `<div class="row mt">${act}</div>` : ''}</div>`;
}
function gateCard(g) {
  if (!g) return '';
  const unmet = g.items.some(x => !x.ok);
  const btn = g.status === '대기'
    ? (can('pjt', 'approve') ? `<button class="btn btn-p" data-act="pjt-gate" data-ok="1" data-id="${g.id}">${unmet ? '조건부 승인 · 미충족 이월' : '승인 · 다음 단계로'}</button><button class="btn" data-act="pjt-gate" data-ok="0" data-id="${g.id}">보완 요청</button>` : '<span class="small muted">PM 승인 대기 중</span>')
    : `<span class="chip ${g.status === '승인' ? 'ok' : g.status === '취소' ? '' : 'warn'}">${g.status === '승인' ? '단계 전환 완료' : g.status === '취소' ? '취소됨(프로젝트 완료)' : '보완 요청됨'}</span>`;
  return `<div class="card"><div class="card-k">단계 게이트 · ${esc(g.from)} → ${esc(g.to)}</div>
    ${g.items.map(x => `<div class="row" style="justify-content:space-between"><span class="small">${esc(x.label)}</span><span class="row"><span class="num small">${x.n}건</span><span class="chip ${x.ok ? 'ok' : 'warn'}">${x.ok ? '충족' : '미충족'}</span></span></div>`).join('')}
    <div class="row mt">${btn}</div></div>`;
}
function propBox(p) {
  if (!p) return '';
  const need = p.kind === 'task' ? 'pjt' : 'budget', st = p.status;
  const detail = p.kind === 'task' ? `담당 ${esc(p.payload.asg ? nm(p.payload.asg) : '미지정')}${p.payload.due ? ' · 마감 ' + mdd(p.payload.due) : ''}`
    : `${p.payload.qty}개 × ${p.payload.price.toLocaleString('ko-KR')}원 = ${kwon(p.payload.qty * p.payload.price)} · 재료/장비비`;
  const btns = st === '대기' ? (can(need, 'approve') ? `<button class="btn btn-p" data-act="pjt-prop" data-ok="1" data-id="${p.id}">승인하고 등록</button><button class="btn btn-d" data-act="pjt-prop" data-ok="0" data-id="${p.id}">반려</button>`
    : `<span class="small muted">승인 권한자(PM) 대기 중${d.my_role ? ` · 내 역할 ${esc(d.my_role)}` : ''}</span>`)
    : `<span class="chip ${st === '실행됨' ? 'ok' : 'bad'}">${esc(p.ref || st)}</span>`;
  return `<div class="prop"><div class="row"><b class="small">제안 · ${p.kind === 'task' ? '할일 등록' : '발주 등록'}</b><span class="chip ${st === '대기' ? 'warn' : st === '실행됨' ? 'ok' : 'bad'}">${st === '대기' ? '아직 실행되지 않음' : esc(st)}</span></div>
    <div class="small">${esc(p.title)}</div><div class="small muted">${detail}</div><div class="row mt">${btns}</div></div>`;
}
function agentCard(c) {
  const res = (c.results || []).map(r => `<div class="mb"><div class="bold">${esc(r.title)}</div>${r.lines.map(l => `<div class="small">${esc(l)}</div>`).join('')}
    ${r.rows.map(x => `<div class="small"><b>${esc(x[0])}</b><span class="muted"> · ${esc(x[1])}</span></div>`).join('')}${r.note ? `<div class="mt"><span class="chip warn">${esc(r.note)}</span></div>` : ''}</div>`).join('');
  return `<div class="card" style="width:min(34rem,100%)"><div class="card-k">에이전트 · ${esc(c.role || '-')} 권한으로 조회 · 쓰기는 제안만</div>${res}${propBox(byId(d.proposals, c.prop))}</div>`;
}
function cardOf(c) {
  if (c.type === 'task') return taskCard(byId(d.tasks, c.id), c.from);
  if (c.type === 'order') return orderCard(byId(d.orders, c.id));
  if (c.type === 'gate') return gateCard(byId(d.gates, c.id));
  if (c.type === 'agent') return agentCard(c);
  if (c.type === 'file') return docs.card(byId(d.files || [], c.id), d, { nm });
  return '';
}

function rowHtml(m) {
  if (m.kind === 'system') return `<div class="row" style="justify-content:center;padding:.4rem 1rem"><div class="sys ${m.level === 'warn' ? 'warn' : ''}">${esc(m.text)}</div></div>`;
  const mine = m.who === S.user.id;
  const who = m.who === 'ai' ? '에이전트' : nm(m.who);
  const av = m.who === 'ai' ? '<div class="avatar" style="background:#5b4a8a" aria-hidden="true">AI</div>' : m.who === 'bot' ? '<div class="avatar" style="background:#2f4156" aria-hidden="true">봇</div>'
    : `<div class="avatar" style="background:${hue(m.who)}" aria-hidden="true">${initial(who)}</div>`;
  const used = d.tasks.some(t => t.from_msg === m.id);
  const body = m.kind === 'card' ? cardOf(m.card)
    : `<div class="bubble" style="white-space:pre-wrap;word-break:break-word">${esc(m.text)}</div>${m.kind === 'text' && m.who !== 'ai' && m.who !== 'bot' && !m.text.startsWith('/') && !m.text.startsWith('@') && can('pjt', 'propose') && !used
      ? `<button class="btn tiny totask" data-act="pjt-msg2task" data-id="${m.id}" title="이 말풍선을 할일로 등록">할일로 등록</button>` : ''}`;
  return `<div class="mrow ${mine ? 'mine' : ''}">${mine ? '' : av}<div class="mcol"><div class="small muted" style="margin-bottom:.15rem">${mine ? '' : esc(who) + ' · '}${hm(m.t)}${m.t && m.t.slice(0, 10) !== nowIso().slice(0, 10) ? ' ' + mdd(m.t) : ''}</div>${body}</div></div>`;
}

// ---------- 우측 ----------
const num = v => (+v).toLocaleString('ko-KR', { maximumFractionDigits: 2 });
function quantHtml(m) {
  const pct = d.progress ?? 0, u = esc(m.unit || ''), done = m.value >= m.target;
  const log = (m.log || []).slice(-4).reverse().map(l => `<div class="small muted num">${mdd(l.t)} ${esc(nm(l.by))} · ${num(l.from)} → ${num(l.to)}${u}${l.note ? ' · ' + esc(l.note) : ''}</div>`).join('');
  const form = can('pjt', 'propose') ? `<div class="row mt" style="flex-wrap:nowrap"><input id="pjt-pv" class="fld" type="number" min="0" step="any" style="width:6.5rem" aria-label="현재 실적(누적)" placeholder="누적 실적" value="${m.value}">
      <input id="pjt-pn" class="fld" maxlength="100" placeholder="메모(선택)" aria-label="실적 메모"><button class="btn btn-p" data-act="pjt-progress">입력</button></div>` : '';
  return `<div class="row small" style="justify-content:space-between"><b>${esc(m.metric)}</b><span class="num ${done ? 'bold' : ''}" style="${done ? 'color:var(--accent)' : ''}">${pct}%</span></div>
    <div class="track" role="img" aria-label="${esc(m.metric)} 달성률 ${pct}%"><div class="fill" style="width:${pct}%"></div></div>
    <div class="small num mt">실적 <b>${num(m.value)}${u}</b> / 목표 ${num(m.target)}${u}${done ? ' <span class="chip ok">목표 달성</span>' : ''}</div>${form}
    ${log ? `<div class="mt">${log}</div>` : ''}<div class="small muted mt">누적 실적을 입력합니다. 완료 조건은 실적 ≥ 목표입니다.</div>`;
}
function gauge(name, spent, alloc, share) {
  const p = alloc ? spent / alloc : 0, cls = p >= 1 ? 'bad' : p >= 0.8 ? 'warn' : '';
  return `<div class="mb"><div class="row small" style="justify-content:space-between"><span><span class="bold">${esc(name)}</span>${share != null ? ` <span class="muted">배분 ${share}%</span>` : ''}</span><span class="num ${cls ? 'bold' : ''}" style="${cls ? `color:var(--${cls})` : ''}">${Math.round(p * 100)}%</span></div>
    <div class="track" role="img" aria-label="${esc(name)} 소진율 ${Math.round(p * 100)}%"><div class="fill ${cls}" style="width:${Math.min(100, p * 100)}%"></div><i class="tick"></i></div>
    <div class="small muted num">${kwon(spent)} / ${kwon(alloc)}</div></div>`;
}
function right() {
  const p = d.project, sec = (t, b) => `<div class="sec"><h3>${t}</h3>${b}</div>`;
  const pend = [...d.proposals.filter(x => x.status === '대기').map(x => (x.kind === 'order' ? '발주 제안 · ' : '할일 제안 · ') + x.title),
    ...d.orders.filter(o => o.status === '요청').map(o => '발주 · ' + o.item), ...d.gates.filter(g => g.status === '대기').map(g => `단계 전환 · ${g.from} → ${g.to}`)];
  let h = `<div class="sec" style="background:var(--warn-soft)"><h3 style="color:var(--warn)">승인 대기 ${pend.length}</h3>${pend.length ? pend.map(t => `<div class="small">${esc(t)}</div>`).join('') : '<div class="small muted">대기 중인 승인이 없습니다.</div>'}</div>`;
  h += sec('프로젝트', `<div class="bold">${pjtTitle(p)}</div><div class="small muted">${esc(p.code)} · ${esc(p.client)}<br>${esc(p.period.start)} ~ ${esc(p.period.end)} · 내 역할 ${esc(d.my_role || '열람')}</div>`);
  if (d.stage_type === 'quant') h += sec('정량형 · 실적', quantHtml(p.metric));
  else h += sec('단계 · ' + esc(d.tpl_name), `<div class="row mb">${p.phases.map((x, i) => `<span class="chip ${x.status === '완료' ? 'ok' : x.status === '진행' ? 'warn' : ''}">${i + 1}. ${esc(x.name)}</span>`).join('')}</div>`
    + (can('pjt', 'propose') ? '<button class="btn" data-act="pjt-gate-propose">단계 전환 제안</button>' : ''));
  if (p.closed && p.settle) h += sec('완료 정산', `<div class="small num">배정 ${kwon(p.settle.alloc)} · 사용 ${kwon(p.settle.spent)}<br><b>반납 ${kwon(p.settle.returned)}</b></div>${(p.settle.items || []).map(i => `<div class="small muted num">${esc(i.name)} 배분 ${i.share}% · 사용 ${kwon(i.spent)} / ${kwon(i.alloc)}</div>`).join('')}${p.settle.purchases ? `<div class="small num">구매 계획 ${kwon(p.settle.purchases.plan)} · 실제 ${kwon(p.settle.purchases.actual)}${p.settle.purchases.extra ? ` · 계획 외 ${kwon(p.settle.purchases.extra)}` : ''}</div>` : ''}<div class="small muted">${esc(p.settle.at)} 완료 처리${p.settle.force ? ` · 강제 완료: ${esc(p.settle.force)}` : ''}</div>`);
  h += sec('예산 · 항목 배분 / 소진율 (눈금 = 80%)', gauge('총 예산', d.total.spent, d.total.alloc, 100) + d.budget.map(b => gauge(b.name, b.spent, b.alloc, b.share)).join(''));
  const pu = d.purchases;
  if (pu.rows.length) h += sec(`구매 계획 · 주요 장비/품목 (${pu.rows.length})`, pu.rows.map(x => `<div class="pur-item"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><span class="small bold trunc">${esc(x.item)}</span>
      <span class="chip ${x.status === '입고 완료' ? 'ok' : x.status === '미발주' ? '' : 'warn'}">${esc(x.status)}</span></div>
      <div class="small muted num">${x.qty.toLocaleString('ko-KR')}개 × ${x.price.toLocaleString('ko-KR')}원 = ${kwon(x.plan_amt)} · ${esc({ labor: '인건비', out: '외주비', mat: '재료/장비비', etc: '기타비용', ovh: '제경비' }[x.cat] || x.cat)}${x.actual ? ` · 실제 ${kwon(x.actual)}` : ''}</div>
      ${x.status === '미발주' && can('budget', 'propose') ? `<button class="btn tiny mt" data-act="pjt-pur-order" data-id="${esc(x.id)}">발주 요청</button>` : ''}</div>`).join('')
    + `<div class="small muted num mt">계획 ${kwon(pu.plan_total)} · 실제 ${kwon(pu.actual_total)}${pu.extra_total ? ` · 계획 외 ${kwon(pu.extra_total)}` : ''}</div>`);
  h += sec(`구매/발주 (${d.orders.length})`, d.orders.length ? d.orders.map(o => `<div class="row small" style="justify-content:space-between;flex-wrap:nowrap"><span class="trunc">${esc(o.item)}</span><span class="chip ${o.status === '입고완료' ? 'ok' : o.status === '반려' ? 'bad' : o.status === '승인완료' ? 'warn' : ''}">${esc(o.status)}</span></div>`).join('') : '<div class="small muted">/발주 로 요청하세요.</div>');
  h += sec('투입 인력', d.roster.map(r => `<div class="row" style="flex-wrap:nowrap;margin-bottom:.4rem"><div class="avatar" style="background:${hue(r.uid)};width:1.6rem;height:1.6rem">${initial(r.name)}</div>
      <div style="min-width:0"><div class="small bold">${esc(r.name)} <span class="chip ${['PM', 'PL'].includes(r.role) ? 'ok' : ''}">${esc(r.role)}</span>${r.released ? ' <span class="chip">해제</span>' : ''}</div><div class="small muted num">${mdd(r.from)}~${mdd(r.to)} · 투입율 ${Math.round(r.rate * 100)}% · ${(+r.mm).toFixed(1)} M/M</div>
      <div class="small muted num">${esc(r.grade || '')}${r.unknown ? '(미분류)' : ''} 월 ${kwon(r.monthly)} → 인건비 ${kwon(r.cost)}</div></div></div>`).join('')
    + `<div class="small num">총 ${d.mm} M/M · 인건비 산정 <b>${kwon(d.labor.plan)}</b> / 배정 ${kwon(d.labor.alloc)} ${d.labor.over ? '<span class="chip bad">배정 초과</span>' : ''}</div>
    <div class="small muted">인건비 = 기준 월 투입금(설정 > PJT 인건비 기준) × 투입율 × 개월</div>`);
  h += sec('칸반', `<div class="kanban">${['todo', 'doing', 'done'].map(k => `<div><div class="small bold muted">${ST[k]} ${d.tasks.filter(t => t.status === k).length}</div>${d.tasks.filter(t => t.status === k).map(t => `<div class="kb">${esc(t.title)}<div class="muted">${esc(t.asg ? nm(t.asg) : '미지정')}${t.due ? ' · ' + mdd(t.due) : ''}</div></div>`).join('')}</div>`).join('')}</div>`);
  const grid = showPerm ? `<div style="overflow-x:auto;margin-top:.5rem"><table class="dtbl"><thead><tr><th>권한 그룹</th>${Object.values(d.servers).map(s => `<th>${esc(s)}</th>`).join('')}</tr></thead><tbody>${Object.entries(d.perms).map(([role, row]) => `<tr><th>${esc(role)}</th>${Object.keys(d.servers).map(s => `<td>${d.my_role === 'PM' && role !== 'PM' && !d.readonly
    ? `<select class="sel" data-perm="${esc(role)}|${s}" aria-label="${esc(role)} ${esc(d.servers[s])} 권한">${Object.entries(LVN).map(([k, n]) => `<option value="${k}" ${row[s] === k ? 'selected' : ''}>${n}</option>`).join('')}</select>` : LVN[row[s]]}</td>`).join('')}</tr>`).join('')}</tbody></table><div class="small muted">역할이 PM·PL 이면 그 그룹, 역할에 '구매'가 들어가면 구매, 그 외는 구성원 그룹입니다. PM만 바꿀 수 있고, 변경은 감사 로그에 남습니다.</div></div>` : '';
  h += sec('내 권한 · 에이전트', Object.entries(d.servers).map(([s, n]) => `<div class="row small" style="justify-content:space-between"><span>${esc(n)}</span><span class="chip ${lv(s) >= 2 ? 'ok' : lv(s) === 1 ? '' : 'bad'}">${LVN[d.perm_codes[s]]}</span></div>`).join('')
    + `<div class="small muted mt">@에이전트는 읽기·제안만 합니다. 제안은 PM이 승인해야 등록됩니다.</div><button class="btn mt" data-act="pjt-perm" aria-expanded="${showPerm}">${showPerm ? '권한표 접기' : '권한 그룹표'}</button>${grid}`);
  if (d.docs.length) h += sec('결재 문서', d.docs.map(x => `<div class="small">${esc(x.no)} ${esc(x.kind === 'reg' ? '예산 결의' : '완료 보고')} · <span class="chip">${esc(x.status)}</span></div>`).join(''));
  return `<aside class="m-right ${drawer === 'right' ? 'open' : ''}" aria-label="프로젝트 정보">${h}</aside>`;
}

const pop = () => {
  if (!draft.startsWith('/') && !draft.startsWith('@')) return '';
  const hits = d.help.filter(([c]) => c.startsWith(draft.split(' ')[0]) || draft === '/' || draft === '@');
  return hits.map(([c, n]) => `<button data-act="pjt-pick" data-cmd="${esc(c.split(' ')[0])}"><b>${esc(c)}</b><span class="muted">${esc(n)}</span></button>`).join('');
};

export function html() {
  if (!d) {
    return `<div class="wrap" style="max-width:40rem"><div class="pane center"><div class="bold mb">참여 중인 프로젝트가 없습니다</div>
      <p class="muted">PJT등록 탭에서 예산 결의서를 상신하고 결재가 끝나면 프로젝트 방이 자동으로 열립니다.</p><button class="btn btn-p" data-act="page" data-id="reg">PJT등록으로 이동</button></div></div>`;
  }
  const p = d.project, msgs = d.msgs.filter(m => m.th === th);
  const thName = p.threads.find(t => t.id === th)?.name || '전체';
  const pp = pop();
  const foot = !d.can_chat
    ? `<footer class="m-foot"><div class="m-input small muted" style="justify-content:center">${p.closed ? '완료된 프로젝트는 읽기 전용으로 보관됩니다.' : '투입 인력이 아니어서 열람만 할 수 있습니다.'}</div></footer>`
    : `<footer class="m-foot"><div id="m-pop" class="m-pop" style="display:${pp ? 'block' : 'none'}">${pp}</div>
      ${d.closing ? '<div class="m-chips"><span class="chip warn">완료 보고 결재 중</span><span class="small muted">결재가 끝날 때까지 대화만 할 수 있습니다(발주·할일·단계·실적 잠금). 반려·회수되면 다시 열립니다.</span><button class="btn chip-end" data-act="pjt-guide">사용 방법</button></div>' : d.readonly ? '<div class="m-chips"><span class="small muted">투입 인력이 아니라 대화만 참여합니다(할일·발주·단계·에이전트는 투입 인력 권한 필요).</span><button class="btn chip-end" data-act="pjt-guide">사용 방법</button></div>' : `<div class="m-chips">${[['/할일 ', '할일'], ['/발주 ', '발주'], ['/스레드 ', '스레드'], ['@에이전트 ', '@에이전트']].map(([c, n]) => `<button class="btn" data-act="pjt-pick" data-cmd="${esc(c.trim())}">${n}</button>`).join('')}
        <button class="btn" data-act="fd-pick" title="증빙 문서 올리기(대화창에 끌어다 놓아도 됩니다)">📎 문서</button><input type="file" id="fd-file" accept="${ACCEPT}" hidden>
        ${can('pjt', 'propose') && d.stage_type !== 'quant' ? '<button class="btn" data-act="pjt-gate-propose">단계 전환 제안</button>' : ''}
        <button class="btn chip-end" data-act="pjt-guide" aria-expanded="${guide}">사용 방법</button></div>`}
      ${canUpload() ? docs.uploadPanel(d) : ''}
      <div class="m-input"><textarea id="pjt-inp" rows="1" class="fld" data-enter="pjt-send" aria-label="메시지 입력" placeholder="# ${esc(thName)}에 메시지 · / 명령어 · @에이전트">${esc(draft)}</textarea>
        <button class="btn btn-p" data-act="pjt-send" style="padding:.5rem 1rem">전송</button></div></footer>`;
  return `<div class="msgr">${drawer ? '<div class="m-scrim" data-act="pjt-drawer" data-side=""></div>' : ''}${left()}
    <section class="m-center" id="pjt-center" aria-label="프로젝트 대화">
      <header class="m-head"><button class="btn m-narrow" data-act="pjt-drawer" data-side="left" aria-label="프로젝트 목록">≡</button>
        <div class="grow" style="min-width:0"><div class="bold trunc">${pjtTitle(p)} <span class="small muted"># ${esc(thName)}</span></div><div class="small muted trunc">${esc(p.code)} · ${esc(p.client)} · 내 역할 ${esc(d.my_role || '열람')}${p.closed ? ' · 완료(읽기 전용)' : ''}</div></div>
        <button class="btn" data-act="pjt-guide" aria-expanded="${guide}" title="이 방에서 할 수 있는 일(나에게만 보임)">사용 방법</button>
        <button class="btn m-mid" data-act="pjt-drawer" data-side="right">정보</button></header>
      ${guide ? guideHtml(d, gFocus) : ''}${docs.mdSheet()}${docs.dropHint()}
      <div id="pjt-chat" class="m-chat" role="log" aria-live="polite">${msgs.map(rowHtml).join('') || '<div class="center muted small" style="padding:2rem">아직 메시지가 없습니다.</div>'}</div>
      ${foot}
    </section>${right()}</div>`;
}

const canUpload = () => !!d && !d.readonly && !d.closing;
let quick = null;
function soon() {          // 업로드 직후엔 처리 결과를 빨리 보여 주도록 몇 번 더 확인
  clearTimeout(quick);
  let n = 0;
  const tick = () => { poll(); if (++n < 6 && (d?.files || []).some(f => f.status === '대기' || f.status === '처리 중')) quick = setTimeout(tick, 3000); };
  quick = setTimeout(tick, 2500);
}

export function afterRender() {
  docs.bindDrop(document.querySelector('.msgr') || document.querySelector('.m-center'), canUpload(), focus => {
    globalThis.dispatchEvent(new Event('wh:render'));
    if (focus) setTimeout(() => document.getElementById('fd-title')?.focus(), 30);
  });
  const c = document.getElementById('pjt-chat');
  if (c) c.scrollTop = c.scrollHeight;
  const i = document.getElementById('pjt-inp');
  if (i) { i.style.height = 'auto'; i.style.height = Math.min(i.scrollHeight, 120) + 'px'; }
}

export async function act(a, el) {
  const pid = d?.project.id;
  if (a.startsWith('fd-')) {
    const r = await docs.act(a, el, pid, th);
    if (r === 'keep') return 'keep';
    if (r === 'reload') { S.pjtId = pid; soon(); return true; }
    if (r === 'render') setTimeout(() => document.getElementById('fd-title')?.focus(), 30);
    return false;
  }
  if (a === 'pjt-open') { S.pjtId = el.dataset.id; th = 'main'; drawer = null; return true; }
  if (a === 'pjt-th') { th = el.dataset.id; drawer = null; return false; }
  if (a === 'pjt-drawer') { drawer = el.dataset.side || null; return false; }
  if (a === 'pjt-perm') { showPerm = !showPerm; return false; }
  if (a === 'pjt-guide') { guide = !guide; gFocus = ''; return false; }
  if (a === 'pjt-guide-topic') { gFocus = el.dataset.id; return false; }
  if (a === 'pjt-try') {                       // 예시를 입력창에 채우기만(보내지 않음)
    draft = el.dataset.cmd; guide = false;
    setTimeout(() => { const i = document.getElementById('pjt-inp'); i?.focus(); i?.setSelectionRange(draft.length, draft.length); });
    return false;
  }
  if (a === 'pjt-pick') { draft = el.dataset.cmd + ' '; setTimeout(() => { const i = document.getElementById('pjt-inp'); i?.focus(); i?.setSelectionRange(draft.length, draft.length); }); return false; }
  if (a === 'pjt-send') {
    const t = draft.trim();
    if (!t) return false;
    draft = '';
    if (['/도움말', '/', '/?', '/help'].includes(t)) { guide = true; gFocus = ''; return false; }   // 설명서는 방에 올리지 않고 나에게만 연다
    if (t.startsWith('/스레드 ')) goThread = t.slice(5).trim().slice(0, 30);
    await post(`/projects/${pid}/messages`, { th, text: t });
  } else if (a === 'pjt-task') await patch(`/tasks/${el.dataset.id}`, { status: el.dataset.to });
  else if (a === 'pjt-ord') {
    await post(`/orders/${el.dataset.id}/${el.dataset.do}`);
    toast({ approve: '승인했습니다. 예산에서 차감되었습니다.', reject: '반려했습니다.', receive: '입고 처리했습니다.' }[el.dataset.do]);
  } else if (a === 'pjt-pur-order') { await post(`/projects/${pid}/orders`, { plan: el.dataset.id, th }); toast('구매 계획으로 발주를 요청했습니다. PM 승인 시 예산에서 차감됩니다.'); }
  else if (a === 'pjt-progress') {
    const v = document.getElementById('pjt-pv')?.value;
    if (v === '' || v == null) { toast('실적 수치를 입력하세요.'); return false; }
    await post(`/projects/${pid}/progress`, { value: +v, note: document.getElementById('pjt-pn')?.value || '' });
    toast('실적을 입력했습니다.');
  } else if (a === 'pjt-gate-propose') await post(`/projects/${pid}/gate`, { th });
  else if (a === 'pjt-gate') await post(`/gates/${el.dataset.id}/decide`, { ok: el.dataset.ok === '1' });
  else if (a === 'pjt-prop') await post(`/proposals/${el.dataset.id}/decide`, { ok: el.dataset.ok === '1' });
  else if (a === 'pjt-msg2task') { await post(`/pjt-msgs/${el.dataset.id}/task`); toast('할일로 등록했습니다.'); }
  else return false;
  S.pjtId = pid;
  return true;
}

export function input(el) {
  if (docs.input(el)) return;
  if (el.id !== 'pjt-inp') return;
  draft = el.value;
  el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 120) + 'px';
  const p = document.getElementById('m-pop'), h = pop();
  if (p) { p.innerHTML = h; p.style.display = h ? 'block' : 'none'; }
}

export async function change(el) {
  if (el.id === 'fd-file') {
    const ok = docs.pick(el.files?.[0]);
    el.value = '';
    if (ok) setTimeout(() => document.getElementById('fd-title')?.focus(), 30);
    return ok ? 'rerender' : undefined;
  }
  if (el.dataset.tkAsg !== undefined) {
    await patch(`/tasks/${el.dataset.tkAsg}`, { asg: el.value || null, set_asg: true });
    S.pjtId = d.project.id;
    return 'reload';
  }
  if (el.dataset.perm) {
    const [role, srv] = el.dataset.perm.split('|');
    await put(`/projects/${d.project.id}/perms`, { role, srv, level: el.value });
    toast(`${role} 권한을 바꿨습니다.`);
    S.pjtId = d.project.id;
    return 'reload';
  }
}
