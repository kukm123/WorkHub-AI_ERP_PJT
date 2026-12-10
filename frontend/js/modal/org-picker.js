/**
 * 조직도 선택 창(공용): 조직 트리(본부 › 팀 › 파트)별로 접고 펼치며 직원을 고른다. 검색하면 해당 직원이 있는 조직만 펼쳐 보인다.
 * 조직원이 수십 명이어도 페이지가 길어지지 않도록 선택 창은 높이가 고정(내부 스크롤)되고, 닫으면 선택한 사람만 남는다.
 * 쓰는 곳: PJT등록 투입 인력, 결재선(결재·통보), PJT완료 결재선.
 *   pickerHtml(key, { people, orgs, marks })  marks: Map(uid → 표시 글자, 예 '선택됨'·'결재 1'·'통보')
 *   pickerAct(a, el) → { key, uid }(사람을 눌렀을 때) | true(창 열기·접기 등 처리됨) | false
 *   pickerInput(el) → 'rerender'(검색어 입력)
 * 결재선 편집기: lineHtml(line, ctx) / lineAct(a, el, line, drafterId) — line = { approvers:[uid…](순서대로), notify:[uid…] }
 * 구현 시점: Phase 5
 */
import { esc } from '../core/util.js';
import { S } from '../core/state.js';

const ST = {};
export const st = k => (ST[k] ||= { open: false, q: '', unfold: new Set() });
export function closeAll() { Object.values(ST).forEach(s => { s.open = false; s.q = ''; }); }

export const toggleBtn = (key, label, dis = '') => `<button class="btn" data-act="op-toggle" data-key="${key}" aria-expanded="${st(key).open}" ${dis}>${st(key).open ? '선택 창 닫기' : esc(label)}</button>`;

export function pickerHtml(key, { people, orgs, marks = new Map(), exclude = new Set() }) {
  const s = st(key);
  if (!s.open) return '';
  const q = s.q.trim();
  const hit = p => !q || p.name.includes(q) || (p.rank || '').includes(q) || (p.org || '').includes(q);
  const list = people.filter(p => !exclude.has(p.id));
  const byOrg = new Map();
  list.forEach(p => { const k = orgs.some(o => o.id === p.org_id) ? p.org_id : '_none'; if (!byOrg.has(k)) byOrg.set(k, []); byOrg.get(k).push(p); });
  // 하위 조직 인원 포함 수(접힌 상위 조직에도 인원이 보이도록)
  const kids = id => orgs.filter(o => o.parent === id).map(o => o.id);
  const total = id => (byOrg.get(id) || []).length + kids(id).reduce((a, k) => a + total(k), 0);
  const hits = id => (byOrg.get(id) || []).filter(hit).length + kids(id).reduce((a, k) => a + hits(k), 0);
  const picked = id => (byOrg.get(id) || []).some(p => marks.has(p.id)) || kids(id).some(picked);
  const shown = id => { const o = orgs.find(x => x.id === id); return !o?.parent || shownOpen(o.parent); };
  const shownOpen = id => isOpen(id) && shown(id);
  const isOpen = id => (q ? hits(id) > 0 : s.unfold.has(id) || picked(id));
  const row = p => `<button class="op-person ${marks.has(p.id) ? 'on' : ''}" data-act="op-pick" data-key="${key}" data-id="${esc(p.id)}" aria-pressed="${marks.has(p.id)}">
      <span><b>${esc(p.name)}</b> <span class="muted">${esc(p.rank || '')}</span></span>${marks.has(p.id) ? `<span class="chip ok">${esc(marks.get(p.id))}</span>` : ''}</button>`;
  let h = '';
  for (const o of orgs) {
    if (!shown(o.id) || (q && !hits(o.id)) || !total(o.id)) continue;
    const open = isOpen(o.id), mem = (byOrg.get(o.id) || []).filter(hit);
    h += `<div class="op-org" style="padding-left:${o.depth * 0.9}rem"><button class="op-head" data-act="op-fold" data-key="${key}" data-id="${esc(o.id)}" aria-expanded="${open}">
      <span aria-hidden="true">${open ? '▾' : '▸'}</span> ${esc(o.name)} <span class="small muted">${esc(o.kind || '')} · ${q ? hits(o.id) : total(o.id)}명</span></button>
      ${open ? `<div class="op-members">${mem.map(row).join('')}</div>` : ''}</div>`;
  }
  const none = (byOrg.get('_none') || []).filter(hit);
  if (none.length) h += `<div class="op-org"><div class="op-head small muted">조직 미지정</div><div class="op-members">${none.map(row).join('')}</div></div>`;
  return `<div class="op-box" role="group" aria-label="조직도에서 선택">
    <input class="fld" id="op-q-${key}" data-opq="${key}" placeholder="이름·직급·조직 검색" aria-label="조직도 검색" value="${esc(s.q)}">
    <div class="op-tree">${h || '<div class="small muted" style="padding:.5rem">검색 결과가 없습니다.</div>'}</div>
    <div class="small muted">조직을 눌러 펼치고, 사람을 누르면 선택/해제됩니다.</div></div>`;
}

