/**
 * my AI 의 AI 요약 두 가지.
 * 1) 업로드 파일: 대화창에 끌어다 놓기 / [📎 문서] → 제목 입력 → 업로드 → PJT 증빙과 같은 처리(서버 안 md 변환 → 300자 요약,
 *    스캔 PDF·사진은 '텍스트 없음' · 요약 없음, AI OCR 사용 안 함 v4.48). 개인 문서라 본인만 본다. 대화에는 문서 카드가 남고, 처리 상태를 다시 읽어 갱신한다.
 * 2) 텍스트 구간: 대화 내용이나 입력창에서 마우스로 범위를 지정하면 [선택 영역 AI 요약]이 떠서, 지정한 부분만 300자로 요약한다.
 * 둘 다 외부 AI(설정 > AI·MCP 연결 > AI 연결에서 배정한 연결)로 전송될 수 있으므로 카드에 외부 처리 안내를 붙인다.
 * 구현 시점: Phase 6
 */
import { S } from '../core/state.js';
import { esc } from '../core/util.js';
import { get, post, del } from '../core/api.js';
import { toast } from '../core/toast.js';
import { DOTS, makeDocs } from '../pages/pjtDocs.js';
import * as M from './messages.js';

export const NOTICE = "[외부 처리 안내] 'AI 처리'를 켜면 이 파일의 원문(PDF·이미지) 또는 본문 텍스트가 외부 AI 서비스(소유자가 설정한 AI 연결, 예: Claude·GPT)로 전송되어 텍스트(md) 변환과 300자 요약에 쓰입니다. 결과는 사내 서버에만 저장되고 본인만 볼 수 있습니다. 민감한 문서는 [AI 처리 안 함]을 고르세요.";
export const docs = makeDocs({ files: '/bot/files', upload: () => '/bot/files', notice: NOTICE, label: '내 문서',
  onUploaded: f => added(f),
  onReprocess: id => { const m = M.todayList().find(x => x.card?.type === 'myfile' && x.card.id === id); if (m) { m.card.snap = { ...m.card.snap, status: '대기', note: '' }; M.save(); watch(m.id); } } });
export const SEL_MIN = 20;

const redraw = () => globalThis.dispatchEvent(new Event('wh:render'));
const busyStates = ['대기', '처리 중'];
const watching = new Set();

/** 업로드 직후: 대화에 카드 남기고 처리 상태를 따라간다 */
export function added(f) {
  const m = M.card({ type: 'myfile', id: f.id, snap: f }, 'me');
  watch(m.id);
}

/** 카드의 처리 상태를 3초마다 다시 읽어(최대 3분) 바뀌면 다시 그린다. 새로고침 뒤에도 처리 중 카드는 이어서 따라간다. */
export function watch(mid) {
  if (watching.has(mid)) return;
  watching.add(mid);
  let n = 0;
  const tick = async () => {
    const m = M.find(mid);
    if (!m || !m.card?.snap) { watching.delete(mid); return; }
    try {
      const f = await get(`/bot/files/${m.card.id}`);
      if (JSON.stringify(f) !== JSON.stringify(m.card.snap)) { m.card.snap = f; M.save(); redraw(); }
      if (!busyStates.includes(f.status) || ++n > 60) { watching.delete(mid); return; }
    } catch { if (++n > 60) { watching.delete(mid); return; } }
    setTimeout(tick, 3000);
  };
  setTimeout(tick, 1500);
}
export function resume() {
  for (const m of M.todayList()) if (m.card?.type === 'myfile' && busyStates.includes(m.card.snap?.status)) watch(m.id);
}

export function fileCard(m) {
  return docs.card(m.card.snap, { readonly: false, closing: false, my_role: 'PM' }, { nm: () => S.user?.name || '나' });
}

// ---------- 범위 지정 요약 ----------
let sel = '';
export const selection = () => sel;

