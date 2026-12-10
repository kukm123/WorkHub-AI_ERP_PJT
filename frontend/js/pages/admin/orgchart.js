/**
 * 조직도: 경영진(소유자) → 본부 카드(가로) → 팀·파트 카드(세로로 쌓임, 팀 안에 하위 파트).
 * 카드마다 조직장(본부장·팀장·파트장)과 "N명 · 출근 · 기록 없음"(오늘, 하위 조직 포함)을 보여 준다.
 * 카드를 누르면 오른쪽 슬라이드 모달에서 수정(이름·조직장, 상위 조직·근로제도·초과 처리는 탭 버튼으로 선택), [조직 추가]도 같은 모달. 변경은 소유자만.
 * 구현 시점: Phase 2
 */
import { del, patch, post } from '../../core/api.js';
import { toast } from '../../core/toast.js';
import { chip, esc } from '../../core/util.js';
import { PARENT_KINDS, SET } from './common.js';

const HEAD_TITLE = { 본부: '본부장', 팀: '팀장', 파트: '파트장' };
let sheet = null;                  // { mode: 'edit'|'new', id?, f: { kind, name, parent, regime, pay, head } }
const open = new Set();            // 직원 명단을 펼친 카드
const fold = new Set();            // 접은 조직: 팀을 접으면 하위 파트·직원이, 본부를 접으면 예하 조직 전체가 숨는다

export const reset = () => { sheet = null; open.clear(); fold.clear(); };

const who = p => `${esc(p.name)}${p.rank ? ' <span class="muted">' + esc(p.rank) + '</span>' : ''}`;
const pct = st => (st.total ? Math.round(st.present / st.total * 100) : 0);
const HUES = [158, 205, 262, 28, 330, 190, 95, 12];
const hue = n => HUES[[...String(n)].reduce((a, c) => a + c.charCodeAt(0), 0) % HUES.length];
/** 이름 첫 글자 아바타(이름별 고정 색). 오늘 출근 기록이 있으면 초록 테두리. */
const av = (p, size = '') => `<span class="oc-av ${size} ${p.present ? 'on' : ''}" style="--h:${hue(p.name)}" title="${esc(p.name)}${p.rank ? ' ' + esc(p.rank) : ''} · ${p.present ? '오늘 출근' : '오늘 기록 없음'}">${esc([...p.name][0] || '?')}</span>`;
const bar = st => `<div class="oc-barw"><div class="oc-bar" role="img" aria-label="출근 ${st.present} / ${st.total}"><i style="width:${pct(st)}%"></i></div><span class="oc-pct">${pct(st)}%</span></div>`;
const headLine = o => (o.head_info
  ? `<div class="oc-head">${av(o.head_info, 'sm')}<b>${who(o.head_info)}</b><span class="oc-badge">${HEAD_TITLE[o.kind]}</span></div>`
  : `<div class="oc-head muted"><span class="oc-av sm empty">?</span>${HEAD_TITLE[o.kind]} 미지정</div>`);
const faces = (list, max = 6) => (list.length ? `<div class="oc-faces">${list.slice(0, max).map(m => av(m, 'xs')).join('')}${list.length > max ? `<span class="oc-more">+${list.length - max}</span>` : ''}</div>` : '');

/** 근무제도·초과 처리 뱃지: 이 조직에 직접 지정했으면 진하게, 상위 조직에서 물려받으면 연하게(상위 따름). */
function inherit(o, key, nameOf, title) {
  const orgs = SET.data.orgs;
  if (o[key] && nameOf(o[key])) return `<span class="oc-rg own ${key}" title="이 조직에 설정된 ${title}">${esc(nameOf(o[key]))}</span>`;
  for (let p = orgs.find(x => x.id === o.parent), g = 0; p && g < 5; p = orgs.find(x => x.id === p.parent), g++) {
    if (p[key] && nameOf(p[key])) return `<span class="oc-rg inh ${key}" title="상위 조직(${esc(p.name)})의 ${title}을(를) 따름">${esc(nameOf(p[key]))} · 상위</span>`;
  }
  return '';
}
const PAY = { comp: '보상휴가 적립', pay: '연장수당 지급' };
const badges = o => [inherit(o, 'regime', id => SET.data.regimes.find(r => r.id === id)?.name, '근무제도'), inherit(o, 'pay', id => PAY[id], '초과 처리')].filter(Boolean).join('');

