/**
 * 개인 채널의 1:1 (서버 메시징, v4.40).
 * - 대화는 서버(/dm/...)에 저장돼 상대와 내 다른 기기(웹·휴대폰·앱)에 곧바로 나타난다(실시간 알림 /me/events → refresh()).
 *   대화 당사자 두 사람만 읽는다(관리자·소유자도 못 봄). 원문은 최근 7일, [요약 보관]의 요약 카드는 6개월.
 * - 보내기는 비동기: 말풍선을 먼저 그리고(보내는 중) 뒤에서 올린다. 실패하면 '보내지 못함'과 [다시 보내기].
 *   같은 메시지 id 로 다시 보내므로 서버에는 한 번만 저장된다.
 * - 이전 시험판(브라우저에만 저장, wh_dm_*)의 대화는 옮기지 않는다.
 */
import { get, post } from '../core/api.js';
import { nowIso } from '../core/clock.js';
import { hm } from '../core/dates.js';
import { toast } from '../core/toast.js';
import { esc } from '../core/util.js';
import * as records from './records.js';

let me = null;
let rooms = [];
const cache = {};            // peer → {msgs, sums}
const outbox = {};           // peer → [보내는 중·실패한 메시지]
let active = '';
let inviting = false;
let members = [];
let draft = '';
let summarizing = '';

const KEEP_MONTHS = 6;
const redraw = () => globalThis.dispatchEvent(new Event('wh:render'));
const newId = () => 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

