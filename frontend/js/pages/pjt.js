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
import { mmText, won } from '../modal/approval-doc.js';
import { nowIso } from '../core/clock.js';
import { shouldAutoOpen } from './pjtGuide.js';
import * as pd from './pjtDemo.js';
import { ACCEPT, makeDocs } from './pjtDocs.js';
import * as po from './pjtOrder.js';
import * as pjtFlow from './pjtFlow.js';
import * as pjtStaff from './pjtStaff.js';
import * as pc from './pjtChat.js';

export const fill = true;
const ST = { todo: '할일', doing: '진행중', done: '완료' };
const MSG_MAX = 2000;       // 서버 send 와 같은 한도
const LVN = { none: '차단', read: '읽기', propose: '제안', approve: '승인' };
const LV = { none: 0, read: 1, propose: 2, approve: 3 };
const docs = makeDocs({ files: '/pjt-files', upload: pid => `/projects/${pid}/files`, get notice() { return d?.doc_notice || ''; }, label: '증빙 문서' });
let list = [], d = null, th = 'main', draft = '', drawer = null, showPerm = false, sig = '', timer = null, goThread = null;
// v5.6b 대화 스크롤: 아래쪽에 있을 때만 새 글을 따라 내려가고, 이전 글을 보는 중이면 보던 자리를 지킨다(새 글은 [새 글 n개 ↓]로 알림)
let chat = { key: '', bottom: true, top: 0, fromBottom: 0, seen: 0, anchor: '' };
// v5.6b 최근 400개보다 앞선 대화: [이전 대화 더 보기]로 받아 앞에 붙인다(이 방에 있는 동안 유지)
let older = [], olderPid = '', olderMore = false;
const allMsgs = () => (d && olderPid === d.project.id ? [...older, ...d.msgs] : d?.msgs || []);
const olderLeft = () => (d ? (olderPid === d.project.id ? (olderMore ? Math.max(1, d.msgs_older - older.length) : 0) : d.msgs_older || 0) : 0);

export function reset() { pc.reset(); divider = { key: '', id: '' }; list = []; d = null; th = 'main'; draft = ''; older = []; olderPid = ''; olderMore = false; chat = { key: '', bottom: true, top: 0, fromBottom: 0, seen: 0, anchor: '' }; drawer = null; showPerm = false; msOpen = false; pd.close(); S.pjtId = null; docs.reset(); }

const signature = x => x ? `${x.roster.length}:${JSON.stringify(x.needs || [])}:${x.work_text || ''}:${x.recruit_open || 0}:${x.msgs.map(m => m.u || '').join('')}:${JSON.stringify(x.project.threads)}:${(x.pins || []).length}:${(x.files || []).map(f => f.status).join()}:${x.project.metric?.value ?? ''}:${x.purchases?.rows.map(r => r.status).join()}:${x.msgs.length}:${x.msgs.at(-1)?.id}:${x.tasks.map(t => t.status + t.asg).join()}:${x.orders.map(o => o.status).join()}:${x.gates.map(g => g.status).join()}:${x.proposals.map(p => p.status).join()}` : '';

export async function load() {
  list = await get('/projects');
  const want = S.pjtId || d?.project.id || list.find(p => !p.closed)?.id || list[0]?.id;
  S.pjtId = null;
  adopt(want ? await get('/projects/' + want) : null);
  if (d && goThread) { const t = d.project.threads.find(x => x.name === goThread); if (t) th = t.id; goThread = null; }   // /스레드 로 만든 스레드로 이동
  if (d && !d.project.threads.some(t => t.id === th)) th = 'main';
  sig = signature(d);
  if (d && shouldAutoOpen(S.user.id)) pd.openPicker();      // 처음 들어온 사람에게 한 번 사용 방법(시연 모달)을 열어 준다
  if (!timer) timer = setInterval(poll, 8000);
}

/** v5.6c 새 상세로 바꾼다. 앞선 대화를 불러 둔 방이면, 최근 400개 창에서 밀려난 글을 older 끝으로 옮겨 중간 글이 빠지지 않게 한다.
 *  창이 통째로 건너뛰어(숨긴 채 400개 넘게 쌓임) 이어 붙일 수 없으면 불러 둔 글을 비우고 [이전 대화 더 보기]로 다시 받게 한다. */
