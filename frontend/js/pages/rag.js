/**
 * RAG 자료 업로드(설정 > MCP 연결 아래). 자료 1개 = 제목 + 요약 + 같은 주제의 파일 최대 10개(txt·md·pdf·doc·docx, 파일당 10MB).
 * 새 자료는 제목·요약을 쓰고 파일을 끌어다 놓거나 선택해 등록하고, 등록된 자료에는 파일을 추가·삭제할 수 있다. 본인 자료만 보인다.
 * 지금은 저장·관리만 한다(본문 추출·색인은 RAG 연동 단계).
 * 구현 시점: Phase 6(RAG)
 */
import { ApiError, del, get, patch, post, uploadFile } from '../core/api.js';
import { toast } from '../core/toast.js';
import { chip, esc, skel } from '../core/util.js';

const EXTS = ['.txt', '.md', '.pdf', '.doc', '.docx'], MAX_FILES = 10, MAX_BYTES = 10 * 1024 * 1024;
let sets = [], loaded = false;
let form = { title: '', summary: '', files: [] };            // 새 자료(아직 올리기 전 파일은 브라우저에만 있다)
let ed = null;                                                // 수정 중인 자료 { id, title, summary }

export async function load() { sets = (await get('/rag')).sets; loaded = true; }
export function reset() { sets = []; loaded = false; form = { title: '', summary: '', files: [] }; ed = null; }