/** 대화(#m-chat) 또는 입력창(#inp)에서 지정한 범위를 읽어 떠 있는 버튼을 보이거나 숨긴다 */
export function trackSelection() {
  const btn = ensureBtn();
  const inp = document.getElementById('inp'), chat = document.getElementById('m-chat');
  let text = '', rect = null;
  if (inp && document.activeElement === inp && inp.selectionEnd > inp.selectionStart) {
    text = inp.value.slice(inp.selectionStart, inp.selectionEnd);
    rect = inp.getBoundingClientRect();
  } else {
    const s = globalThis.getSelection?.();
    if (s && s.rangeCount && !s.isCollapsed && chat && chat.contains(s.anchorNode) && chat.contains(s.focusNode)) {
      text = s.toString();
      rect = s.getRangeAt(0).getBoundingClientRect();
    }
  }
  sel = text.trim();
  if (sel.length < SEL_MIN || !rect) { btn.style.display = 'none'; return; }
  btn.textContent = `✂ 선택 영역 AI 요약 (${sel.length.toLocaleString('ko-KR')}자)`;
  btn.style.display = 'block';
  const top = Math.min(globalThis.innerHeight - 44, rect.bottom + 6), left = Math.max(8, Math.min(globalThis.innerWidth - 260, rect.left));
  btn.style.top = top + 'px'; btn.style.left = left + 'px';
}
export function hideSelBtn() { const b = document.getElementById('sel-sum-btn'); if (b) b.style.display = 'none'; }
function ensureBtn() {
  let b = document.getElementById('sel-sum-btn');
  if (!b) {
    b = document.createElement('button');
    b.id = 'sel-sum-btn'; b.className = 'btn btn-p sel-sum'; b.dataset.act = 'sel-sum'; b.type = 'button';
    b.addEventListener('mousedown', e => e.preventDefault());       // 눌러도 범위 선택이 풀리지 않게
    document.body.appendChild(b);
  }
  return b;
}

/** 지정한 범위를 서버에 보내 300자 요약 → 대화에 요약 카드 */
export async function summarize() {
  const text = sel;
  hideSelBtn();
  globalThis.getSelection?.()?.removeAllRanges();
  if (text.length < SEL_MIN) return;
  const typing = M.push({ who: 'bot', kind: 'typing' });
  redraw();
  try {
    const r = await post('/bot/summarize', { text });
    M.remove(typing.id);
    M.card({ type: 'selsum', src: text.length > 120 ? text.slice(0, 120) + '…' : text, chars: r.chars, summary: r.summary });
  } catch (e) {
    M.remove(typing.id);
    M.bot('⚠ ' + (e.message || '요약에 실패했습니다.'));
  }
  redraw();
}

export function selCard(c) {
  return `<div class="card" style="width:min(34rem,100%)"><div class="card-k">선택 영역 AI 요약 · ${c.chars.toLocaleString('ko-KR')}자 → ${c.summary.length}자</div>
    <div class="doc-sum" style="margin-top:0"><div class="small">${esc(c.summary)}</div></div>
    <details class="mt"><summary class="small muted">지정한 범위 보기</summary><div class="small muted" style="white-space:pre-wrap">${esc(c.src)}</div></details>
    <div class="small muted mt">[외부 처리] 지정한 글이 외부 AI(소유자가 설정한 AI 연결)로 전송되어 요약되었습니다.</div></div>`;
}

