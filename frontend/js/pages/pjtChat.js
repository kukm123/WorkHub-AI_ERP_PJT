/**
 * v5.7 PJT 대화방 메시지 기능(슬랙·디스코드 방식).
 * - 답글 스레드: 말풍선 [💬 답글] → 오른쪽 답글 창. 답글은 흐름에 나오지 않고 원글 아래 '답글 n개'로 모인다. [# 스레드에도 보내기]
 * - 반응: 👍 ✅ 👀 🙏 🎉 ❤️ 😂 (누르면 켜고, 다시 누르면 끔). 누가 눌렀는지는 마우스를 올리면 보인다.
 * - 내 글 수정(수정됨 표시)·삭제(자리만 남김) · 고정(📌, 머리줄 [고정] 목록) · 방 검색(🔍, 앞선 대화까지)
 * - @멘션: 입력 중 @ 를 치면 투입 인력 이름 고르기, 나를 부른 글은 노란 띠, 스레드 버블에 @n
 * - 스레드 설정(⚙): 이름·주제·보관(PM 또는 만든 사람). 보관된 스레드는 읽기만.
 * 화면 상태만 여기 두고, 대화 데이터(d)·스레드(th)는 pjt.js 가 넘겨 준다(bind).
 */
import { S } from '../core/state.js';
import { esc } from '../core/util.js';
import { del, get, patch, post } from '../core/api.js';
import { toast } from '../core/toast.js';

let H = null;
export const bind = h => { H = h; };

let menuFor = '', pickFor = '', editFor = '', editDraft = '';
let rp = null;                // 답글 창 { id, data: {parent, replies}, n, draft, also }
let search = null;            // { q, res }
let pinsOpen = false, mineOpen = false, thSet = null;   // 고정 목록 · 내 답글 · 스레드 설정 { id, name, topic }
export function reset() { menuFor = pickFor = editFor = editDraft = ''; rp = null; search = null; pinsOpen = mineOpen = false; thSet = null; }
export const replyOpen = () => !!rp;
export const editing = () => editFor;

const d = () => H.d();
const me = () => S.user.id;
const canChat = () => !!d()?.can_chat;
const thOf = id => d().project.threads.find(t => t.id === id) || { id: 'main', name: '전체' };
export const archived = id => !!thOf(id).archived;
export const canManage = id => { const t = thOf(id); return !d().readonly && (d().perm_codes?.pjt === 'approve' || (t.by && t.by === me())); };
const cmdLike = t => /^\//.test(t || '') || /^@(에이전트|ai)(\s|$)/i.test(t || '');

