/**
 * PJT 방 증빙 문서: 파일을 대화창에 끌어다 놓거나 [📎 문서]로 고르면 업로드 창이 열린다 → 제목 입력(필수) → [업로드].
 * 업로드되면 방에 문서 카드가 올라가고, 서버가 md 변환(서버 안에서 MarkItDown → 재시도, AI OCR 없음 v4.48) → 300자 요약을 이어서 처리한다(카드 상태가 바뀜).
 * 스캔 PDF·사진은 글자를 뽑지 않는다('텍스트 없음'). 'AI 처리'를 끄면 md 만 만들고 외부로 보내지 않는다. 외부 처리 안내를 업로드 창에 항상 보여 준다.
 * my AI 개인 문서도 같은 화면 조각을 makeDocs({ files: '/bot/files', ... }) 로 쓴다(업로드 창·문서 카드·md 보기·끌어다 놓기).
 * 구현 시점: Phase 5
 */
import { S } from '../core/state.js';
import { esc } from '../core/util.js';
import { downloadFile, fetchBlob, get, post, uploadFile } from '../core/api.js';
import { docMdHtml } from '../core/md.js';
import { toast } from '../core/toast.js';

export const ACCEPT = '.pdf,.docx,.pptx,.xlsx,.txt,.md,.png,.jpg,.jpeg,.webp';
const EXTS = ACCEPT.split(',');
const MAX = 20 * 1024 * 1024;
const ICON = { '.pdf': '📄', '.png': '🖼️', '.jpg': '🖼️', '.jpeg': '🖼️', '.webp': '🖼️', '.txt': '📝', '.md': '📝', '.docx': '📃', '.pptx': '📊', '.xlsx': '📈' };
const IMG = ['.png', '.jpg', '.jpeg', '.webp'];
/* 사진·이미지는 md 변환·요약 대상이 아니다: 서버는 이미지에서 글자를 읽지 않고(MarkItDown 은 메타데이터만) AI OCR 도 쓰지 않는다(v4.48). v4.64 부터 화면에서 미리 안내 */
const IMG_NOTE = '사진·이미지 파일은 마크다운(md)으로 바꾸지 않습니다. 원본만 저장됩니다(AI OCR 사용 안 함). 글자가 필요한 문서는 PDF·DOCX 로 올려 주세요.';
/** 진행 중 표시(v4.70): 점 세 개가 차례로 깜빡인다 */
export const DOTS = '<span class="dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span>';
const TONE = { '완료': 'ok', '처리 중': 'warn', '대기': 'warn', '실패': 'bad', 'OCR 처리 안됨': 'bad', '텍스트 없음': 'warn', '저장됨': '' };