function card(o, kids, orgs, canEdit, sub = false) {
  o.stat ||= { total: (o.members || []).length, present: 0, none: (o.members || []).length };       // 서버가 예전 버전이어도 깨지지 않게
  o.members_info ||= (o.members || []).map(name => ({ name, rank: '', present: false }));
  const root = o.kind === '본부', isOpen = open.has(o.id);
  const members = isOpen ? `<div class="oc-mem">${o.members_info.map(m => `<div class="small row" style="gap:.35rem;flex-wrap:nowrap">${av(m, 'xs')}${who(m)}${m.present ? '<span class="oc-on">출근</span>' : ''}</div>`).join('') || '<div class="small muted">직접 소속 직원이 없습니다.</div>'}</div>` : '';
  const own = canEdit ? `data-act="oc-open" data-id="${o.id}"` : '';
  const folded = fold.has(o.id), hasKids = kids.length > 0 || (root && orgs.some(x => x.parent === o.id));
  // 접기/펼치기(조직 구조) — 펼친 상태가 기본
  const tog = `<button class="oc-fold" data-act="oc-fold" data-id="${o.id}" aria-expanded="${!folded}" title="${folded ? '펼치기' : '접기'}" aria-label="${esc(o.name)} ${folded ? '펼치기' : '접기'}">${folded ? '▶' : '▼'}</button>`;
  // 직원 명단 보기(이름 목록)
  const exp = `<button class="oc-exp ${root ? 'inline' : ''}" data-act="oc-exp" data-id="${o.id}" aria-expanded="${isOpen}" aria-label="${esc(o.name)} 직원 명단 ${isOpen ? '닫기' : '보기'}">${root ? `직속 ${o.members_info.length}명` : `${o.stat.total}명`} 명단 ${isOpen ? '▴' : '▾'}</button>`;
  if (root) {
    return `<div class="oc-card root ${canEdit ? 'edit' : ''} ${folded ? 'folded' : ''}" ${own}>
      <div class="oc-band"><span class="row" style="gap:.35rem;flex-wrap:nowrap">${hasKids ? tog : ''}<b class="oc-name">${esc(o.name)}</b></span><span class="oc-kind">본부${folded ? ` · 예하 ${orgs.filter(x => x.parent === o.id).length}개 접힘` : ''}</span></div>
      <div class="oc-body"><div class="oc-head-row">${headLine(o)}</div>
       <div class="oc-kpi"><div><b>${o.stat.total}</b><span>인원</span></div><div class="ok"><b>${o.stat.present}</b><span>출근</span></div><div class="no"><b>${o.stat.none}</b><span>기록 없음</span></div></div>
       ${bar(o.stat)}${badges(o) ? `<div class="oc-rgrow">${badges(o)}</div>` : ''}
       ${folded ? '' : `<div class="oc-foot">${faces(o.members_info)}${exp}</div>${members}`}</div></div>`;
  }
  if (sub) return partRow(o, canEdit, isOpen, members);
  // 팀(또는 본부 직속 파트) 카드: 이름·인원 / 조직장·뱃지 / 막대·직원 을 3줄 안에 압축
  return `<div class="oc-card k-${o.kind === '팀' ? 'team' : 'part'} ${canEdit ? 'edit' : ''} ${folded ? 'folded' : ''}" ${own}>
    <div class="oc-top">${kids.length ? tog : '<span class="oc-fold-sp"></span>'}<b class="oc-name">${esc(o.name)}</b><span class="oc-kind">${o.kind}</span><span class="grow"></span>${folded ? `<span class="small muted nw">${o.stat.total}명${kids.length ? ` · 파트 ${kids.length}개 접힘` : ''}</span>` : exp}</div>
    <div class="oc-line">${headLine(o)}${badges(o) ? `<span class="oc-rgrow">${badges(o)}</span>` : ''}</div>
    <div class="oc-line">${bar(o.stat)}${folded ? '' : faces(o.members_info, 6)}</div>${folded ? '' : `${members}
    ${kids.length ? `<div class="oc-sub">${kids.map(k => card(k, [], orgs, canEdit, true)).join('')}</div>` : ''}`}</div>`;
}