// ---------- 멘션 ----------
const people = () => d()?.people || [];
const myName = () => S.user.name || d()?.names?.[me()] || '';
/** 글 → html: 이스케이프한 뒤 @이름(투입 인력·에이전트)만 강조 */
export function textHtml(text) {
  let h = esc(text || '');
  const names = [...new Set([...people().map(p => p.name), '에이전트'])].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!names.length) return h;
  const re = new RegExp(`@(${names.map(n => esc(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g');
  return h.replace(re, (all, n) => `<span class="ment ${n === myName() ? 'me' : ''}">@${n}</span>`);
}
export const mentionsMe = m => m.kind === 'text' && !m.deleted && !!myName() && (m.text || '').includes('@' + myName());
/** 입력 끝의 @토큰(@ 다음 글자들) */
const atTok = s => (String(s || '').match(/(^|\s)@([^\s@]{0,10})$/) || [])[2];
export function mentionPop(draft, withAgent) {
  const tok = atTok(draft);
  if (tok === undefined) return '';
  const hits = people().filter(p => p.id !== me() && p.name.startsWith(tok)).slice(0, 6);
  const agent = withAgent && /^@[^\s]*$/.test(draft) && '에이전트'.startsWith(tok);
  return [...hits.map(p => `<button data-act="pjt-ment" data-name="${esc(p.name)}"><b>@${esc(p.name)}</b><span class="muted">${esc(p.role || '투입 인력')}</span></button>`),
    agent ? '<button data-act="pjt-ment" data-name="에이전트"><b>@에이전트 질문</b><span class="muted">할일·예산·결재 현황 조회 · 할일·발주 제안</span></button>' : ''].join('');
}
export const fillMention = (draft, name) => draft.replace(/@([^\s@]{0,10})$/, '@' + name + ' ');

// ---------- 답글 읽음(이 기기) ----------
const RK = () => `wh_pjt_reseen_${me()}_${d().project.id}`;
const rseen = () => { try { return JSON.parse(localStorage.getItem(RK()) || '{}'); } catch { return {}; } };
const rsave = m => { try { localStorage.setItem(RK(), JSON.stringify(m)); } catch { /* 표시만 빠짐 */ } };
function markReplies(root) { if (!root?.re_t) return; const m = rseen(); if ((m[root.id] || '') < root.re_t) { m[root.id] = root.re_t; rsave(m); } }
/** 내가 쓴 원글이거나 답글을 단 스레드에 남이 새 답글을 달았는지 */
const involved = m => m.who === me() || (m.re_who || []).includes(me());
export const newReplies = m => !!m.nre && involved(m) && (m.re_who || []).at(-1) !== me() && (rseen()[m.id] || '') < (m.re_t || '');
export const myThreads = () => H.allMsgs().filter(m => !m.re && m.nre && involved(m)).sort((a, b) => (b.re_t || '').localeCompare(a.re_t || ''));

// ---------- 말풍선 꾸밈 ----------
const reactable = m => (m.kind === 'text' || m.kind === 'card') && !m.deleted && canChat();
function rxRow(m) {
  const rx = Object.entries(m.rx || {}).filter(([, w]) => w.length);
  const can = reactable(m);
  if (!rx.length && pickFor !== m.id) return '';
  const chips = rx.map(([e, w]) => {
    const names = w.map(u => u === me() ? '나' : H.nm(u)).join(', ');
    return `<button class="rx ${w.includes(me()) ? 'on' : ''}" ${can ? `data-act="pjt-rx" data-id="${m.id}" data-e="${e}"` : 'disabled'} title="${esc(names)}" aria-label="${e} ${w.length}명: ${esc(names)}${can ? (w.includes(me()) ? ' · 누르면 취소' : ' · 누르면 나도') : ''}">${e} <b>${w.length}</b></button>`;
  }).join('');
  const pick = pickFor === m.id ? `<span class="rx-pick" role="group" aria-label="반응 고르기">${(d().reacts || []).map(e => `<button data-act="pjt-rx" data-id="${m.id}" data-e="${e}" aria-label="${e} 반응">${e}</button>`).join('')}</span>` : '';
  return `<div class="rx-row">${chips}${pick}</div>`;
}
function replyLine(m) {
  if (!m.nre || m.re) return '';
  const who = (m.re_who || []).slice(-3).map(u => `<span class="avatar xs" style="background:${H.hue(u)}" aria-hidden="true">${H.initial(H.nm(u))}</span>`).join('');
  const fresh = newReplies(m);
  return `<button class="re-line ${fresh ? 'new' : ''}" data-act="pjt-re-open" data-id="${m.id}">${who}<b>답글 ${m.nre}개</b><span class="muted">${fresh ? '새 답글 · ' : ''}마지막 ${H.when(m.re_t)}</span></button>`;
}
function tools(m, inPanel) {
  if (!reactable(m)) return '';
  const mine = m.who === me() && m.kind === 'text' && !cmdLike(m.text);
  const open = !archived(m.th);
  const b = (act, label, ic, x = '') => `<button class="mt-b" data-act="${act}" data-id="${m.id}" title="${label}" aria-label="${label}"${x}>${ic}</button>`;
  return `<div class="mtools ${menuFor === m.id ? 'show' : ''}" role="toolbar" aria-label="메시지 동작">
    ${b('pjt-rx-pick', '반응 남기기', '😊')}${!inPanel && open && !m.re ? b('pjt-re-open', '답글 달기', '💬') : ''}
    ${!inPanel && open && (!m.re || m.also) ? b('pjt-pin', m.pin ? '고정 해제' : '고정하기', '📌', ` data-on="${m.pin ? '0' : '1'}"`) : ''}
    ${mine && open ? b('pjt-edit', '수정', '✏️') + b('pjt-del', '삭제', '🗑', ' data-confirm="이 메시지를 삭제할까요? 답글은 남고 내용만 지워집니다."') : ''}</div>
    <button class="mt-more" data-act="pjt-menu" data-id="${m.id}" aria-label="메시지 동작 열기" aria-expanded="${menuFor === m.id}">⋯</button>`;
}
/** 일반 글 말풍선 본문(멘션 강조·수정됨·삭제됨·편집 중) */
export function bubble(m, extra = '', inPanel = false) {
  if (m.deleted) return `<div class="bubble del">삭제된 메시지입니다.</div>`;
  if (editFor === m.id) {
    return `<div class="bubble edit"><textarea id="pjt-edit-inp" class="fld" rows="2" data-enter="pjt-edit-save" aria-label="메시지 수정">${esc(editDraft)}</textarea>
      <div class="row mt" style="justify-content:flex-end;gap:.35rem"><span class="small muted grow">Enter 저장 · Esc 취소</span><button class="btn tiny" data-act="pjt-edit-x" data-esc="1">취소</button><button class="btn btn-p tiny" data-act="pjt-edit-save">저장</button></div></div>`;
  }
  const quote = m.re && m.also && !inPanel ? (() => { const r = H.allMsgs().find(x => x.id === m.re); return `<button class="re-quote" data-act="pjt-re-open" data-id="${m.re}">↳ 답글 · ${r ? esc((r.deleted ? '삭제된 메시지' : r.text || '카드').slice(0, 40)) : '원글 보기'}</button>`; })() : '';
  return `${quote}<div class="bubble ${mentionsMe(m) ? 'ment-me' : ''}" style="white-space:pre-wrap;word-break:break-word">${textHtml(m.text)}${m.edited ? ' <span class="small muted edited" title="수정 ' + esc(H.when(m.edited)) + '">(수정됨)</span>' : ''}</div>${extra}`;
}
/** 말풍선 아래(반응·답글 줄)와 동작 줄 */
export const below = m => rxRow(m) + replyLine(m);
export const toolbar = (m, inPanel = false) => tools(m, inPanel);
export const pinTag = m => m.pin && !m.deleted ? '<span class="pin-tag" title="고정된 메시지">📌 고정</span>' : '';

// ---------- 답글 창 ----------
async function openReply(id) {
  const data = await get(`/pjt-msgs/${encodeURIComponent(id)}/replies`);
  const same = rp?.id === data.parent.id;
  rp = { id: data.parent.id, data, n: data.parent.nre || 0, draft: same ? rp.draft : '', also: same ? rp.also : false, toBottom: !same || data.replies.length > (rp?.data.replies.length || 0) };
  if (data.parent.th && data.parent.th !== H.th()) H.setTh(data.parent.th);
  markReplies(data.parent);
  menuFor = pickFor = '';
}
/** 새로고침 뒤 원글의 답글 수가 바뀌었으면 답글을 다시 받는다(그리기 뒤 한 번) */
export async function syncReply() {
  if (!rp) return false;
  const root = H.allMsgs().find(m => m.id === rp.id);
  if (!root || (root.nre || 0) === rp.n && (root.u || '') === (rp.data.parent.u || '')) return false;
  try { await openReply(rp.id); return true; } catch { return false; }
}
function replyRow(m) {
  const mine = m.who === me(), who = H.nm(m.who);
  if (m.kind === 'card') return `<div class="small muted">카드 메시지 · 대화창에서 보기</div>`;
  return `<div class="mrow ${mine ? 'mine' : ''}" data-mid="${m.id}">${mine ? '' : `<div class="avatar" style="background:${H.hue(m.who)}" aria-hidden="true">${H.initial(who)}</div>`}
    <div class="mcol"><div class="small muted" style="margin-bottom:.15rem">${mine ? '' : esc(who) + ' · '}${H.when(m.t)}${m.also ? ' · # 스레드에도 보냄' : ''}</div>${bubble(m, '', true)}${rxRow(m)}</div>${tools(m, true)}</div>`;
}
export function replySheet() {
  if (!rp) return '';
  const { parent, replies } = rp.data, t = thOf(parent.th);
  const can = canChat() && !archived(parent.th);
  const pp = rp.draft ? mentionPop(rp.draft, false) : '';
  return `<div class="sheet-back" data-act="pjt-re-x" aria-hidden="true"></div>
  <aside class="sheet re-sheet" role="dialog" aria-modal="true" aria-label="답글 스레드">
    <div class="sheet-head"><div class="grow" style="min-width:0"><div class="bold">답글</div><div class="small muted trunc"># ${esc(t.name)} · 답글 ${replies.filter(r => !r.deleted).length}개</div></div>
      <button class="btn" data-act="pjt-re-x" data-esc="1" aria-label="답글 창 닫기">✕</button></div>
    <div class="sheet-body re-body" id="re-body">
      <div class="re-root">${replyRow(parent)}</div>
      <div class="re-sep"><span>답글 ${replies.length}개</span></div>
      ${replies.map(replyRow).join('') || '<div class="small muted center" style="padding:1rem">아직 답글이 없습니다. 첫 답글을 남겨 보세요.</div>'}
    </div>
    ${can ? `<div class="sheet-foot re-foot"><div id="re-pop" class="m-pop" style="display:${pp ? 'block' : 'none'}">${pp}</div>
      <textarea id="re-inp" class="fld" rows="2" data-enter="pjt-re-send" aria-label="답글 입력" placeholder="답글 남기기 · @이름 으로 부르기">${esc(rp.draft)}</textarea>
      <div class="row" style="justify-content:space-between;gap:.5rem;width:100%"><label class="small row" style="gap:.3rem"><input type="checkbox" id="re-also" ${rp.also ? 'checked' : ''}> # ${esc(t.name)}에도 보내기</label>
      <button class="btn btn-p" data-act="pjt-re-send">답글 보내기</button></div></div>`
    : `<div class="sheet-foot small muted">${archived(parent.th) ? '보관된 스레드라 답글을 달 수 없습니다.' : '대화에 참여할 수 있는 사람만 답글을 달 수 있습니다.'}</div>`}
  </aside>`;
}

// ---------- 고정 · 내 답글 · 검색 · 스레드 설정 ----------
const pinsHere = () => (d().pins || []).filter(m => m.th === H.th() && !m.deleted);
export const pinCount = () => pinsHere().length;
export const myNewCount = () => myThreads().filter(newReplies).length;
function sheet(title, sub, body, x, extraHead = '') {
  return `<div class="sheet-back" data-act="${x}" aria-hidden="true"></div>
  <aside class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="sheet-head"><div class="grow" style="min-width:0"><div class="bold">${esc(title)}</div><div class="small muted trunc">${sub}</div></div>${extraHead}
    <button class="btn" data-act="${x}" data-esc="1" aria-label="${esc(title)} 닫기">✕</button></div><div class="sheet-body">${body}</div></aside>`;
}
const hitRow = (m, act, extra = '') => `<li><button class="hit" data-act="${act}" data-id="${m.id}" data-th="${esc(m.th)}" data-re="${esc(m.re || '')}"${extra}>
  <span class="small muted">${esc(H.nm(m.who))} · # ${esc(thOf(m.th).name)} · ${H.when(m.t)}${m.re ? ' · 답글' : ''}</span><span class="hit-t">${m.hl || textHtml(m.text || '(카드)')}</span></button></li>`;
function pinSheet() {
  const list = pinsHere();
  return sheet('고정된 메시지', `# ${esc(thOf(H.th()).name)} · ${list.length}개`, list.length ? `<ol class="hits">${list.map(m => hitRow(m, 'pjt-go')).join('')}</ol>` : '<div class="small muted center" style="padding:2rem">고정된 메시지가 없습니다. 말풍선의 📌 로 고정합니다.</div>', 'pjt-pins');
}
function mineSheet() {
  const list = myThreads();
  return sheet('내 답글 스레드', `내가 쓰거나 답글을 단 글 ${list.length}개 · 새 답글 ${list.filter(newReplies).length}개`,
    list.length ? `<ol class="hits">${list.map(m => `<li><button class="hit ${newReplies(m) ? 'new' : ''}" data-act="pjt-re-open" data-id="${m.id}"><span class="small muted">${esc(H.nm(m.who))} · # ${esc(thOf(m.th).name)} · 답글 ${m.nre}개 · 마지막 ${H.when(m.re_t)}${newReplies(m) ? ' · <b class="new-t">새 답글</b>' : ''}</span><span class="hit-t">${m.deleted ? '삭제된 메시지' : textHtml(m.text || '(카드)')}</span></button></li>`).join('')}</ol>`
      : '<div class="small muted center" style="padding:2rem">아직 참여한 답글 스레드가 없습니다.</div>', 'pjt-mine');
}
const mark = (text, q) => { const h = esc(text), k = esc(q); const i = h.toLowerCase().indexOf(k.toLowerCase()); return i < 0 ? h : h.slice(0, i) + '<mark>' + h.slice(i, i + k.length) + '</mark>' + h.slice(i + k.length); };
function searchSheet() {
  const r = search.res;
  const body = `<div class="row" style="gap:.4rem;margin-bottom:.6rem"><input id="pjt-q" class="fld grow" maxlength="50" placeholder="글·보낸 사람 찾기" value="${esc(search.q)}" data-enter="pjt-search-go" aria-label="찾을 말"><button class="btn btn-p" data-act="pjt-search-go">찾기</button></div>
    ${!r ? '<div class="small muted">이 방의 모든 스레드·답글·앞선 대화까지 찾습니다.</div>'
      : r.hits.length ? `<div class="small muted mb">'${esc(r.q)}' ${r.hits.length}건${r.more ? '(최근 50건까지)' : ''}</div><ol class="hits">${r.hits.map(m => hitRow({ ...m, hl: mark(m.text, r.q) }, 'pjt-go')).join('')}</ol>`
        : `<div class="small muted center" style="padding:1.5rem">'${esc(r.q)}' 이(가) 들어간 글이 없습니다.</div>`}`;
  return sheet('대화 검색', esc(d().project.code), body, 'pjt-search');
}
function thSheet() {
  const t = thOf(thSet.id), main = t.id === 'main';
  const body = `${main ? '' : `<label class="lbl" for="ts-name">스레드 이름</label><input id="ts-name" class="fld" maxlength="30" value="${esc(thSet.name)}">`}
    <label class="lbl mt" for="ts-topic">주제 <span class="muted small">(머리줄 아래에 보임, 120자)</span></label><input id="ts-topic" class="fld" maxlength="120" placeholder="예: 12월 릴리스 QA 일정·이슈" value="${esc(thSet.topic)}">
    <div class="row mt" style="justify-content:flex-end"><button class="btn btn-p" data-act="pjt-ts-save">저장</button></div>
    ${main ? '' : `<div class="pane mt" style="padding:.75rem"><div class="bold small">${t.archived ? '보관된 스레드' : '스레드 보관'}</div><div class="small muted">${t.archived ? '읽기만 할 수 있습니다. 보관을 풀면 다시 글을 쓸 수 있어요.' : '논의가 끝난 스레드를 접어 둡니다. 글은 그대로 남고 읽기 전용이 됩니다.'}</div>
      <button class="btn mt ${t.archived ? '' : 'btn-d'}" data-act="pjt-ts-arch" data-on="${t.archived ? '0' : '1'}" ${t.archived ? '' : 'data-confirm="이 스레드를 보관할까요? 보관하면 읽기 전용이 됩니다."'}>${t.archived ? '보관 해제' : '보관하기'}</button></div>`}`;
  return sheet('스레드 설정', `# ${esc(t.name)}${t.by ? ' · 만든 사람 ' + esc(H.nm(t.by)) : ''}`, body, 'pjt-ts');
}
export const sheets = () => (pinsOpen ? pinSheet() : '') + (mineOpen ? mineSheet() : '') + (search ? searchSheet() : '') + (thSet ? thSheet() : '') + replySheet();

/** 메시지 하나로 가서 깜빡여 보인다(필요하면 앞선 대화를 더 불러옴) */
async function goTo(id, tid, re) {
  pinsOpen = mineOpen = false; search = null;
  if (re) { await openReply(re); H.later(() => flash(`#re-body [data-mid="${CSS.escape(id)}"]`)); return; }
  if (tid && tid !== H.th()) H.setTh(tid);
  for (let i = 0; i < 10 && !H.allMsgs().some(m => m.id === id); i++) { if (!(await H.loadOlder())) break; }
  if (!H.allMsgs().some(m => m.id === id)) { toast('찾은 글을 대화창에서 불러오지 못했습니다.'); return; }
  H.later(() => flash(`#pjt-chat [data-mid="${CSS.escape(id)}"]`));
}
function flash(sel) { const e = document.querySelector(sel); if (!e) return; e.scrollIntoView({ block: 'center' }); e.classList.add('hit-flash'); setTimeout(() => e.classList.remove('hit-flash'), 2000); }

// ---------- 동작 ----------
/** 처리했으면 pjt.js act 의 반환값(false=다시 그림, true=다시 받음), 아니면 undefined */
export async function act(a, el) {
  const id = el.dataset.id;
  if (a === 'pjt-menu') { menuFor = menuFor === id ? '' : id; pickFor = ''; return false; }
  if (a === 'pjt-rx-pick') { pickFor = pickFor === id ? '' : id; return false; }
  if (a === 'pjt-rx') { await post(`/pjt-msgs/${id}/react`, { e: el.dataset.e }); pickFor = ''; menuFor = ''; if (rp) await openReply(rp.id); return true; }
  if (a === 'pjt-re-open') { await openReply(id); return false; }
  if (a === 'pjt-re-x') { rp = null; return false; }
  if (a === 'pjt-re-send') {
    const t = (document.getElementById('re-inp')?.value ?? rp.draft).trim();
    if (!t) return false;
    const also = !!document.getElementById('re-also')?.checked;
    try { await post(`/pjt-msgs/${rp.id}/replies`, { text: t, also }); }
    catch (e) { rp.draft = t; if (e?.message && !/입력창/.test(e.message)) e.message += ' · 쓴 답글은 그대로 두었습니다.'; throw e; }
    rp.draft = ''; rp.also = false;
    await openReply(rp.id);
    H.later(() => { const b = document.getElementById('re-body'); if (b) b.scrollTop = b.scrollHeight; document.getElementById('re-inp')?.focus(); });
    return true;
  }
  if (a === 'pjt-pin') { await post(`/pjt-msgs/${id}/pin`, { on: el.dataset.on === '1' }); menuFor = ''; toast(el.dataset.on === '1' ? '고정했습니다. 머리줄 📌 에서 모아 봅니다.' : '고정을 풀었습니다.'); return true; }
  if (a === 'pjt-edit') { const m = [...H.allMsgs(), ...(rp?.data.replies || []), ...(rp ? [rp.data.parent] : [])].find(x => x.id === id); editFor = id; editDraft = m?.text || ''; menuFor = ''; H.later(() => { const i = document.getElementById('pjt-edit-inp'); i?.focus(); i?.setSelectionRange(editDraft.length, editDraft.length); }); return false; }
  if (a === 'pjt-edit-x') { editFor = ''; return false; }
  if (a === 'pjt-edit-save') {
    const t = (document.getElementById('pjt-edit-inp')?.value ?? editDraft).trim();
    if (!t) { toast('내용을 비울 수는 없습니다. 지우려면 🗑 삭제를 쓰세요.'); return false; }
    await patch(`/pjt-msgs/${editFor}`, { text: t });
    editFor = ''; if (rp) await openReply(rp.id);
    return true;
  }
  if (a === 'pjt-del') { await del(`/pjt-msgs/${id}`); menuFor = ''; toast('메시지를 삭제했습니다.'); if (rp) await openReply(rp.id); return true; }
  if (a === 'pjt-ment') {
    const inRe = !!rp && document.activeElement?.id === 're-inp' || el.closest('#re-pop');
    if (inRe) { rp.draft = fillMention(document.getElementById('re-inp')?.value ?? rp.draft, el.dataset.name); H.later(() => { const i = document.getElementById('re-inp'); i?.focus(); i?.setSelectionRange(rp.draft.length, rp.draft.length); }); }
    else H.mention(el.dataset.name);
    return false;
  }
  if (a === 'pjt-pins') { pinsOpen = !pinsOpen; return false; }
  if (a === 'pjt-mine') { mineOpen = !mineOpen; return false; }
  if (a === 'pjt-search') { search = search ? null : { q: '', res: null }; if (search) H.later(() => document.getElementById('pjt-q')?.focus()); return false; }
  if (a === 'pjt-search-go') {
    const q = (document.getElementById('pjt-q')?.value || '').trim();
    if (!q) { toast('찾을 말을 입력하세요.'); return false; }
    search = { q, res: await get(`/projects/${encodeURIComponent(d().project.id)}/search?q=${encodeURIComponent(q)}`) };
    return false;
  }
  if (a === 'pjt-go') { await goTo(id, el.dataset.th, el.dataset.re); return false; }
  if (a === 'pjt-ts') { const t = thOf(el.dataset.th || H.th()); thSet = thSet ? null : { id: t.id, name: t.name, topic: t.topic || '' }; return false; }
  if (a === 'pjt-ts-save') {
    const body = { topic: document.getElementById('ts-topic')?.value ?? '' };
    if (thSet.id !== 'main') body.name = document.getElementById('ts-name')?.value ?? thSet.name;
    await patch(`/projects/${encodeURIComponent(d().project.id)}/threads/${encodeURIComponent(thSet.id)}`, body);
    thSet = null; toast('스레드 설정을 저장했습니다.');
    return true;
  }
  if (a === 'pjt-ts-arch') {
    const on = el.dataset.on === '1';
    await patch(`/projects/${encodeURIComponent(d().project.id)}/threads/${encodeURIComponent(thSet.id)}`, { archived: on });
    thSet = null; toast(on ? '스레드를 보관했습니다(읽기 전용).' : '보관을 풀었습니다.');
    return true;
  }
  return undefined;
}

/** 그린 뒤: 답글 창을 처음 열었거나 새 답글이 오면 맨 아래로 */
export function after() {
  if (!rp?.toBottom) return;
  const b = document.getElementById('re-body');
  if (b) { b.scrollTop = b.scrollHeight; rp.toBottom = false; }
}

export function input(el) {
  if (el.id === 'pjt-edit-inp') { editDraft = el.value; return true; }
  if (el.id === 're-inp' && rp) {
    rp.draft = el.value;
    const p = document.getElementById('re-pop'), h = mentionPop(rp.draft, false);
    if (p) { p.innerHTML = h; p.style.display = h ? 'block' : 'none'; }
    return true;
  }
  if (el.id === 're-also' && rp) { rp.also = el.checked; return true; }
  return false;
}
export function change(el) { if (el.id === 're-also' && rp) { rp.also = el.checked; return true; } return false; }