const size = n => (n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB');
const extOf = name => (name.lastIndexOf('.') >= 0 ? name.slice(name.lastIndexOf('.')).toLowerCase() : '');

/** 올리기 전 확인(형식·크기·개수). 통과한 파일과 거절 사유를 돌려준다. */
export function vet(files, already = 0, names = []) {
  const ok = [], bad = [];
  for (const f of files) {
    if (!EXTS.includes(extOf(f.name))) bad.push(`${f.name}: txt, md, pdf, doc, docx 만 올릴 수 있습니다.`);
    else if (f.size === 0) bad.push(`${f.name}: 빈 파일입니다.`);
    else if (f.size > MAX_BYTES) bad.push(`${f.name}: 10MB 를 넘습니다(${size(f.size)}).`);
    else if (names.includes(f.name) || ok.some(x => x.name === f.name)) bad.push(`${f.name}: 이미 같은 이름이 있습니다.`);
    else if (already + ok.length >= MAX_FILES) bad.push(`${f.name}: 한 자료에는 파일을 최대 ${MAX_FILES}개까지 올릴 수 있습니다.`);
    else ok.push(f);
  }
  return { ok, bad };
}
const report = bad => bad.length && toast(bad.slice(0, 3).join(' · ') + (bad.length > 3 ? ` 외 ${bad.length - 3}건` : ''));

/** 선택·드롭된 파일 처리: target = 'new' | 자료 id */
async function take(target, list) {
  const files = [...list];
  if (target === 'new') {
    const { ok, bad } = vet(files, form.files.length, form.files.map(f => f.name));
    form.files.push(...ok); report(bad);
  } else {
    const s = sets.find(x => x.id === target);
    if (!s) return;
    const { ok, bad } = vet(files, s.files.length, s.files.map(f => f.name));
    const fail = [...bad];
    for (const f of ok) {
      try { await uploadFile(`/rag/${target}/files`, f); } catch (e) { if (e.status === 401) throw e; fail.push(`${f.name}: ${e.message}`); }
    }
    await load();
    if (ok.length - (fail.length - bad.length)) toast(`${ok.length - (fail.length - bad.length)}개 파일을 올렸습니다.`);
    if (fail.length) setTimeout(() => report(fail), 50);
  }
  globalThis.dispatchEvent(new Event('wh:render'));
}

// 끌어다 놓기: 업로드 영역(data-drop) 위에서만 동작
if (typeof document !== 'undefined') {
  document.addEventListener('dragover', e => { if (e.target.closest?.('[data-drop]')) { e.preventDefault(); e.target.closest('[data-drop]').classList.add('over'); } });
  document.addEventListener('dragleave', e => e.target.closest?.('[data-drop]')?.classList.remove('over'));
  document.addEventListener('drop', e => {
    const z = e.target.closest?.('[data-drop]');
    if (!z) return;
    e.preventDefault(); z.classList.remove('over');
    take(z.dataset.drop, e.dataTransfer.files).catch(err => toast(err.message));
  });
}

const zone = (target, full, label) => `<label class="rag-drop" data-drop="${target}" ${full ? 'aria-disabled="true"' : ''}>
  <input type="file" multiple accept=".txt,.md,.pdf,.doc,.docx" data-rag-files="${target}" ${full ? 'disabled' : ''} class="sr-only" aria-label="${label}">
  <span><b>${full ? '파일 10개를 모두 올렸습니다' : '파일을 끌어다 놓거나 눌러서 선택'}</b><br><span class="small muted">txt · md · pdf · doc · docx / 파일당 10MB</span></span></label>`;

function setCard(s) {
  if (ed && ed.id === s.id) {
    return `<div class="rag-set"><div class="grid2 mb"><div><label class="lbl" for="rag-et">제목</label><input id="rag-et" class="fld" style="width:100%" maxlength="80" data-rag="ed.title" value="${esc(ed.title)}"></div>
      <div><label class="lbl" for="rag-es">요약</label><textarea id="rag-es" class="fld" style="width:100%;min-height:4rem" maxlength="500" data-rag="ed.summary">${esc(ed.summary)}</textarea></div></div>
      <div class="row"><button class="btn btn-p" data-act="rag-save">저장</button><button class="btn" data-act="rag-cancel">취소</button></div></div>`;
  }
  const files = s.files.map(f => `<div class="row small rag-file" style="justify-content:space-between;flex-wrap:nowrap"><span class="row" style="gap:.4rem;flex-wrap:nowrap;min-width:0">${chip(f.ext.slice(1).toUpperCase())}<span class="rag-fn">${esc(f.name)}</span><span class="muted tabular">${size(f.size)}</span></span>
    <button class="btn" data-act="rag-del-file" data-set="${s.id}" data-id="${f.id}" data-confirm="'${esc(f.name)}' 파일을 삭제할까요?" aria-label="${esc(f.name)} 삭제">삭제</button></div>`).join('');
  return `<div class="rag-set" data-set="${s.id}"><div class="row" style="align-items:flex-start"><div class="grow" style="min-width:0"><div class="bold">${esc(s.title)}</div><div class="small" style="white-space:pre-wrap">${esc(s.summary)}</div></div>
      ${chip(`파일 ${s.files.length}/${MAX_FILES}`, s.files.length >= MAX_FILES ? 'warn' : '')}<button class="btn" data-act="rag-edit" data-id="${s.id}">수정</button>
      <button class="btn btn-d" data-act="rag-del-set" data-id="${s.id}" data-confirm="'${esc(s.title)}' 자료와 올린 파일 ${s.files.length}개를 모두 삭제할까요?">자료 삭제</button></div>
    <div class="col mt">${files || '<div class="small muted">올린 파일이 없습니다.</div>'}</div>
    <div class="mt">${zone(s.id, s.files.length >= MAX_FILES, esc(s.title) + ' 파일 추가')}</div></div>`;
}

export function html() {
  if (!loaded) return `<section class="pane">${skel(5, 'list')}</section>`;
  const chips = form.files.map((f, i) => `<span class="chip">${esc(f.name)} <span class="muted">${size(f.size)}</span> <button class="rag-x" data-act="rag-rm-new" data-i="${i}" aria-label="${esc(f.name)} 빼기">✕</button></span>`).join(' ');
  return `<section class="pane mt2" id="rag"><div class="row mb"><div class="bold grow">RAG 자료 업로드</div>${chip(`자료 ${sets.length}개`)}</div>
    <p class="muted small mb">자료 1개는 <b>제목과 요약</b>을 쓰고, 같은 주제의 파일(txt · md · pdf · doc · docx)을 <b>최대 10개</b>까지 묶어 올립니다. 내가 올린 자료는 나만 볼 수 있고, 지금은 저장·관리만 되며 질의응답(RAG)에 쓰는 기능은 연동 단계에서 켜집니다.</p>
    <div class="rag-set"><div class="bold small mb">새 자료</div>
     <div class="grid2 mb"><div><label class="lbl" for="rag-t">제목</label><input id="rag-t" class="fld" style="width:100%" maxlength="80" placeholder="예: 근태·휴가 규정" data-rag="new.title" value="${esc(form.title)}"></div>
      <div><label class="lbl" for="rag-s">요약</label><textarea id="rag-s" class="fld" style="width:100%;min-height:3.2rem" maxlength="500" placeholder="이 자료가 어떤 내용인지 한두 문장으로" data-rag="new.summary">${esc(form.summary)}</textarea></div></div>
     ${zone('new', form.files.length >= MAX_FILES, '새 자료 파일 선택')}
     <div class="row mt">${chips || '<span class="small muted">선택한 파일이 없습니다.</span>'}<span class="grow"></span><span class="small muted">${form.files.length}/${MAX_FILES}</span>
      <button class="btn btn-p" data-act="rag-create">자료 등록</button></div></div>
    <div class="col mt">${sets.map(setCard).join('') || '<div class="small muted">등록된 자료가 없습니다.</div>'}</div></section>`;
}

export async function act(a, el) {
  if (a === 'rag-rm-new') { form.files.splice(+el.dataset.i, 1); return false; }
  if (a === 'rag-create') {
    const { title, summary, files } = form;
    const s = await post('/rag', { title, summary });
    const fail = [];
    for (const f of files) {
      try { await uploadFile(`/rag/${s.id}/files`, f); } catch (e) { if (e.status === 401) throw e; fail.push(`${f.name}: ${e.message}`); }
    }
    form = { title: '', summary: '', files: [] };
    toast(`'${s.title}' 자료를 등록했습니다(파일 ${files.length - fail.length}개).`);
    if (fail.length) setTimeout(() => report(fail), 50);
    return;
  }
  if (a === 'rag-edit') { const s = sets.find(x => x.id === el.dataset.id); ed = { id: s.id, title: s.title, summary: s.summary }; return false; }
  if (a === 'rag-cancel') { ed = null; return false; }
  if (a === 'rag-save') { await patch('/rag/' + ed.id, { title: ed.title, summary: ed.summary }); ed = null; toast('저장했습니다.'); return; }
  if (a === 'rag-del-file') { await del(`/rag/${el.dataset.set}/files/${el.dataset.id}`); toast('파일을 삭제했습니다.'); return; }
  if (a === 'rag-del-set') { await del('/rag/' + el.dataset.id); toast('자료를 삭제했습니다.'); return; }
  return false;
}

export function input(el) {
  const k = el.dataset.rag;
  if (!k) return;
  const [obj, f] = k.split('.');
  (obj === 'new' ? form : ed)[f] = el.value;
}

/** 파일 선택(input[type=file]) */
export function change(el) {
  if (el.dataset.ragFiles === undefined) return;
  const target = el.dataset.ragFiles, files = [...el.files];
  el.value = '';
  take(target, files).catch(err => toast(err.message));
}
export { ApiError };