/** 팀 안의 파트: 한 줄짜리 행(이름·파트장·직접 설정 뱃지·인원·출근 %). 명단은 눌러서 펼침. */
function partRow(o, canEdit, isOpen, members) {
  const own = canEdit ? `data-act="oc-open" data-id="${o.id}"` : '';
  const head = o.head_info ? `${av(o.head_info, 'xs')}<span class="nw">${esc(o.head_info.name)}</span>` : '<span class="muted nw">파트장 미지정</span>';
  const ownRg = o.regime && SET.data.regimes.find(r => r.id === o.regime);
  return `<div class="oc-card oc-part ${canEdit ? 'edit' : ''}" ${own}>
    <div class="oc-prow"><b class="oc-name">${esc(o.name)}</b>${ownRg ? `<span class="oc-rg own" title="이 조직에 설정된 근무제도">${esc(ownRg.name)}</span>` : ''}<span class="grow"></span>
     <button class="oc-exp" data-act="oc-exp" data-id="${o.id}" aria-expanded="${isOpen}" aria-label="${esc(o.name)} 직원 명단 ${isOpen ? '닫기' : '보기'}">${o.stat.total}명 ${isOpen ? '▴' : '▾'}</button></div>
    <div class="oc-prow small">${head}<span class="grow"></span><span class="oc-pct">${pct(o.stat)}%</span></div>${members}</div>`;
}

export function html(canEdit) {
  const s = SET.data, orgs = s.orgs, kidsOf = id => orgs.filter(o => o.parent === id);
  const roots = orgs.filter(o => !o.parent);
  const tot = roots.reduce((a, r) => ({ total: a.total + (r.stat?.total || 0), present: a.present + (r.stat?.present || 0) }), { total: 0, present: 0 });
  const n = k => orgs.filter(o => o.kind === k).length, noHead = orgs.filter(o => !o.head).length;
  const kpis = `<div class="oc-kpis">
    <div><span>전체 인원</span><b>${tot.total}명</b></div>
    <div class="ok"><span>오늘 출근</span><b>${tot.present}명 <small>${tot.total ? Math.round(tot.present / tot.total * 100) : 0}%</small></b></div>
    <div><span>조직</span><b>본부 ${n('본부')} · 팀 ${n('팀')} · 파트 ${n('파트')}</b></div>
    <div class="${noHead ? 'warn' : ''}"><span>조직장 미지정</span><b>${noHead}곳</b></div></div>`;
  const execs = (s.execs || []).map(e => `<div class="oc-exec">${av(e, 'lg')}<div><b>${esc(e.name)}</b><span>${esc(e.rank || '소유자')}</span></div></div>`).join('');
  const cols = roots.map(r => `<div class="oc-col">${card(r, [], orgs, canEdit)}${fold.has(r.id) ? '' : `<div class="oc-kids">${kidsOf(r.id).map(k => card(k, kidsOf(k.id), orgs, canEdit)).join('')}</div>`}</div>`).join('')
    || '<div class="muted">등록된 조직이 없습니다.</div>';
  return `<section class="pane scroll"><div class="row mb"><div class="bold grow">조직도 <span class="muted small">본부 · 팀 · 파트</span></div>
     ${canEdit ? '<button class="btn btn-p" data-act="oc-new">조직 추가</button>' : ''}</div>
    ${kpis}
    <div class="row mb"><button class="btn" data-act="oc-fold-all" data-v="1">모두 접기</button><button class="btn" data-act="oc-fold-all" data-v="0">모두 펼치기</button><span class="small muted">▼ 접기 · ▶ 펼치기 — 팀을 접으면 하위 파트와 직원이, 본부를 접으면 예하 조직 전체가 숨겨집니다.</span></div>
    <div class="oc-scroll"><div class="oc">
      ${execs ? `<div class="oc-execs">${execs}</div><div class="oc-stem"></div>` : ''}
      <div class="oc-cols">${cols}</div></div></div>
    <div class="oc-legend small muted"><span><span class="oc-av xs on" style="--h:158">가</span> 오늘 출근</span><span><span class="oc-av xs" style="--h:205">나</span> 기록 없음</span>
      <span><span class="oc-rg own">진한 뱃지</span> 이 조직에 직접 설정</span><span><span class="oc-rg inh">연한 뱃지 · 상위</span> 상위 조직 설정을 따름</span>
      <span><i class="oc-sw team"></i>팀</span><span><i class="oc-sw part"></i>파트</span></div>
    <div class="small muted mt">가능한 형태: <b>본부 › 팀 › 파트</b>, <b>본부 › 팀</b>, <b>본부 › 파트</b>(팀 없이), <b>본부</b> 단독. 하위에서 근로제도를 지정하면 그 조직이 우선하고, 직원 개별 지정이 가장 우선합니다. 인원은 하위 조직을 합친 수, 막대는 오늘 출근 기록이 있는 비율입니다. ${canEdit ? '카드를 누르면 수정합니다.' : '(조회 전용)'}</div></section>${sheetHtml()}`;
}