function adopt(x) {
  if (x && d && olderPid && olderPid === x.project.id && d.project.id === x.project.id) {
    const now = new Set(x.msgs.map(m => m.id)), last = d.msgs.at(-1);
    if (last && !now.has(last.id)) { older = []; olderPid = ''; olderMore = false; }
    else {
      const have = new Set(older.map(m => m.id));
      older = [...older, ...d.msgs.filter(m => !now.has(m.id) && !have.has(m.id))];
    }
  }
  d = x;
}
async function poll() {
  if (S.page !== 'pjt' || !d || document.hidden || document.body.classList.contains('busy')) return;
  try {
    const x = await get('/projects/' + d.project.id);
    if (signature(x) !== sig) { adopt(x); sig = signature(x); globalThis.dispatchEvent(new Event('wh:render')); }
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
// v5.7 슬랙·디스코드식 메시지 기능(답글·반응·수정·고정·검색·멘션·스레드 설정)은 pjtChat.js
let divider = { key: '', id: '' };      // '여기부터 새 글' 줄: 스레드에 들어올 때 안 읽은 첫 글
async function loadOlder() {
  const first = allMsgs()[0];
  if (!first || !d) return false;
  const pid = d.project.id;
  const r = await get(`/projects/${encodeURIComponent(pid)}/messages?before=${encodeURIComponent(first.t)}&before_id=${encodeURIComponent(first.id)}`);
  if (olderPid !== pid) { older = []; olderPid = pid; }
  older = [...r.msgs, ...older]; olderMore = r.more;
  chat.seen += r.msgs.filter(m => m.th === th).length;          // 앞에 붙인 글은 새 글이 아니다
  return r.msgs.length > 0;
}
pc.bind({
  d: () => d, th: () => th, setTh: x => { th = x; drawer = null; }, allMsgs: () => allMsgs(), nm: u => nm(u), hue: u => hue(u), initial: s => initial(s),
  when: t => when(t), loadOlder, later: fn => setTimeout(fn, 60),
  mention: name => { draft = pc.fillMention(draft, name); setTimeout(() => { const i = document.getElementById('pjt-inp'); i?.focus(); i?.setSelectionRange(draft.length, draft.length); }, 30); },
});

// ---------- 스레드 새 글 표시(v4.80) ----------
// 이 기기에서 스레드별로 마지막으로 본 시각을 기억한다. 처음 연 방은 모두 읽은 것으로 시작하고,
// 그 뒤에 생긴 스레드·남이 쓴 글은 좌측 메뉴와 대화방 상단 버블에 숫자로 보인다.
const SEEN_K = pid => `wh_pjt_seen2_${S.user?.id}_${pid}`;
function seenMap() { try { return JSON.parse(localStorage.getItem(SEEN_K(d.project.id)) || 'null'); } catch { return null; } }
function saveSeen(m) { try { localStorage.setItem(SEEN_K(d.project.id), JSON.stringify(m)); } catch { /* 저장 못 해도 표시만 빠짐 */ } }
const inTh = id => allMsgs().filter(m => m.th === id);
const lastOf = id => { const l = inTh(id).at(-1); return l ? { id: l.id, t: l.t } : { id: '', t: '' }; };
function markSeen() {
  if (!d) return;
  let m = seenMap();
  if (!m) { m = {}; for (const t of d.project.threads) m[t.id] = lastOf(t.id); }
  m[th] = lastOf(th);
  saveSeen(m);
}
/** 스레드별 { n: 마지막으로 본 글 뒤에 남이 쓴 글 수, fresh: 아직 안 들어가 본 새 스레드 } */
function unread() {
  const m = seenMap() || {}, out = {};
  for (const t of d.project.threads) {
    const s = m[t.id], list = inTh(t.id);
    const i = s?.id ? list.findIndex(x => x.id === s.id) : -1;
    const after = i >= 0 ? list.slice(i + 1) : list.filter(x => x.t > (s?.t || ''));   // 본 글이 목록에서 밀려났으면 시각으로
    const others = after.filter(x => x.who !== S.user.id);
    out[t.id] = { n: others.length, at: others.filter(pc.mentionsMe).length, fresh: !s && t.id !== 'main' };
  }
  return out;
}
const badge = u => u.at ? `<span class="th-n at" aria-label="나를 부른 글 ${u.at}개 · 새 글 ${u.n}개">@${u.at > 99 ? '99+' : u.at}</span>` : u.fresh ? `<span class="th-n new" aria-label="새 스레드${u.n ? ` · 새 글 ${u.n}개` : ''}">새${u.n ? ' ' + Math.min(u.n, 99) : ''}</span>`
  : u.n ? `<span class="th-n" aria-label="새 글 ${u.n}개">${u.n > 99 ? '99+' : u.n}</span>` : '';
function threadBar() {
  const u = unread();
  const b = t => `<button class="th-bub ${th === t.id ? 'on' : ''} ${t.archived ? 'arch' : ''}" data-act="pjt-th" data-id="${esc(t.id)}" ${th === t.id ? 'aria-current="true"' : ''}>${t.archived ? '🗄 ' : '# '}${esc(t.name)}${th === t.id ? '' : badge(u[t.id])}</button>`;
  const shown = d.project.threads.filter(t => !t.archived || t.id === th);
  const cur = d.project.threads.find(t => t.id === th);
  const pins = pc.pinCount(), mine = pc.myNewCount();
  const tools = `<span class="th-tools">${pc.canManage(th) ? `<button class="th-tool" data-act="pjt-ts" data-th="${esc(th)}" title="스레드 설정(이름·주제·보관)" aria-label="스레드 설정">⚙</button>` : ''}
    <button class="th-tool" data-act="pjt-search" title="대화 검색" aria-label="대화 검색">🔍</button>
    <button class="th-tool" data-act="pjt-pins" title="고정된 메시지" aria-label="고정된 메시지 ${pins}개">📌${pins ? `<b>${pins}</b>` : ''}</button>
    <button class="th-tool" data-act="pjt-mine" title="내 답글 스레드" aria-label="내 답글 스레드${mine ? ` · 새 답글 ${mine}개` : ''}">💬${mine ? `<span class="th-n">${mine}</span>` : ''}</button></span>`;
  const topic = cur?.topic ? `<div class="th-topic" title="스레드 주제"><b>주제</b> ${esc(cur.topic)}</div>` : '';
  return `<nav class="th-bar" aria-label="스레드 바로 가기">${shown.map(b).join('')}${tools}</nav>${topic}`;
}

// ---------- 좌측 ----------
function left() {
  const open = list.filter(p => !p.closed), done = list.filter(p => p.closed);
  const item = p => `<button class="item ${d?.project.id === p.id ? 'on' : ''}" data-act="pjt-open" data-id="${esc(p.id)}" data-skel="#pjt-center" data-skel-kind="card" data-skel-n="4" ${d?.project.id === p.id ? 'aria-current="page"' : ''}>
    <span style="min-width:0"><span class="block">${pjtTitle(p)}</span><span class="sub">${esc(p.code)} · ${p.closed ? '완료(읽기 전용)' : `${esc(p.my_role || '열람')} · ${esc(p.phase)} · 예산 ${p.pct}%`}</span></span></button>`;
  const u = d ? unread() : {};
  const thBtn = t => `<button class="item ${th === t.id ? 'on' : ''}" data-act="pjt-th" data-id="${esc(t.id)}" style="padding-left:1.6rem;display:flex;align-items:center;gap:.4rem"><span class="trunc grow"># ${esc(t.name)}</span>${th === t.id ? '' : badge(u[t.id])}</button>`;
  const threads = d ? d.project.threads.filter(t => !t.archived).map(thBtn).join('') : '';
  const arch = d ? d.project.threads.filter(t => t.archived) : [];
  return `<aside class="m-left ${drawer === 'left' ? 'open' : ''}" aria-label="프로젝트 목록">
    <div style="padding:1rem 1rem .5rem"><div class="bold" style="font-size:1rem">PJT수행</div><div class="small side-muted">${esc(S.user.name)} · 참여 ${open.length}건</div></div>
    <div class="grp">진행 중</div>${open.map(item).join('') || '<div class="side-note">참여 중인 프로젝트가 없습니다.</div>'}
    ${d ? `<div class="grp">스레드 · ${esc(d.project.code)}</div>${threads}` : ''}
    ${arch.length ? `<div class="grp">보관된 스레드</div>${arch.map(thBtn).join('').replace(/># /g, '>🗄 ')}` : ''}
    ${done.length ? `<div class="grp">완료 보관</div>${done.map(item).join('')}` : ''}
    <div style="margin-top:auto;padding:1rem">${['admin', 'owner'].includes(S.user.role) || list.some(p => !p.closed && p.my_role === 'PM') ? '<button class="side-btn mb" style="opacity:1" data-act="pjt-recruits">모집 중인 건 보기</button>' : ''}<button class="side-btn" style="opacity:1" data-act="page" data-id="reg">+ 새 PJT 등록(예산 결의)</button></div>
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
  const n = s => Number(s || 0).toLocaleString('ko-KR');
  const decided = o.decided_by ? `${esc(nm(o.decided_by))} · ${esc(String(o.decided_at || '').slice(5, 16).replace('T', ' '))}` : '';
  return `<div class="card"><div class="card-k">발주서 · ${esc(o.id)}</div>
    <div class="po-doc"><table><tbody>
      <tr><th>품목</th><td class="bold">${esc(o.item)}${o.plan ? ' <span class="chip ok">구매 계획</span>' : ''}</td></tr>
      <tr><th>수량 × 단가</th><td class="num">${n(o.qty)}개 × ${n(o.price)}원</td></tr>
      <tr><th>발주 금액</th><td class="bold num">${n(o.amount)}원</td></tr>
      <tr><th>예산 항목</th><td>${esc(b.name || '')} · 잔여 <span class="num">${won(b.left || 0)}</span></td></tr>
      <tr><th>요청</th><td>${esc(nm(o.by))} · ${esc(String(o.t || '').slice(5, 16).replace('T', ' '))}</td></tr>
      ${decided ? `<tr><th>${o.status === '반려' ? '반려' : 'PM 승인'}</th><td>${decided}</td></tr>` : ''}
    </tbody></table></div>${stepper(o.status)}${act ? `<div class="row mt">${act}</div>` : ''}</div>`;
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
    : `${p.payload.qty}개 × ${p.payload.price.toLocaleString('ko-KR')}원 = ${won(p.payload.qty * p.payload.price)} · 재료/장비비`;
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

// ---------- 마일스톤(v4.81) ----------
// 발주 승인·예산 경고·입고, 할일 상태, 단계 전환, 제안 승인, 문서 처리 같은 시스템 줄은 그 카드 안 '진행 기록'에 붙인다.
// 카드가 대화 목록에 없으면(오래되어 밀려남) 예전처럼 가운데 줄로 보인다. 전체 기록은 [마일스톤] 모달에서 목록으로.
const refKey = r => r ? `${r.type}:${r.id}` : '';
const cardKey = c => c.type === 'agent' ? (c.prop ? `prop:${c.prop}` : '') : `${c.type}:${c.id}`;
let MS = new Map(), CARDS = new Map();       // 카드키 → 마일스톤 목록, 카드키 → 스레드
function indexMs() {
  MS = new Map(); CARDS = new Map();
  const ms = allMsgs();
  for (const m of ms) if (m.kind === 'card') { const k = cardKey(m.card); if (k) CARDS.set(k, m.th); }
  for (const m of ms) if (m.kind === 'system' && m.ref && CARDS.has(refKey(m.ref))) { const k = refKey(m.ref); MS.set(k, [...(MS.get(k) || []), m]); }
}
const when = t => `${hm(t)}${t && t.slice(0, 10) !== nowIso().slice(0, 10) ? ' ' + mdd(t) : ''}`;
function msList(list) {
  if (!list?.length) return '';
  return `<div class="ms-box"><div class="ms-k">진행 기록</div><ol class="ms-list">${list.map(m => `<li class="${m.level === 'warn' ? 'warn' : ''}"><span class="ms-ic" aria-hidden="true">${m.level === 'warn' ? '!' : '✓'}</span><span class="grow">${esc(m.text)}</span><span class="ms-t num">${when(m.t)}</span></li>`).join('')}</ol></div>`;
}
/** 카드 html 의 마지막 닫는 태그 앞에 진행 기록을 끼워 넣는다 */
const withMs = (html, list) => list?.length ? html.replace(/<\/div>\s*$/, msList(list) + '</div>') : html;

const MS_CAT = [['', '전체'], ['order', '발주·예산'], ['task', '할일'], ['gate', '단계·실적'], ['file', '문서'], ['prop', '제안'], ['etc', '기타']];
function msCat(m) {
  if (m.ref) return m.ref.type;
  if (/^(예산|발주|입고)/.test(m.text)) return 'order';
  if (/^(단계|실적)/.test(m.text)) return 'gate';
  return 'etc';
}
let msOpen = false, msF = '';
function msModal() {
  if (!msOpen || !d) return '';
  const all = allMsgs().filter(m => m.kind === 'system').slice().reverse();
  const list = msF ? all.filter(m => msCat(m) === msF) : all;
  const thn = id => d.project.threads.find(t => t.id === id)?.name || '전체';
  const cnt = k => k ? all.filter(m => msCat(m) === k).length : all.length;
  let day = '';
  const rows = list.map(m => {
    const dd = (m.t || '').slice(0, 10), head = dd !== day ? `<li class="ms-day">${mdd(m.t)}</li>` : '';
    day = dd;
    const k = refKey(m.ref), go = k && CARDS.has(k);
    return `${head}<li class="ms-row ${m.level === 'warn' ? 'warn' : ''}"><span class="ms-ic" aria-hidden="true">${m.level === 'warn' ? '!' : '✓'}</span>
      <div class="grow" style="min-width:0"><div class="small">${esc(m.text)}</div><div class="small muted">${hm(m.t)}${m.th !== 'main' ? ` · # ${esc(thn(m.th))}` : ''}</div></div>
      ${go ? `<button class="btn tiny" data-act="pjt-ms-go" data-key="${esc(k)}">카드 보기</button>` : ''}</li>`;
  }).join('');
  return `<div class="sheet-back" data-act="pjt-ms" aria-hidden="true"></div>
  <div class="demo-view" role="dialog" aria-modal="true" aria-label="마일스톤 기록">
    <div class="sheet-head"><span class="avatar" style="background:#2f4156" aria-hidden="true">봇</span><div class="grow" style="min-width:0"><div class="bold trunc">마일스톤 기록</div><div class="small muted trunc">${esc(d.project.code)} · 승인·전환·처리 결과 ${all.length}건(${olderLeft() ? '불러온 대화 범위 · 대화창 맨 위 [이전 대화 더 보기]로 더 볼 수 있음' : '전체 대화'})</div></div>
      <button class="btn" data-act="pjt-ms" data-esc="1" aria-label="마일스톤 닫기">✕</button></div>
    <div class="chips" style="padding:.5rem .7rem;border-bottom:1px solid var(--line);flex:none">${MS_CAT.filter(([k]) => !k || cnt(k)).map(([k, n]) => `<button class="chipbtn ${msF === k ? 'on' : ''}" data-act="pjt-ms-f" data-id="${k}">${n} ${cnt(k)}</button>`).join('')}</div>
    <div class="demo-log" style="padding:.4rem .7rem"><ol class="ms-log">${rows || '<li class="small muted center" style="padding:2rem">기록이 없습니다.</li>'}</ol></div></div>`;
}

function rowHtml(m) {
  if (m.kind === 'system') {
    if (m.ref && CARDS.has(refKey(m.ref))) return '';     // 카드 안 진행 기록으로 보인다
    return `<div class="row" style="justify-content:center;padding:.4rem 1rem"><div class="sys ${m.level === 'warn' ? 'warn' : ''}">${esc(m.text)}</div></div>`;
  }
  const mine = m.who === S.user.id;
  const who = m.who === 'ai' ? '에이전트' : nm(m.who);
  const av = m.who === 'ai' ? '<div class="avatar" style="background:#5b4a8a" aria-hidden="true">AI</div>' : m.who === 'bot' ? '<div class="avatar" style="background:#2f4156" aria-hidden="true">봇</div>'
    : `<div class="avatar" style="background:${hue(m.who)}" aria-hidden="true">${initial(who)}</div>`;
  const used = d.tasks.some(t => t.from_msg === m.id);
  const body = m.kind === 'card' ? withMs(cardOf(m.card), MS.get(cardKey(m.card)))
    : pc.bubble(m, m.kind === 'text' && !m.deleted && m.who !== 'ai' && m.who !== 'bot' && !m.text.startsWith('/') && !m.text.startsWith('@') && can('pjt', 'propose') && !used && pc.editing() !== m.id
      ? `<button class="btn tiny totask" data-act="pjt-msg2task" data-id="${m.id}" title="이 말풍선을 할일로 등록">할일로 등록</button>` : '');
  const line = divider.id === m.id ? '<div class="new-line" role="separator"><span>여기부터 새 글</span></div>' : '';
  return `${line}<div class="mrow ${mine ? 'mine' : ''}" data-mid="${esc(m.id)}"${m.kind === 'card' ? ` data-card="${esc(cardKey(m.card))}"` : ''}>${mine ? '' : av}<div class="mcol"><div class="small muted" style="margin-bottom:.15rem">${mine ? '' : esc(who) + ' · '}${hm(m.t)}${m.t && m.t.slice(0, 10) !== nowIso().slice(0, 10) ? ' ' + mdd(m.t) : ''} ${pc.pinTag(m)}</div>${body}${pc.below(m)}</div>${pc.toolbar(m)}</div>`;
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
    <div class="small muted num">${won(spent)} / ${won(alloc)}</div></div>`;
}
/** v5.6 총비용(내부 인건비 포함)과 실제 집행 비용(총비용 − 내부 인건비, 제경비 포함). 집행은 원장(발주 승인 등)에 잡힌 것에서 인건비를 뺀 값 */
function costBox(c) {
  if (!c) return '';
  const line = (k, v, note, b = true) => `<div class="row" style="justify-content:space-between;flex-wrap:nowrap"><span>${k}</span>${b ? `<b>${v}</b>` : `<span>${v}</span>`}</div>${note ? `<div class="muted" style="font-size:.6875rem">${note}</div>` : ''}`;
  return `<div class="cost-box small num">${line('총비용', won(c.total), `내부 인건비 ${won(c.labor)} 포함`)}${line('실제 집행 비용', won(c.cash), '총비용 − 내부 인건비 · 제경비 포함')}
    ${line('지금까지 집행', won(c.cash_spent), '원장 사용 − 인건비. 아래 총 예산 사용에는 완료 정산 때 인건비 정산이 들어갑니다.', false)}</div>`;
}
// v5.7d 근무 형태·필요 인원(정보 영역, 접었다 펴기). 자세한 것·사내 후보·모집 건은 [인원 모집 열기] 창에서.
let staffFold = false;
function staffSec() {
  const n = d.needs || [], short = n.reduce((a, x) => a + x.short, 0);
  const body = staffFold ? '' : `<div id="pjt-staff-body">${n.length ? n.map(x => `<div class="row small" style="justify-content:space-between;flex-wrap:nowrap"><span class="trunc">${esc(x.role)} ${x.count}명 · ${Math.round(x.rate * 100)}% · ${mdd(x.from)}~${mdd(x.to)}</span><span class="chip ${x.short ? 'warn' : 'ok'}">${x.short ? '부족 ' + x.short : '충족'}</span></div>`).join('')
    : '<div class="small muted">필요 인원이 없습니다.</div>'}${d.recruit_open ? `<div class="small mt">진행 중인 모집 건 ${d.recruit_open}건</div>` : ''}
    <div class="row mt"><button class="btn tiny" data-act="pjt-staff">인원 모집 열기</button></div></div>`;
  return `<div class="sec"><h3 class="row" style="justify-content:space-between;flex-wrap:nowrap"><span>근무 형태 · 필요 인원${short ? ` <span class="chip warn">부족 ${short}</span>` : ''}</span>
    <button class="btn tiny" data-act="pjt-staff-fold" aria-expanded="${!staffFold}" aria-controls="pjt-staff-body">${staffFold ? '펼치기' : '접기'}</button></h3>${body}</div>`;
}
const staffChanged = async () => {
  if (!d) return;
  try { const x = await get('/projects/' + d.project.id); adopt(x); sig = signature(x); globalThis.dispatchEvent(new Event('wh:render')); } catch { /* 다음 주기에 다시 */ }
};

function right() {
  const p = d.project, sec = (t, b) => `<div class="sec"><h3>${t}</h3>${b}</div>`;
  const pend = [...d.proposals.filter(x => x.status === '대기').map(x => (x.kind === 'order' ? '발주 제안 · ' : '할일 제안 · ') + x.title),
    ...d.orders.filter(o => o.status === '요청').map(o => '발주 · ' + o.item), ...d.gates.filter(g => g.status === '대기').map(g => `단계 전환 · ${g.from} → ${g.to}`)];
  let h = `<div class="sec" style="background:var(--warn-soft)"><h3 style="color:var(--warn)">승인 대기 ${pend.length}</h3>${pend.length ? pend.map(t => `<div class="small">${esc(t)}</div>`).join('') : '<div class="small muted">대기 중인 승인이 없습니다.</div>'}</div>`;
  h += sec('프로젝트', `<div class="bold">${pjtTitle(p)}</div><div class="small muted">${esc(p.code)} · ${esc(p.client)}<br>${esc(p.period.start)} ~ ${esc(p.period.end)} · 내 역할 ${esc(d.my_role || '열람')}<br>근무 형태 ${esc(d.work_text || '미지정')}</div>`);
  h += staffSec();
  if (d.stage_type === 'quant') h += sec('정량형 · 실적', quantHtml(p.metric));
  else h += sec('단계 · ' + esc(d.tpl_name), `<div class="row mb">${p.phases.map((x, i) => `<span class="chip ${x.status === '완료' ? 'ok' : x.status === '진행' ? 'warn' : ''}">${i + 1}. ${esc(x.name)}</span>`).join('')}</div>`
    + (can('pjt', 'propose') ? '<button class="btn" data-act="pjt-gate-propose">단계 전환 제안</button>' : ''));
  if (p.closed && p.settle) h += sec('완료 정산', `<div class="small num">배정 ${won(p.settle.alloc)} · 사용 ${won(p.settle.spent)}<br><b>반납 ${won(p.settle.returned)}</b></div>${p.settle.cost ? `<div class="small num">총비용 ${won(p.settle.cost.total)} · 실제 집행 사용 ${won(p.settle.cost.cash_spent)} <span class="muted">(인건비 정산분 제외)</span></div>` : ''}${(p.settle.items || []).map(i => `<div class="small muted num">${esc(i.name)} 배분 ${i.share}% · 사용 ${won(i.spent)} / ${won(i.alloc)}</div>`).join('')}${p.settle.purchases ? `<div class="small num">구매 계획 ${won(p.settle.purchases.plan)} · 실제 ${won(p.settle.purchases.actual)}${p.settle.purchases.extra ? ` · 계획 외 ${won(p.settle.purchases.extra)}` : ''}</div>` : ''}<div class="small muted">${esc(p.settle.at)} 완료 처리${p.settle.force ? ` · 강제 완료: ${esc(p.settle.force)}` : ''}</div>`);
  h += sec('예산 · 항목 배분 / 소진율 (눈금 = 80%) <button class="btn tiny fl-open" data-act="pjt-flow" aria-label="예산 흐름 보기(생키·워터폴)">흐름 보기</button>', costBox(d.cost) + gauge('총 예산', d.total.spent, d.total.alloc, 100) + d.budget.map(b => gauge(b.name, b.spent, b.alloc, b.share)).join(''));
  const pu = d.purchases;
  if (pu.rows.length) h += sec(`구매 계획 · 주요 장비/품목 (${pu.rows.length})`, pu.rows.map(x => `<div class="pur-item"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><span class="small bold trunc">${esc(x.item)}</span>
      <span class="chip ${x.status === '입고 완료' ? 'ok' : x.status === '미발주' ? '' : 'warn'}">${esc(x.status)}</span></div>
      <div class="small muted num">${x.qty.toLocaleString('ko-KR')}개 × ${x.price.toLocaleString('ko-KR')}원 = ${won(x.plan_amt)} · ${esc({ labor: '인건비', out: '외주비', mat: '재료/장비비', etc: '기타비용', ovh: '제경비' }[x.cat] || x.cat)}${x.actual ? ` · 실제 ${won(x.actual)}` : ''}</div>
      ${x.status === '미발주' && can('budget', 'propose') ? `<button class="btn tiny mt" data-act="pjt-pur-order" data-id="${esc(x.id)}">발주 요청</button>` : ''}</div>`).join('')
    + `<div class="small muted num mt">계획 ${won(pu.plan_total)} · 실제 ${won(pu.actual_total)}${pu.extra_total ? ` · 계획 외 ${won(pu.extra_total)}` : ''}</div>`);
  h += sec(`구매/발주 (${d.orders.length})`, d.orders.length ? d.orders.map(o => `<div class="row small" style="justify-content:space-between;flex-wrap:nowrap"><span class="trunc">${esc(o.item)}</span><span class="chip ${o.status === '입고완료' ? 'ok' : o.status === '반려' ? 'bad' : o.status === '승인완료' ? 'warn' : ''}">${esc(o.status)}</span></div>`).join('') : '<div class="small muted">/발주 로 요청하세요.</div>');
  h += sec('투입 인력', d.roster.map(r => `<div class="row" style="flex-wrap:nowrap;margin-bottom:.4rem"><div class="avatar" style="background:${hue(r.uid)};width:1.6rem;height:1.6rem">${initial(r.name)}</div>
      <div style="min-width:0"><div class="small bold">${esc(r.name)} <span class="chip ${['PM', 'PL'].includes(r.role) ? 'ok' : ''}">${esc(r.role)}</span>${r.released ? ' <span class="chip">해제</span>' : ''}</div><div class="small muted num">${mdd(r.from)}~${mdd(r.to)} · 투입율 ${Math.round(r.rate * 100)}% · ${mmText(r.mm)} M/M</div>
      <div class="small muted num">${esc(r.grade || '')}${r.unknown ? '(미분류)' : ''} 월 ${won(r.monthly)} → 인건비 ${won(r.cost)}</div></div></div>`).join('')
    + `<div class="small num">총 ${mmText(d.mm)} M/M · 인건비 산정 <b>${won(d.labor.plan)}</b> / 배정 ${won(d.labor.alloc)} ${d.labor.over ? '<span class="chip bad">배정 초과</span>' : ''}</div>
    <div class="small muted">인건비 = 기준 월 투입금(설정 > PJT 인건비 기준) × 투입율 × 개월</div>`);
  h += sec('칸반', `<div class="kanban">${['todo', 'doing', 'done'].map(k => `<div><div class="small bold muted">${ST[k]} ${d.tasks.filter(t => t.status === k).length}</div>${d.tasks.filter(t => t.status === k).map(t => `<div class="kb">${esc(t.title)}<div class="muted">${esc(t.asg ? nm(t.asg) : '미지정')}${t.due ? ' · ' + mdd(t.due) : ''}</div></div>`).join('')}</div>`).join('')}</div>`);
  const grid = showPerm ? `<div class="tscroll" style="margin-top:.5rem"><table class="dtbl perm-t"><thead><tr><th>권한 그룹</th>${Object.values(d.servers).map(s => `<th>${esc(s).replace('·', '·<wbr>')}</th>`).join('')}</tr></thead><tbody>${Object.entries(d.perms).map(([role, row]) => `<tr><th>${esc(role)}</th>${Object.keys(d.servers).map(s => `<td>${d.my_role === 'PM' && role !== 'PM' && !d.readonly
    ? `<select class="sel" data-perm="${esc(role)}|${s}" aria-label="${esc(role)} ${esc(d.servers[s])} 권한">${Object.entries(LVN).map(([k, n]) => `<option value="${k}" ${row[s] === k ? 'selected' : ''}>${n}</option>`).join('')}</select>` : LVN[row[s]]}</td>`).join('')}</tr>`).join('')}</tbody></table></div><div class="small muted">역할이 PM·PL 이면 그 그룹, 역할에 '구매'가 들어가면 구매, 그 외는 구성원 그룹입니다. PM만 바꿀 수 있고, 변경은 감사 로그에 남습니다.</div>` : '';
  h += sec('내 권한 · 에이전트', Object.entries(d.servers).map(([s, n]) => `<div class="row small" style="justify-content:space-between"><span>${esc(n)}</span><span class="chip ${lv(s) >= 2 ? 'ok' : lv(s) === 1 ? '' : 'bad'}">${LVN[d.perm_codes[s]]}</span></div>`).join('')
    + `<div class="small muted mt">@에이전트는 읽기·제안만 합니다. 제안은 PM이 승인해야 등록됩니다.</div><button class="btn mt" data-act="pjt-perm" aria-expanded="${showPerm}">${showPerm ? '권한표 접기' : '권한 그룹표'}</button>${grid}`);
  if (d.docs.length) h += sec('결재 문서', d.docs.map(x => `<div class="small">${esc(x.no)} ${esc(x.kind === 'reg' ? '예산 결의' : '완료 보고')} · <span class="chip">${esc(x.status)}</span></div>`).join(''));
  return `<aside class="m-right ${drawer === 'right' ? 'open' : ''}" aria-label="프로젝트 정보">${h}</aside>`;
}

const pop = () => {
  if (!draft.startsWith('/')) { const mp = pc.mentionPop(draft, true); if (mp) return mp; }
  if (!draft.startsWith('/') && !draft.startsWith('@')) return '';
  const hits = d.help.filter(([c]) => c.startsWith(draft.split(' ')[0]) || draft === '/' || draft === '@');
  return hits.map(([c, n]) => `<button data-act="pjt-pick" data-cmd="${esc(c.split(' ')[0])}"><b>${esc(c)}</b><span class="muted">${esc(n)}</span></button>`).join('');
};

export function html() {
  if (!d) {
    return `<div class="wrap" style="max-width:40rem"><div class="pane center"><div class="bold mb">참여 중인 프로젝트가 없습니다</div>
      <p class="muted">PJT등록 탭에서 예산 결의서를 상신하고 결재가 끝나면 프로젝트 방이 자동으로 열립니다.</p><button class="btn btn-p" data-act="page" data-id="reg">PJT등록으로 이동</button></div></div>`;
  }
  const dk = `${d.project.id}|${th}`;
  if (divider.key !== dk) {        // v5.7 스레드에 들어올 때 안 읽은 첫 글 위에 '여기부터 새 글'
    const s = (seenMap() || {})[th], list = inTh(th), i = s?.id ? list.findIndex(x => x.id === s.id) : -1;
    const first = s ? (i >= 0 ? list.slice(i + 1) : list.filter(x => x.t > (s.t || ''))).find(x => x.who !== S.user.id && x.kind !== 'system') : null;
    divider = { key: dk, id: first?.id || '' };
  }
  markSeen();                     // 지금 보고 있는 스레드는 읽은 것으로
  indexMs();
  const p = d.project, msgs = allMsgs().filter(m => m.th === th);
  const key = `${p.id}|${th}`, fresh = chat.key === key && !chat.bottom ? Math.max(0, msgs.length - chat.seen) : 0;
  const more = olderLeft() ? `<div class="row" style="justify-content:center;padding:.5rem"><button class="btn tiny" data-act="pjt-older">이전 대화 더 보기 · 앞선 글 ${olderLeft().toLocaleString('ko-KR')}개</button></div>` : '';
  const newBtn = fresh ? `<button class="btn btn-p tiny chat-new" data-act="pjt-chat-bottom" aria-label="새 글 ${fresh}개, 맨 아래로">새 글 ${fresh}개 ↓</button>` : '';
  const thName = p.threads.find(t => t.id === th)?.name || '전체';
  const pp = pop();
  const foot = d.can_chat && pc.archived(th)
    ? `<footer class="m-foot"><div class="m-input small muted" style="justify-content:center;gap:.5rem">🗄 보관된 스레드입니다(읽기 전용).${pc.canManage(th) ? ` <button class="btn tiny" data-act="pjt-ts" data-th="${esc(th)}">스레드 설정</button>` : ''}</div></footer>`
    : !d.can_chat
    ? `<footer class="m-foot"><div class="m-input small muted" style="justify-content:center">${p.closed ? '완료된 프로젝트는 읽기 전용으로 보관됩니다.' : '투입 인력이 아니어서 열람만 할 수 있습니다.'}</div></footer>`
    : `<footer class="m-foot"><div id="m-pop" class="m-pop" style="display:${pp ? 'block' : 'none'}">${pp}</div>
      ${d.closing ? '<div class="m-chips"><span class="chip warn">완료 보고 결재 중</span><span class="small muted">결재가 끝날 때까지 대화만 할 수 있습니다(발주·할일·단계·실적 잠금). 반려·회수되면 다시 열립니다.</span><button class="btn chip-end" data-act="pjt-guide">사용 방법</button></div>' : d.readonly ? '<div class="m-chips"><span class="small muted">투입 인력이 아니라 대화만 참여합니다(할일·발주·단계·에이전트는 투입 인력 권한 필요).</span><button class="btn chip-end" data-act="pjt-guide">사용 방법</button></div>' : `<div class="m-chips">${[['/할일 ', '할일'], ['/발주 ', '발주'], ['/스레드 ', '스레드'], ['@에이전트 ', '@에이전트']].map(([c, n]) => `<button class="btn" data-act="pjt-pick" data-cmd="${esc(c.trim())}">${n}</button>`).join('')}
        <button class="btn" data-act="fd-pick" title="증빙 문서 올리기(대화창에 끌어다 놓아도 됩니다)">📎 문서</button><input type="file" id="fd-file" accept="${ACCEPT}" hidden>
        ${can('pjt', 'propose') && d.stage_type !== 'quant' ? '<button class="btn" data-act="pjt-gate-propose">단계 전환 제안</button>' : ''}
        <button class="btn chip-end" data-act="pjt-guide" aria-haspopup="dialog">사용 방법</button></div>`}
      ${canOrder() ? po.html(d) : ''}${canUpload() ? docs.uploadPanel(d) : ''}
      <div class="m-input"><textarea id="pjt-inp" rows="1" class="fld" data-enter="pjt-send" aria-label="메시지 입력" placeholder="# ${esc(thName)}에 메시지 · / 명령어 · @이름 · @에이전트">${esc(draft)}</textarea>
        <button class="btn btn-p" data-act="pjt-send" style="padding:.5rem 1rem">전송</button></div></footer>`;
  return `<div class="msgr">${drawer ? '<div class="m-scrim" data-act="pjt-drawer" data-side=""></div>' : ''}${left()}
    <section class="m-center" id="pjt-center" aria-label="프로젝트 대화">
      <header class="m-head"><button class="btn m-narrow" data-act="pjt-drawer" data-side="left" aria-label="프로젝트 목록">≡</button>
        <div class="grow" style="min-width:0"><div class="bold trunc">${pjtTitle(p)} <span class="small muted"># ${esc(thName)}</span></div><div class="small muted trunc">${esc(p.code)} · ${esc(p.client)} · 내 역할 ${esc(d.my_role || '열람')}${p.closed ? ' · 완료(읽기 전용)' : ''}</div></div>
        <button class="btn" data-act="pjt-ms" aria-haspopup="dialog" aria-label="마일스톤 기록" title="승인·단계 전환·처리 결과를 목록으로"><span class="t-long">마일스톤</span><span class="t-short" aria-hidden="true">🏁</span></button>
        <button class="btn" data-act="pjt-guide" aria-haspopup="dialog" title="이 방에서 할 수 있는 일을 시연으로 보기(나에게만 보임)">사용 방법</button>
        <button class="btn m-mid" data-act="pjt-drawer" data-side="right">정보</button></header>
      ${threadBar()}${docs.mdSheet()}${docs.dropHint()}
      <div id="pjt-chat" class="m-chat" role="log" aria-live="polite">${more}${msgs.map(rowHtml).join('') || '<div class="center muted small" style="padding:2rem">아직 메시지가 없습니다.</div>'}${newBtn}</div>
      ${foot}
    </section>${right()}</div>${pd.modalHtml(d)}${msModal()}${pc.sheets()}`;
}

const canUpload = () => !!d && !d.readonly && !d.closing;
const canOrder = () => canUpload() && can('budget', 'propose');
/** v4.78: /발주 는 직접 타이핑하지 않고 양식으로 */
function openOrder(text = '') {
  if (!canOrder()) { toast('이 PJT에서 발주를 요청할 권한이 없습니다(구매·PL·PM).'); return; }
  po.open(d, text);
  setTimeout(() => document.getElementById(text ? 'po-qty' : 'po-plan')?.focus(), 30);
}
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
  if (c && d) {
    const key = `${d.project.id}|${th}`, n = allMsgs().filter(m => m.th === th).length;
    if (chat.key !== key) chat = { key, bottom: true, top: 0, fromBottom: 0, seen: n, anchor: '' };
    if (chat.anchor === 'older') c.scrollTop = c.scrollHeight - chat.fromBottom;     // 앞에 붙인 글만큼 밀어 보던 글을 그대로
    else if (chat.bottom) c.scrollTop = c.scrollHeight;
    else c.scrollTop = chat.top;
    chat.anchor = '';
    if (chat.bottom) chat.seen = n;
    c.onscroll = () => {
      const was = chat.bottom;
      chat.top = c.scrollTop; chat.fromBottom = c.scrollHeight - c.scrollTop;
      chat.bottom = c.scrollHeight - c.scrollTop - c.clientHeight < 48;
      if (chat.bottom) { chat.seen = allMsgs().filter(m => m.th === th).length; if (!was) document.querySelector('#pjt-chat .chat-new')?.remove(); }
    };
  }
  const i = document.getElementById('pjt-inp');
  if (i) { i.style.height = 'auto'; i.style.height = Math.min(i.scrollHeight, 120) + 'px'; }
  pc.after();
  pc.syncReply().then(ch => { if (ch) globalThis.dispatchEvent(new Event('wh:render')); });   // 남이 단 답글을 열린 답글 창에도
}

export async function act(a, el) {
  const pid = d?.project.id;
  if (a === 'pjt-flow') { if (pid) pjtFlow.open(pid); return 'keep'; }
  if (a === 'pjt-staff') { if (pid) pjtStaff.open(pid, { onChange: staffChanged }); return 'keep'; }     // v5.7d 인원 모집 창
  if (a === 'pjt-recruits') { pjtStaff.openAll({ onChange: staffChanged }); return 'keep'; }
  if (a === 'pjt-staff-fold') { staffFold = !staffFold; return false; }       // v5.7c 예산 흐름 창(생키·워터폴, 읽기 전용)
  const pr = a.startsWith('pjt-') ? await pc.act(a, el) : undefined;
  if (pr !== undefined) { if (pr === true) S.pjtId = pid; return pr; }
  if (a.startsWith('fd-')) {
    const r = await docs.act(a, el, pid, th);
    if (r === 'keep') return 'keep';
    if (r === 'reload') { S.pjtId = pid; soon(); return true; }
    if (r === 'render') setTimeout(() => document.getElementById('fd-title')?.focus(), 30);
    return false;
  }
  if (a === 'pjt-open') { pc.reset(); S.pjtId = el.dataset.id; th = 'main'; drawer = null; if (el.dataset.id !== olderPid) { older = []; olderPid = ''; olderMore = false; } return true; }
  if (a === 'pjt-th') { th = el.dataset.id; drawer = null; return false; }
  if (a === 'pjt-drawer') { drawer = el.dataset.side || null; return false; }
  if (a === 'pjt-perm') { showPerm = !showPerm; return false; }
  if (a === 'pjt-chat-bottom') { chat.bottom = true; return false; }
  if (a === 'pjt-older') {
    const c = document.getElementById('pjt-chat');
    const fb = c ? c.scrollHeight - c.scrollTop : 0, top = c?.scrollTop || 0;
    const got = await loadOlder();
    if (c) { chat.fromBottom = fb; chat.anchor = 'older'; chat.bottom = false; chat.top = top; }
    if (!got) toast('더 앞선 대화가 없습니다.');
    return false;
  }
  if (a === 'pjt-ms') { msOpen = !msOpen; msF = ''; return false; }
  if (a === 'pjt-ms-f') { msF = el.dataset.id; return false; }
  if (a === 'pjt-ms-go') {                     // 그 카드가 있는 스레드로 가서 카드에 맞춘다
    const k = el.dataset.key; msOpen = false; th = CARDS.get(k) || th; drawer = null;
    setTimeout(() => { const c = document.querySelector(`[data-card="${CSS.escape(k)}"]`); c?.scrollIntoView({ block: 'center' }); c?.classList.add('ms-hit'); setTimeout(() => c?.classList.remove('ms-hit'), 1800); }, 60);
    return false;
  }
  if (a === 'pjt-guide') { pd.openPicker(); return false; }          // v4.79: 사용 방법 = 시연 모달
  if (a === 'pd-close') { pd.close(); return false; }
  if (a === 'pd-back') { pd.back(); return false; }
  if (a === 'pd-play') { pd.play(el.dataset.id, d); return 'keep'; }   // 재생은 모달 안에서 스스로 그린다
  if (a === 'pd-replay') { pd.replay(d); return 'keep'; }
  if (a === 'pjt-try') {                       // 예시를 입력창에 채우기만(보내지 않음)
    pd.close();
    if (el.dataset.cmd === '/발주') { draft = ''; openOrder(); return false; }
    draft = el.dataset.cmd;
    setTimeout(() => { const i = document.getElementById('pjt-inp'); i?.focus(); i?.setSelectionRange(draft.length, draft.length); });
    return false;
  }
  if (a === 'pjt-pick' && el.dataset.cmd === '/발주') { draft = ''; openOrder(); return false; }
  if (a === 'po-close') { po.close(); return false; }
  if (a === 'po-submit') {
    const body = po.payload(d, th);
    if (body.error) { toast(body.error); return false; }
    await post(`/projects/${pid}/orders`, body);
    po.close();
    toast('발주서를 올렸습니다. PM이 승인하면 예산에서 차감됩니다.');
    S.pjtId = pid;
    return true;
  }
  if (a === 'pjt-pick') { draft = el.dataset.cmd + ' '; setTimeout(() => { const i = document.getElementById('pjt-inp'); i?.focus(); i?.setSelectionRange(draft.length, draft.length); }); return false; }
  if (a === 'pjt-send') {
    const t = draft.trim();
    if (!t) return false;
    if (['/도움말', '/', '/?', '/help'].includes(t)) { draft = ''; pd.openPicker(); return false; }   // 설명서는 방에 올리지 않고 나에게만 연다(시연 모달)
    if (t === '/발주' || t.startsWith('/발주 ')) { draft = ''; openOrder(t.slice(3).replace(/[\d,]+(만|억)?원?/g, '').replace(/[\/]+/g, ' ').trim()); return false; }   // 직접 친 /발주 도 양식으로(품목 글자만 채움)
    if (t.length > MSG_MAX) { toast(`메시지는 ${MSG_MAX.toLocaleString('ko-KR')}자까지 보낼 수 있습니다(지금 ${t.length.toLocaleString('ko-KR')}자). 쓴 글은 입력창에 그대로 두었습니다.`); return false; }
    // v5.6b 서버가 받은 뒤에만 입력창을 비운다. 실패하면 글은 그대로 남고 이유는 화면 공통 오류 안내로 뜬다
    try {
      await post(`/projects/${pid}/messages`, { th, text: t });
    } catch (e) {
      if (e && e.message && !/입력창/.test(e.message)) e.message += ' · 쓴 글은 입력창에 그대로 두었습니다.';
      throw e;
    }
    if (t.startsWith('/스레드 ')) goThread = t.slice(5).trim().slice(0, 30);
    draft = '';
    chat.bottom = true;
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
  if (pc.input(el)) return;
  if (docs.input(el)) return;
  if (d && po.input(el, d)) return;
  if (el.id !== 'pjt-inp') return;
  draft = el.value;
  el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 120) + 'px';
  const p = document.getElementById('m-pop'), h = pop();
  if (p) { p.innerHTML = h; p.style.display = h ? 'block' : 'none'; }
}

export async function change(el) {
  if (pc.change(el)) return;
  if (d && po.change(el, d)) return 'rerender';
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