// ---------- 내 문서 목록(v4.66): 지난 대화에 묻힌 파일도 한 곳에서 찾아 바로 연다 ----------
let list = null, listErr = '', q = '';
const IMGS = ['.png', '.jpg', '.jpeg', '.webp'];
const kb = n => (n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB');
const when = t => (t || '').slice(0, 16).replace('T', ' ');
export const listOpen = () => list !== null;
export async function openList() {
  list = []; listErr = ''; q = '';
  try { list = (await get('/bot/files')).files || []; } catch (e) { listErr = e.message || '목록을 불러오지 못했습니다.'; }
}
export function closeList() { list = null; q = ''; }
/** 내 문서 영구 삭제(v4.72): 확인은 data-confirm 디자인 모달이 먼저 받는다. 서버가 지운 뒤 목록에서도 뺀다. */
export async function removeMine(fid) {
  try {
    await del(`/bot/files/${fid}`);
    if (list) list = list.filter(x => x.id !== fid);
    toast('삭제했습니다(영구 삭제 · 복구 불가).');
  } catch (e) { toast(e.message || '삭제하지 못했습니다.'); }
  redraw();
}
/** 검색: 다시 그리지 않고(입력 포커스 유지) 줄만 숨긴다 */
export function filterList(v) {
  q = v;
  const k = v.trim().toLowerCase();
  let shown = 0;
  document.querySelectorAll('.mf-row').forEach(r => { const hit = !k || r.dataset.key.includes(k); r.hidden = !hit; shown += hit; });
  const e = document.getElementById('mf-empty');
  if (e) e.hidden = shown > 0;
}
function row(f) {
  const img = IMGS.includes(f.ext), gone = f.stored === false;
  const chip = gone ? '<span class="chip bad">파일 없음</span>' : img && f.status === '텍스트 없음' ? '<span class="chip">원본만</span>'
    : ['대기', '처리 중'].includes(f.status) ? `<span class="chip warn">처리 중${DOTS}</span>`
    : `<span class="chip ${f.status === '완료' ? 'ok' : f.status === '텍스트 없음' ? 'warn' : f.status === '실패' ? 'bad' : ''}">${esc(f.fail === 'locked' ? '실패 · 암호' : f.status)}</span>`;
  const key = esc(`${f.title} ${f.name} ${when(f.t)}`.toLowerCase());
  return `<div class="mf-row" data-key="${key}">
    <div class="row" style="flex-wrap:nowrap;align-items:flex-start;gap:.5rem"><div style="min-width:0" class="grow">
      <div class="bold trunc">${esc(f.title)}</div>
      <div class="small muted trunc">${esc(f.name)} · ${kb(f.size)} · ${esc(when(f.t))}</div></div>${chip}</div>
    ${f.summary ? `<div class="small muted mf-sum">${esc(f.summary)}</div>` : ''}
    <div class="row mt" style="gap:.35rem">${gone ? '<span class="small muted">서버 재시작 때 지워진 파일입니다. 다시 올려 주세요.</span>' : `
      <button class="btn tiny" data-act="fd-md" data-id="${esc(f.id)}" data-ext="${esc(f.ext)}" data-name="${esc(f.name)}" data-title="${esc(f.title)}" data-md="${f.md_chars ? 1 : ''}" data-status="${esc(f.status)}">${img ? '원본 보기' : '원본·md 보기'}</button>
      <button class="btn tiny" data-act="fd-get" data-id="${esc(f.id)}" data-name="${esc(f.name)}">원본 받기</button>`}
      <button class="btn tiny btn-d" data-act="mf-del" data-id="${esc(f.id)}" data-confirm="${esc(`「${f.title}」 문서를 영구 삭제합니다. 원본과 md 가 모두 지워지며 되돌릴 수 없습니다. 삭제하시겠습니까?`)}">삭제</button></div></div>`;
}
export function listHtml() {
  if (list === null) return '';
  const body = listErr ? `<div class="doc-empty">${esc(listErr)}</div>`
    : !list.length ? '<div class="muted small">올린 문서가 없습니다. 📎 버튼이나 대화창에 끌어다 놓아 올릴 수 있어요.</div>'
    : `<input id="mf-q" class="fld mb" type="search" placeholder="제목·파일 이름·날짜로 찾기" value="${esc(q)}" aria-label="내 문서 검색">
       <div class="mf-list">${list.map(row).join('')}</div><div id="mf-empty" class="muted small" hidden>찾는 문서가 없습니다.</div>`;
  return `<div class="sheet-back" data-act="mf-close" aria-hidden="true"></div>
  <aside class="sheet" role="dialog" aria-modal="true" aria-label="내 문서">
    <div class="sheet-head"><b class="grow">📂 내 문서${list.length ? ` <span class="small muted">${list.length}개</span>` : ''}</b>
      <button class="btn" data-act="mf-close" data-esc="1" aria-label="닫기">✕</button></div>
    <div class="sheet-body">${body}</div></aside>`;
}