function shiftMonths(iso, n) {
  const [y, m, d] = String(iso || '').slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return '';
  const t = y * 12 + (m - 1) + n;
  const yy = Math.floor(t / 12), mm = ((t % 12) + 12) % 12;
  const last = new Date(yy, mm + 1, 0).getDate();
  return `${yy}-${String(mm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

const sig = x => JSON.stringify(x);
async function fetchRoom(peer) {
  const r = await get('/dm/' + encodeURIComponent(peer));
  const next = { msgs: r.msgs || [], sums: r.sums || [] };
  const changed = sig(next) !== sig(cache[peer]);
  cache[peer] = next;
  const sent = new Set(next.msgs.map(m => m.mid));
  if (outbox[peer]) outbox[peer] = outbox[peer].filter(m => !sent.has(m.mid));
  return changed;
}

/** 대화방 목록(과 열린 방)을 서버에서 받는다. my AI 화면을 열 때 호출. */
export async function load(user) {
  me = { id: user.id, name: user.name || '' };
  rooms = await get('/dm/rooms').catch(() => rooms);
  if (active && !rooms.some(r => r.peerId === active)) active = '';
  if (active) await fetchRoom(active).catch(() => { });
}

/** 실시간 알림을 받았을 때: 목록과 열린 방을 새로 받는다. 화면이 바뀌었으면 true. */
export async function refresh() {
  if (!me) return false;
  const before = sig(rooms);
  rooms = await get('/dm/rooms');
  let changed = sig(rooms) !== before;
  if (active) changed = (await fetchRoom(active)) || changed;
  return changed;
}

export function view() {
  return {
    active, inviting, members, draft,
    rooms: rooms.map(r => ({ ...r, unread: r.peerId === active ? 0 : r.unread })),
  };
}
export const isOpen = () => !!active;
export const draftText = () => draft;
export const setDraft = v => { draft = v; };

function deliver(peer, m) {
  m.state = 'sending';
  post(`/dm/${encodeURIComponent(peer)}/msgs`, { mid: m.mid, text: m.text, ...(m.sheet ? { sheet: m.sheet } : {}) })
    .then(saved => {
      const c = cache[peer] ||= { msgs: [], sums: [] };
      if (!c.msgs.some(x => x.mid === saved.mid)) c.msgs.push(saved);
      outbox[peer] = (outbox[peer] || []).filter(x => x.mid !== m.mid);
    })
    .catch(e => {
      m.state = 'fail';
      if (e.status === 401) globalThis.dispatchEvent(new CustomEvent('wh:error', { detail: e }));
      else toast('메시지를 보내지 못했습니다: ' + e.message);
    })
    .finally(redraw);
}
function queue(text, sheet) {
  const peer = active;
  const m = { mid: newId(), uid: me.id, name: me.name, text, t: nowIso(), sum: false, ...(sheet ? { sheet } : {}) };
  (outbox[peer] ||= []).push(m);
  deliver(peer, m);
}

export async function act(a, el) {
  if (a === 'dm-home') { active = ''; inviting = false; return 'render'; }
  if (a === 'dm-invite') {
    inviting = !inviting;
    if (inviting && !members.length) {
      const dir = await get('/calendar/members');
      members = dir.members || [];
    }
    return 'render';
  }
  if (a === 'dm-open') {
    active = el.dataset.id || '';
    inviting = false;
    draft = '';
    if (active) {
      const r = rooms.find(x => x.peerId === active);
      if (r) r.unread = 0;
      fetchRoom(active).catch(e => toast(e.message)).finally(redraw);      // 받는 동안에도 화면은 바로 전환
    }
    return 'render';
  }
  if (a === 'dm-send') {
    const t = draft.trim();
    if (!active || !t) return 'render';
    draft = '';
    queue(t);
    return 'render';
  }
  if (a === 'dm-retry') {
    const m = (outbox[active] || []).find(x => x.mid === el.dataset.mid);
    if (m) deliver(active, m);
    return 'render';
  }
  if (a === 'dm-sum') {
    const peer = active;
    if (summarizing) return 'render';
    summarizing = peer;
    post(`/dm/${encodeURIComponent(peer)}/summary`, {})
      .then(async res => {
        await fetchRoom(peer).catch(() => { });
        toast((res.by || 'AI') + '가 요약 카드를 보관했습니다. 대화 원문은 최근 7일간 남습니다.');
      })
      .catch(e => toast(e.message))
      .finally(() => { summarizing = ''; redraw(); });
    return 'render';
  }
  return null;
}

export function postSheet(sheet) {
  if (!active || !sheet) return;
  queue(records.plain(sheet), sheet);
}

/** [1:1 초대]에서 사람을 고르면 서버에 대화방을 만들고(양쪽) 연다. */
export async function pick(peerId) {
  const m = members.find(x => x.id === peerId);
  if (!m) return;
  const r = await post('/dm/rooms', { peer: m.id });
  if (!rooms.some(x => x.peerId === r.peerId)) rooms.unshift({ peerId: r.peerId, label: r.label, last_t: '', unread: 0 });
  active = r.peerId;
  inviting = false;
  draft = '';
  await fetchRoom(active).catch(() => { });
}

export function center() {
  const room = rooms.find(r => r.peerId === active);
  const label = room?.label || '1:1';
  const c = cache[active] || { msgs: [], sums: [] };
  const lines = [...c.msgs, ...(outbox[active] || [])];
  const fresh = c.msgs.filter(l => !l.sum);
  const archive = c.sums.map(cardHtml).join('');
  const stateOf = l => l.state === 'sending' ? '보내는 중…' : l.state === 'fail' ? `<span class="t-bad">보내지 못함</span> <button class="btn btn-xs" data-act="dm-retry" data-mid="${esc(l.mid)}">다시 보내기</button>` : l.sum ? '7일 보관' : '요약 전';
  const talk = lines.map(line => `<div class="mrow ${line.uid === me.id ? 'mine' : ''}" data-mid="${esc(line.mid || '')}"><div class="mcol"><div class="small muted" style="margin-bottom:.15rem">${esc(line.name)} · ${esc(hm(line.t))} · ${stateOf(line)}</div>
    ${line.sheet ? records.html(line.sheet) : `<div class="bubble" style="white-space:pre-wrap;word-break:break-word">${esc(line.text)}</div>`}</div></div>`).join('');
  const empty = !archive && !talk ? '<div class="row" style="justify-content:center;padding:1rem"><span class="muted small">초대한 사람과 대화합니다. 상대와 내 다른 기기(웹·휴대폰)에 곧바로 나타납니다. 원문은 최근 7일만 남고, 그 이전은 요약 카드만 남습니다.</span></div>' : '';
  return `<section class="m-center" aria-label="${esc(label)} 1:1">
    <header class="m-head"><button class="btn m-narrow" data-act="chat-drawer" data-side="left" aria-label="채널 목록">≡</button>
      <div class="grow" style="min-width:0"><div class="bold trunc">${esc(label)}</div><div class="small muted trunc">1:1 · 두 사람만 · 원문 7일 · 요약 카드 6개월</div></div>
      <button class="btn btn-p nw" data-act="dm-sum" ${fresh.length && !summarizing ? '' : 'disabled'}>${summarizing === active ? '요약 중…' : '요약 보관'}</button></header>
    <div id="m-chat" class="m-chat" role="log" aria-live="polite">${empty}${archive}${fresh.length ? '<div class="row" style="justify-content:center"><span class="chip warn">아직 요약하지 않은 대화</span></div>' : ''}${talk}</div>
    <footer class="m-foot">${records.menuHtml()}<div class="m-input"><textarea id="inp" rows="1" class="fld" enterkeyhint="enter" data-enter="dm-send" aria-label="1:1 메시지" placeholder="메시지 입력 · 원문은 최근 7일간 남습니다">${esc(draft)}</textarea>
      ${records.buttonHtml()}
      <button class="btn btn-p m-send" data-act="dm-send" aria-label="전송"><span class="t-long">전송</span><span class="t-short" aria-hidden="true">➤</span></button></div></footer>
  </section>`;
}

function cardHtml(s) {
  const speakers = s.speakers?.length ? s.speakers : (s.brief || s.text ? [{ name: '요약', text: s.brief || s.text, n: s.count || 0, cut: false }] : []);
  const who = speakers.map(sp => {
    const sumN = String(sp.text || '').length;
    const bits = [`대화 ${sp.n || 0}회`];
    if (sp.src != null) bits.push(`원문 ${sp.src}자`);
    bits.push(`요약 ${sumN}자`);
    return `<div class="dm-who"><b>${esc(sp.name)}</b><div class="small muted">${bits.join(' · ')}${sp.cut ? ' · 300자에서 잘림' : ''}</div><div class="small muted">주요 내용</div><div>${esc(sp.text)}</div></div>`;
  }).join('');
  const until = shiftMonths(s.at, KEEP_MONTHS);
  return `<article class="dm-card"><div class="small muted">요약 카드 · ${esc(String(s.at || '').slice(0, 10))} ${esc(hm(s.at))} · ${s.count || 0}건 · ${esc(until)}까지</div>
    <h3>정리 요약</h3><div class="dm-brief">${esc(s.brief || speakers.map(sp => `${sp.name}: ${sp.text}`).join('\n'))}</div>
    ${who}<div class="small muted mt">${s.by ? esc(s.by) + '가 요약했습니다. ' : s.model ? 'AI가 요약했습니다. ' : ''}대화 원문은 최근 7일만 남고, 그 이전에는 이 요약만 남습니다.</div></article>`;
}

export function inviteHtml() {
  if (!inviting) return '';
  const opts = members.map(m => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('');
  return `<div class="side-note"><label class="small" for="dm-peer">조직원</label>
    <select id="dm-peer" class="sel dm-pick" aria-label="1:1로 초대할 조직원"><option value="">초대할 사람</option>${opts || '<option value="" disabled>초대할 조직원이 없습니다</option>'}</select></div>`;
}