// ---------- 슬라이드 모달 ----------
const opts = (list, cur, blank) => `<option value="">${blank}</option>` + list.map(([a, b]) => `<option value="${esc(a)}" ${cur === a ? 'selected' : ''}>${esc(b)}</option>`).join('');

/** 탭 버튼형 선택: 누르면 바로 선택되고 선택된 것이 강조된다(상위 조직·근로제도·초과 처리). */
const seg = (f, list, cur, label) => `<div class="seg-w" role="radiogroup" aria-label="${label}">${list.map(([v, t]) => `<button type="button" class="btn ${cur === v ? 'btn-p' : ''}" role="radio" aria-checked="${cur === v}" data-act="oc-pick" data-f="${f}" data-v="${esc(v)}">${esc(t)}</button>`).join('')}</div>`;

function sheetHtml() {
  if (!sheet) return '';
  const s = SET.data, f = sheet.f, isNew = sheet.mode === 'new', o = isNew ? null : s.orgs.find(x => x.id === sheet.id);
  if (!isNew && !o) { sheet = null; return ''; }
  const parents = s.orgs.filter(p => PARENT_KINDS[f.kind].includes(p.kind) && p.id !== sheet.id).map(p => [p.id, p.path + ' (' + p.kind + ')']);
  const title = isNew ? '조직 추가' : `${esc(o.name)} 수정`;
  const field = (lb, id, inner) => `<div><label class="lbl" for="${id}">${lb}</label>${inner}</div>`;
  return `<div class="sheet-back" data-act="oc-close" aria-hidden="true"></div>
   <aside class="sheet" role="dialog" aria-modal="true" aria-label="${title}">
    <div class="sheet-head"><b class="grow">${title}</b><button class="btn" data-act="oc-close" data-esc="1" aria-label="닫기">✕</button></div>
    <div class="sheet-body"><div class="col" style="gap:.8rem">
     ${field('구분', 'oc-kind', isNew ? `<select id="oc-kind" class="sel" style="width:100%" data-oc="kind">${['본부', '팀', '파트'].map(k => `<option ${f.kind === k ? 'selected' : ''}>${k}</option>`).join('')}</select>` : `<div>${chip(f.kind, f.kind === '본부' ? 'ok' : f.kind === '파트' ? 'warn' : '')}</div>`)}
     ${field('이름', 'oc-name', `<input id="oc-name" class="fld" style="width:100%" data-oc="name" maxlength="40" value="${esc(f.name)}">`)}
     ${f.kind === '본부' ? field('상위 조직', 'oc-parent', '<div class="muted small">최상위</div>')
       : field('상위 조직', 'oc-parent', seg('parent', parents, f.parent, '상위 조직') + (parents.length ? '' : '<div class="small muted">선택할 수 있는 상위 조직이 없습니다.</div>'))}
     ${field(HEAD_TITLE[f.kind], 'oc-head', `<select id="oc-head" class="sel" style="width:100%" data-oc="head">${opts((s.people || []).map(p => [p.id, p.name + (p.rank ? ' ' + p.rank : '')]), f.head, '미지정')}</select>`)}
     ${field('근로제도', 'oc-regime', seg('regime', [['', '상위 설정 따름'], ...s.regimes.map(r => [r.id, r.name])], f.regime, '근로제도'))}
     ${field('초과 처리', 'oc-pay', seg('pay', [['', '상위 설정 따름'], ['comp', '보상휴가 적립'], ['pay', '연장수당 지급']], f.pay, '초과 처리'))}
     ${isNew ? '' : `<div><div class="lbl">소속 직원 (직접)</div><div class="small">${o.members_info.map(m => `${av(m, 'xs')} ${who(m)}`).join(' · ') || '<span class="muted">없음</span>'}</div></div>`}
    </div></div>
    <div class="sheet-foot"><button class="btn btn-p" data-act="oc-save">${isNew ? '추가' : '저장'}</button><button class="btn" data-act="oc-close">취소</button><span class="grow"></span>
     ${isNew ? '' : `<button class="btn btn-d" data-act="oc-del" ${o.children || o.members.length ? 'disabled title="하위 조직이나 소속 직원이 있으면 삭제할 수 없습니다."' : ''} data-confirm="조직 '${esc(o.path)}'을(를) 삭제할까요?">삭제</button>`}</div></aside>`;
}