/** 문서 UI 묶음을 만든다. o = { files: '/pjt-files' | '/bot/files'(파일 API 접두어), upload: pid => 업로드 경로, notice: 외부 처리 안내 문구, label: 카드 머리글 } */
export function makeDocs(o) {
let pending = null, title = '', ai = true, md = null, dragging = false, busy = false;
const state = () => ({ pending, md });
function closeView() { if (md?.url) URL.revokeObjectURL(md.url); if (md) md.alive = false; md = null; }
function reset() { pending = null; title = ''; ai = true; closeView(); dragging = false; }
const size = n => (n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB');
const extOf = name => (name.match(/\.[^.]+$/)?.[0] || '').toLowerCase();

/** 파일 선택·드롭 → 업로드 창 열기(형식·크기는 여기서 먼저 확인, 최종 확인은 서버) */
function pick(file) {
  if (!file) return false;
  if (!EXTS.includes(extOf(file.name))) { toast('올릴 수 있는 형식: PDF, DOCX, PPTX, XLSX, TXT, MD, 이미지(PNG·JPG·WEBP)'); return false; }
  if (file.size > MAX) { toast('파일은 20MB 이하여야 합니다.'); return false; }
  pending = file; title = ''; ai = true;
  return true;
}

function uploadPanel(d) {
  if (!pending) return '';
  const ext = extOf(pending.name), img = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);
  return `<div class="doc-up" role="dialog" aria-label="증빙 문서 업로드">
    <div class="row" style="justify-content:space-between"><b>${ICON[ext] || '📎'} ${esc(o.label || '문서')} 업로드</b><button class="btn tiny" data-act="fd-cancel" data-esc="1" aria-label="업로드 취소" ${busy ? 'disabled' : ''}>✕</button></div>
    <div class="small muted mt">${esc(pending.name)} · ${size(pending.size)}</div>
    <label class="lbl mt" for="fd-title">문서 제목 <span style="color:var(--bad)">*</span></label>
    <div class="row" style="flex-wrap:nowrap"><input id="fd-title" class="fld" maxlength="80" data-enter="fd-up" placeholder="예: 개발 서버 견적서(대한유통)" value="${esc(title)}" ${busy ? 'disabled' : ''}>
      <button class="btn btn-p" data-act="fd-up" ${busy ? 'disabled aria-busy="true"' : ''}>${busy ? '<span class="spin sm btn-spin" aria-hidden="true"></span>업로드 중' + DOTS : '업로드'}</button></div>
    ${img ? `<div class="small doc-img-note mt">📷 ${esc(IMG_NOTE)}</div>`
      : `<label class="row small mt"><input type="checkbox" id="fd-ai" ${ai ? 'checked' : ''}> AI 처리 — 서버에서 만든 텍스트(md)를 300자 자동 요약</label>
    <div class="small doc-notice">${esc(o.notice)}</div>`}</div>`;
}

const dropHint = () => (dragging ? `<div class="doc-drop" aria-hidden="true"><div>여기에 놓으면 ${esc(o.label || '문서')}로 올립니다<br><span class="small">PDF · DOCX · PPTX · XLSX · TXT · MD · 이미지 (20MB 이하)</span></div></div>` : '');

function card(f, d, ctx) {
  if (!f) return '<div class="card muted small">삭제된 문서</div>';
  const img = IMG.includes(f.ext);
  const mine = f.by === S.user.id, canRe = !img && !d.readonly && !d.closing && (mine || d.my_role === 'PM') && f.fail !== 'locked' && ['실패', 'OCR 처리 안됨', '텍스트 없음', '저장됨'].includes(f.status);
  const doing = f.status === '대기' || f.status === '처리 중';
  const chipTxt = doing ? (f.tries > 1 ? `재시도 ${f.tries}/3` : '처리 중') : f.fail === 'locked' ? '실패 · 암호' : img && f.status === '텍스트 없음' ? '원본만' : f.status, chipTone = img && f.status === '텍스트 없음' ? '' : TONE[f.status] || '';
  return `<div class="card doc-card"><div class="card-k">${esc(o.label || '증빙 문서')} · ${esc(ctx.nm(f.by))}</div>
    <div class="row" style="flex-wrap:nowrap;align-items:flex-start"><span class="doc-ic" aria-hidden="true">${ICON[f.ext] || '📎'}</span>
      <div style="min-width:0"><div class="bold">${esc(f.title)}</div><div class="small muted trunc">${esc(f.name)} · ${size(f.size)}${f.md_chars ? ` · md ${f.md_chars.toLocaleString('ko-KR')}자` : ''}</div></div>
      <span class="grow"></span><span class="chip ${chipTone}">${esc(chipTxt)}${doing ? DOTS : ''}</span></div>
    ${f.summary ? `<div class="doc-sum"><div class="small bold muted">AI 요약(300자)</div><div class="small">${esc(f.summary)}</div></div>` : ''}
    ${doing ? `<div class="small muted mt doc-doing"><span class="spin sm" aria-hidden="true"></span>${img ? '사진을 저장하는 중' : '텍스트(md) 변환 → 300자 요약 중'}${DOTS} <span class="muted">끝나면 카드가 바뀝니다.</span></div>` : ''}
    ${img && !doing && f.status === '텍스트 없음' ? `<div class="small muted mt">📷 ${esc(IMG_NOTE)}</div>`
      : f.note ? `<div class="small mt" style="color:var(--${f.status === '실패' || f.status === 'OCR 처리 안됨' ? 'bad' : 'muted'})">${esc(f.note)}</div>` : ''}
    ${!f.ai && !f.note && !img ? '<div class="small muted mt">AI 처리 안 함 · 외부로 보내지 않았습니다.</div>' : ''}
    <div class="row mt"><button class="btn tiny" data-act="fd-md" data-id="${esc(f.id)}" data-ext="${esc(f.ext)}" data-name="${esc(f.name)}" data-title="${esc(f.title)}" data-md="${f.md_chars ? 1 : ''}" data-status="${esc(f.status)}">${img ? '원본 보기' : '원본·md 보기'}</button>
      <button class="btn tiny" data-act="fd-get" data-id="${esc(f.id)}" data-name="${esc(f.name)}">원본 받기</button>
      ${canRe ? `<button class="btn tiny" data-act="fd-re" data-id="${esc(f.id)}" title="AI 처리(외부 전송)로 다시 처리">${f.status === '실패' || f.status === 'OCR 처리 안됨' || f.status === '텍스트 없음' ? '다시 처리' : 'AI 처리'}</button>` : ''}</div></div>`;
}

/** 원본·md 보기(v4.49): 한 화면 모달에 왼쪽 업로드 원본 · 오른쪽 마크다운. 좁은 화면은 탭으로 하나씩. */

/* PDF: 모바일 브라우저(Android Chrome 등)는 iframe 안의 PDF 를 그리지 않고 "열기" 링크만 보여 준다.
   그래서 pdf.js(frontend/vendor/pdfjs, 로컬 파일)로 쪽마다 캔버스에 그린다. 다시 그릴 때는 그린 캔버스를 재사용한다. */
const PDFJS = new URL('../../vendor/pdfjs/', import.meta.url).href;
let pdfjsLib = null;
async function loadPdfJs() {
  if (!pdfjsLib) {
    pdfjsLib = import(PDFJS + 'pdf.min.mjs').then(m => { m.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs'; return m; });
    pdfjsLib.catch(() => { pdfjsLib = null; });
  }
  return pdfjsLib;
}
let viewSeq = 0;
const pdfBox = v => document.getElementById('doc-pdf-' + v.token);
function pdfPlace(v, c) {
  const box = pdfBox(v);
  if (box) { box.querySelector('.doc-pdf-msg')?.remove(); box.appendChild(c); }
}
async function mountPdf(v) {
  const box = pdfBox(v);
  if (!box || !v.alive) return;
  box.replaceChildren(...(v.pdfCanvases || []));          // 다시 그린 화면: 이미 그린 쪽은 그대로
  if (v.pdfState === 'done' || v.pdfState === 'loading' || !v.blob) return;
  v.pdfState = 'loading'; v.pdfCanvases = [];
  try {
    const lib = await loadPdfJs();
    const doc = await lib.getDocument({ data: await v.blob.arrayBuffer() }).promise;
    const width = Math.max(280, Math.min(900, (pdfBox(v)?.clientWidth || 360) - 16));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    for (let i = 1; i <= doc.numPages; i++) {
      if (!v.alive) { doc.destroy(); v.pdfState = null; return; }   // 창을 닫았으면 중단
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: (width / base.width) * dpr });
      const c = document.createElement('canvas');
      c.className = 'doc-pdf-page'; c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      c.style.width = width + 'px'; c.style.height = Math.floor(width * base.height / base.width) + 'px';
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      v.pdfCanvases.push(c); pdfPlace(v, c);
    }
    doc.destroy();
    v.pdfState = 'done';
    if (!v.pdfCanvases.length) throw new Error('쪽이 없는 PDF입니다.');
  } catch (e) {
    v.pdfState = null;
    if (!v.alive) return;
    const b = pdfBox(v);
    if (b) b.innerHTML = `<div class="doc-empty">PDF 를 화면에 그리지 못했습니다.<br><span class="small muted">${esc(e?.message || '')}</span><br><span class="small muted">위의 [원본 받기]로 내려받아 여세요.</span></div>`;
  }
}

function origPane(v) {
  if (v.origErr) return `<div class="doc-empty">${esc(v.origErr)}</div>`;
  if (v.ext === '.pdf') {
    setTimeout(() => mountPdf(v), 0);                       // 이 화면 조각이 DOM 에 들어간 뒤 그린다
    return `<div class="doc-pdf" id="doc-pdf-${v.token}"><div class="small muted doc-pdf-msg">PDF 불러오는 중…</div></div>`;
  }
  if (IMG.includes(v.ext)) return `<div class="doc-imgwrap"><img src="${v.url}" alt="${esc(v.title)}"></div>`;
  if (v.text != null) return `<pre class="doc-pre">${esc(v.text)}</pre>`;
  return `<div class="doc-empty">${ICON[v.ext] || '📎'} ${esc(v.ext.slice(1).toUpperCase())} 파일은 브라우저에서 바로 볼 수 없습니다.<br><span class="small muted">오른쪽 마크다운으로 내용을 확인하거나 원본을 내려받아 여세요.</span>
    <div class="mt"><button class="btn tiny" data-act="fd-get" data-id="${esc(v.id)}" data-name="${esc(v.name)}">원본 받기</button></div></div>`;
}
function mdPane(v) {
  if (v.mdErr) return `<div class="doc-empty">${esc(v.mdErr)}</div>`;
  return v.raw ? `<pre class="doc-pre">${esc(v.md)}</pre>` : `<div class="doc-mdv">${docMdHtml(v.md)}</div>`;
}
function mdSheet() {
  const v = md;
  if (!v) return '';
  return `<div class="sheet-back doc-back" data-act="fd-md-close" aria-hidden="true"></div>
  <div class="doc-view" role="dialog" aria-modal="true" aria-label="${esc(v.title)} 원본·마크다운 보기">
    <div class="sheet-head"><b class="grow trunc">${ICON[v.ext] || '📎'} ${esc(v.title)}</b>
      <div class="doc-tabs" role="tablist">${[['orig', '업로드 문서'], ['md', '마크다운']].map(([k, l]) => `<button class="btn tiny${v.tab === k ? ' on' : ''}" role="tab" aria-selected="${v.tab === k}" data-act="fd-tab" data-tab="${k}">${l}</button>`).join('')}</div>
      <button class="btn" data-act="fd-md-close" data-esc="1" aria-label="닫기">✕</button></div>
    <div class="doc-panes show-${v.tab}">
      <section class="doc-pane doc-p-orig" aria-label="업로드 문서"><div class="doc-pane-h"><b>📎 업로드 문서</b><span class="small muted trunc">${esc(v.name)}</span><span class="grow"></span>
        <button class="btn tiny" data-act="fd-get" data-id="${esc(v.id)}" data-name="${esc(v.name)}">원본 받기</button></div>
        <div class="doc-pane-b">${origPane(v)}</div></section>
      <section class="doc-pane doc-p-md" aria-label="마크다운"><div class="doc-pane-h"><b>📝 마크다운</b>${v.md ? `<span class="small muted">${v.md.length.toLocaleString('ko-KR')}자${v.truncated ? ' · 일부만 변환됨' : ''}</span>` : ''}<span class="grow"></span>
        ${v.md ? `<button class="btn tiny" data-act="fd-raw" aria-pressed="${!!v.raw}">${v.raw ? '보기 좋게' : '원문(md)'}</button>` : ''}</div>
        <div class="doc-pane-b">${mdPane(v)}</div></section>
    </div></div>`;
}

/** 동작. 처리했으면 'render' | 'reload' | null */
async function act(a, el, pid, th) {
  if (a === 'fd-pick') { document.getElementById('fd-file')?.click(); return 'keep'; }   // 'keep': 다시 그리지 않음(파일 입력칸이 바뀌면 선택 결과를 못 받는다)
  if (a === 'fd-cancel') { reset(); return 'render'; }
  if (a === 'fd-md-close') { closeView(); return 'render'; }
  if (a === 'fd-tab') { if (md) md.tab = el.dataset.tab; return 'render'; }
  if (a === 'fd-raw') { if (md) md.raw = !md.raw; return 'render'; }
  if (a === 'fd-md') {
    const d = el.dataset, id = d.id, ext = d.ext || '';
    const [blob, m] = await Promise.allSettled([fetchBlob(`${o.files}/${id}/file`), d.md ? get(`${o.files}/${id}/md`) : Promise.resolve(null)]);
    closeView();
    const v = { id, ext, name: d.name || '', title: d.title || d.name || '문서', tab: 'orig', raw: false, md: '', url: '', text: null, token: ++viewSeq, alive: true, blob: null, pdfState: null, pdfCanvases: [] };
    if (blob.status === 'fulfilled') {
      if (ext === '.pdf') v.blob = blob.value;
      else if (IMG.includes(ext)) v.url = URL.createObjectURL(blob.value);
      else if (ext === '.txt' || ext === '.md') v.text = await blob.value.text();
    } else v.origErr = blob.reason?.message || '원본을 불러오지 못했습니다.';
    if (m.status === 'fulfilled' && m.value) { v.md = m.value.md || ''; v.truncated = m.value.truncated; }
    else if (m.status === 'rejected') v.mdErr = m.reason?.message || '마크다운을 불러오지 못했습니다.';
    else if (IMG.includes(ext)) v.mdErr = IMG_NOTE;
    else v.mdErr = ['대기', '처리 중'].includes(d.status) ? '아직 텍스트(md)로 바꾸는 중입니다. 잠시 뒤 다시 여세요.' : '이 문서에서는 글자를 뽑지 못해 마크다운이 없습니다(스캔 PDF 등 · AI OCR 사용 안 함).';
    md = v;
    return 'render';
  }
  if (a === 'fd-get') {
    const name = el.dataset.name || el.closest('.doc-card')?.querySelector('.trunc')?.textContent.split(' · ')[0];
    await downloadFile(`${o.files}/${el.dataset.id}/file`, name);
    return null;
  }
  if (a === 'fd-re') { await post(`${o.files}/${el.dataset.id}/reprocess`); toast('AI 처리를 다시 시작했습니다.'); o.onReprocess?.(el.dataset.id); return 'reload'; }
  if (a === 'fd-up') {
    title = (document.getElementById('fd-title')?.value || title).trim();
    ai = document.getElementById('fd-ai')?.checked ?? ai;
    if (!title) { toast('문서 제목을 입력하세요.'); document.getElementById('fd-title')?.focus(); return null; }
    busy = true;
    globalThis.dispatchEvent(new Event('wh:render'));      // 누르자마자 [업로드 중…] 스피너를 보여 준다(v4.70)
    try {
      const f = await uploadFile(o.upload(pid), pending, { 'X-Title': encodeURIComponent(title), 'X-Thread': th, 'X-Ai': ai ? '1' : '0' });
      toast(IMG.includes(f.ext) ? '사진을 올렸습니다(원본만 저장 · md 변환·요약 안 함).' : f.status === '대기' ? '올렸습니다. AI가 텍스트 변환·요약을 이어서 처리합니다.' : '올렸습니다(저장만).');
      reset();
      o.onUploaded?.(f);
    } finally { busy = false; }
    return 'reload';
  }
  return null;
}

function input(el) {
  if (el.id === 'fd-title') { title = el.value; return true; }
  if (el.id === 'fd-ai') { ai = el.checked; return true; }
  return false;
}

/** 대화창 끌어다 놓기. 렌더마다 새 요소라 다시 단다. onPick(file) 이 업로드 창을 연다. */
function bindDrop(el, canUpload, onChange) {
  if (!el) return;
  const has = e => [...(e.dataTransfer?.types || [])].includes('Files');
  el.addEventListener('dragover', e => {
    if (!has(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = canUpload ? 'copy' : 'none';
    if (canUpload && !dragging) { dragging = true; onChange(); }
  });
  el.addEventListener('dragleave', e => { if (!el.contains(e.relatedTarget) && dragging) { dragging = false; onChange(); } });
  el.addEventListener('drop', e => {
    if (!has(e)) return;
    e.preventDefault();
    dragging = false;
    if (!canUpload) { toast('이 방에서는 문서를 올릴 수 없습니다(투입 인력만 · 완료/결재 중 제외).'); onChange(); return; }
    if ((e.dataTransfer.files || []).length > 1) toast('한 번에 한 파일씩 올립니다. 첫 번째 파일만 열었습니다.');
    pick(e.dataTransfer.files[0]);
    onChange(true);
  });
}

return { state, reset, pick, uploadPanel, dropHint, card, mdSheet, act, input, bindDrop, get pending() { return pending; } };
}