export function pickerAct(a, el) {
  const key = el.dataset.key;
  if (a === 'op-toggle') { const s = st(key); s.open = !s.open; if (!s.open) s.q = ''; return true; }
  if (a === 'op-fold') { const s = st(key), id = el.dataset.id; if (s.unfold.has(id)) s.unfold.delete(id); else s.unfold.add(id); return true; }
  if (a === 'op-pick') return { key, uid: el.dataset.id };
  return false;
}

export function pickerInput(el) {
  if (el.dataset.opq) { st(el.dataset.opq).q = el.value; return 'rerender'; }
  return null;
}

// ---------- 결재선 편집기(결재·통보) ----------
const nameOf = (people, uid) => people.find(p => p.id === uid) || { name: uid, rank: '' };

export function lineHtml(line, { people, orgs, drafterId, dis = '', prefix = 'ln' }) {
  const ap = line.approvers.map((u, i) => { const p = nameOf(people, u); return `<div class="ln-item"><span class="chip warn">결재 ${i + 1}</span><b>${esc(p.name)}</b> <span class="small muted">${esc(p.rank || '')} · ${esc(p.org || '')}</span>
      <span class="grow"></span><button class="btn tiny" data-act="ln-up" data-key="${prefix}" data-i="${i}" ${i === 0 || dis ? 'disabled' : ''} aria-label="${esc(p.name)} 앞으로">↑</button><button class="btn tiny" data-act="ln-down" data-key="${prefix}" data-i="${i}" ${i === line.approvers.length - 1 || dis ? 'disabled' : ''} aria-label="${esc(p.name)} 뒤로">↓</button>
      <button class="btn tiny btn-d" data-act="ln-del" data-key="${prefix}" data-kind="approvers" data-i="${i}" ${dis} aria-label="${esc(p.name)} 빼기">✕</button></div>`; }).join('');
  const nt = line.notify.map((u, i) => { const p = nameOf(people, u); return `<div class="ln-item"><span class="chip">통보</span><b>${esc(p.name)}</b> <span class="small muted">${esc(p.rank || '')} · ${esc(p.org || '')}</span><span class="grow"></span>
      <button class="btn tiny btn-d" data-act="ln-del" data-key="${prefix}" data-kind="notify" data-i="${i}" ${dis} aria-label="${esc(p.name)} 빼기">✕</button></div>`; }).join('');
  const marksA = new Map(line.approvers.map((u, i) => [u, `결재 ${i + 1}`])), marksN = new Map(line.notify.map(u => [u, '통보']));
  const ex = new Set([drafterId]);
  return `<div class="small muted mb">결재는 순서대로 진행되고(지금 차례인 사람만 승인·반려), 참조(통보) 대상은 결재 없이 문서를 열람합니다(예: 재무).</div>
    <div class="ln-list">${ap || (S.user?.role === 'owner' ? '<div class="small" style="color:var(--accent)">결재자 없음 → 수퍼관리자 단독 결재로 상신 즉시 확정됩니다.</div>' : '<div class="small" style="color:var(--bad)">결재자를 한 명 이상 지정하세요.</div>')}${nt}</div>
    <div class="row mt">${toggleBtn(prefix + '-appr', '+ 결재자 추가(조직도)', dis)}${toggleBtn(prefix + '-noti', '+ 참조(통보) 추가(조직도)', dis)}</div>
    ${dis ? '' : pickerHtml(prefix + '-appr', { people, orgs, marks: marksA, exclude: ex })}${dis ? '' : pickerHtml(prefix + '-noti', { people, orgs, marks: marksN, exclude: ex })}`;
}

/** 결재선 편집 동작. 처리했으면 true */
export function lineAct(a, el, line, prefix = 'ln') {
  if (a === 'ln-up' || a === 'ln-down' || a === 'ln-del') {
    if (el.dataset.key !== prefix) return false;
    const i = +el.dataset.i;
    if (a === 'ln-del') line[el.dataset.kind].splice(i, 1);
    else { const j = a === 'ln-up' ? i - 1 : i + 1; [line.approvers[i], line.approvers[j]] = [line.approvers[j], line.approvers[i]]; }
    return true;
  }
  const r = pickerAct(a, el);
  if (!r) return false;
  if (r === true) return true;
  if (r.key === prefix + '-appr') {
    const k = line.approvers.indexOf(r.uid);
    if (k >= 0) line.approvers.splice(k, 1);
    else { if (line.approvers.length >= 5) return true; line.approvers.push(r.uid); line.notify = line.notify.filter(u => u !== r.uid); }
    return true;
  }
  if (r.key === prefix + '-noti') {
    const k = line.notify.indexOf(r.uid);
    if (k >= 0) line.notify.splice(k, 1);
    else { if (line.notify.length >= 10) return true; line.notify.push(r.uid); line.approvers = line.approvers.filter(u => u !== r.uid); }
    return true;
  }
  return false;
}

/** 미리보기 문서용 결재선(기안 + 결재 대기) */
export const previewLine = (line, people, drafterId, drafterName) => [
  { uid: drafterId, name: drafterName, role: '기안', status: '작성' },
  ...line.approvers.map((u, i) => ({ uid: u, name: nameOf(people, u).name, role: line.approvers.length > 1 ? `결재 ${i + 1}` : '결재', status: '대기' })),
];
export const previewNotify = (line, people) => line.notify.map(u => ({ uid: u, name: nameOf(people, u).name }));