export async function act(a, el) {
  if (a === 'oc-exp') { const id = el.dataset.id; open.has(id) ? open.delete(id) : open.add(id); return false; }
  if (a === 'oc-fold') { const id = el.dataset.id; fold.has(id) ? fold.delete(id) : fold.add(id); return false; }
  if (a === 'oc-fold-all') { fold.clear(); if (el.dataset.v === '1') SET.data.orgs.filter(o => SET.data.orgs.some(x => x.parent === o.id)).forEach(o => fold.add(o.id)); return false; }
  if (a === 'oc-open') {
    const o = SET.data.orgs.find(x => x.id === el.dataset.id);
    sheet = { mode: 'edit', id: o.id, f: { kind: o.kind, name: o.name, parent: o.parent || '', regime: o.regime || '', pay: o.pay || '', head: o.head || '' } };
    return false;
  }
  if (a === 'oc-new') { sheet = { mode: 'new', f: { kind: '파트', name: '', parent: '', regime: '', pay: '', head: '' } }; return false; }
  if (a === 'oc-close') { sheet = null; return false; }
  if (a === 'oc-pick') { sheet.f[el.dataset.f] = el.dataset.v; return false; }
  if (a === 'oc-save') {
    const { f } = sheet, body = { name: f.name, regime: f.regime || null, pay: f.pay || null, head: f.head || null };
    if (sheet.mode === 'new') {
      const o = await post('/admin/orgs', { kind: f.kind, name: f.name, parent: f.parent || null, head: f.head || null });
      if (f.regime || f.pay) await patch('/admin/orgs/' + o.id, { regime: f.regime || null, pay: f.pay || null });
      toast(`${f.kind} '${f.name}'을(를) 추가했습니다.`);
    } else {
      if (f.kind !== '본부') body.parent = f.parent || null;
      await patch('/admin/orgs/' + sheet.id, body);
      toast('저장했습니다.');
    }
    sheet = null; return;
  }
  if (a === 'oc-del') { await del('/admin/orgs/' + sheet.id); toast('삭제했습니다.'); sheet = null; return; }
  return false;
}

/** 모달 입력 반영(true 면 처리함). 구분이 바뀌면 상위 조직을 비우고 다시 그린다. */
export function input(el) {
  if (!el.dataset.oc || !sheet) return false;
  sheet.f[el.dataset.oc] = el.value;
  return true;
}
export function change(el) {
  if (!el.dataset.oc || !sheet) return null;
  sheet.f[el.dataset.oc] = el.value;
  if (el.dataset.oc === 'kind') { sheet.f.parent = ''; sheet.f.head = sheet.f.head; }
  return el.dataset.oc === 'kind' ? 'rerender' : 'handled';
}
