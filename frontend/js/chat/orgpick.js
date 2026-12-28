/**
 * v5.5b 채팅 카드(일정 등록 양식 · 일정 수정 카드)의 '함께할 사람'을 조직도에서 고른다.
 * 공용 조직도 선택 창(modal/org-picker.js)을 쓰고, 자료는 /calendar/directory(이름·직급·조직만, 인건비 정보 없음).
 * 고른 사람은 이름으로 '함께할 사람' 글자에 더하거나 뺀다(직접 입력도 그대로 쓸 수 있다). 참석자에게 알림·초대는 보내지 않는다.
 */
import { get } from '../core/api.js';
import { pickerAct, pickerHtml, pickerInput, st, toggleBtn } from '../modal/org-picker.js';
import * as M from './messages.js';

let dir = null, loading = null;
const keyOf = mid => `cp-${mid}`;
const load = () => (loading ||= get('/calendar/directory').then(d => { dir = d; }).catch(() => { dir = { orgs: [], people: [] }; })
  .finally(() => globalThis.dispatchEvent(new Event('wh:render'))));

/** '김서연, 박지훈 과장' → ['김서연', '박지훈 과장'] */
export const split = s => String(s || '').split(/\s*[,·]\s*/).map(x => x.trim()).filter(Boolean);

/** 버튼 + (열려 있으면) 선택 창. people = 지금 '함께할 사람' 글자 */
export function html(mid, people, dis = false) {
  const key = keyOf(mid);
  const btn = toggleBtn(key, '조직도에서 선택', dis ? 'disabled' : '');
  if (!st(key).open || dis) return `<div class="row mt" style="gap:.4rem">${btn}</div>`;
  if (!dir) { load(); return `<div class="row mt">${btn}</div><div class="small muted">조직도를 불러오는 중…</div>`; }
  const names = split(people);
  const marks = new Map(dir.people.filter(p => names.some(n => n === p.name || n.startsWith(p.name + ' '))).map(p => [p.id, '선택됨']));
  return `<div class="row mt">${btn}</div>${pickerHtml(key, { people: dir.people, orgs: dir.orgs, marks })}
    <div class="small muted">고른 사람은 일정의 '함께할 사람'에 이름으로 적힙니다(알림은 보내지 않습니다).</div>`;
}

/** 카드의 '함께할 사람' 값 읽기·쓰기(등록 양식은 draft, 수정 카드는 vals) */
function slot(m) {
  const c = m?.card;
  if (c?.type === 'entry' && c.state === 'edit') { c.draft ||= { ...c.entry }; return c.draft; }
  if (c?.type === 'action' && !c.state && c.vals) return c.vals;
  return null;
}

/** 조직도 버튼·접기·사람 누름. 처리했으면 true */
export function act(a, el) {
  if (!a.startsWith('op-') || !String(el.dataset.key || '').startsWith('cp-')) return false;
  const r = pickerAct(a, el);
  if (r === true) { if (a === 'op-toggle' && !dir) load(); return true; }
  if (!r) return false;
  const m = M.find(r.key.slice(3)), box = slot(m), p = dir?.people.find(x => x.id === r.uid);
  if (!box || !p) return true;
  const names = split(box.people);
  const i = names.findIndex(n => n === p.name || n.startsWith(p.name + ' '));
  if (i >= 0) names.splice(i, 1); else names.push(p.name);
  const next = names.join(', ');
  if (next.length > 80) { m.card.err = '함께할 사람은 80자까지 적을 수 있습니다.'; return true; }
  box.people = next; m.card.err = '';
  M.save();
  return true;
}

/** 조직도 검색어 */
export function input(el) {
  if (!String(el.dataset.opq || '').startsWith('cp-')) return false;
  pickerInput(el);
  return true;
}
