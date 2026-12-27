/**
 * my AI 근태 기록(출근·퇴근·직출근·직퇴근·외근) 대화 흐름.
 * GPS 기록은 휴대폰에 설치한 앱(PWA, 또는 개발 모드의 시연 위치)에서만 한다. PC·iPad·태블릿·휴대폰 브라우저는 출근·퇴근·직출근·직퇴근을 시간만 기록한다.
 * 운영에서는 첫 GPS 기록 전에 위치정보 수집·이용 동의 카드를 띄운다(동의하지 않으면 시간만 기록).
 *  1) "위치 확인 중"을 바로 띄우고, 위치를 3회 측정해 서버에 묻는다(/attendance/locate).
 *  2) "○○○ 차장님은 일반직입니다. [현재위치(본사) · GPS 기반 확인] 출근하시겠습니까?" → (예)/(아니오)
 *  3) 예 → 20초 안의 측정이면 다시 재지 않고 바로 기록. "기록 중"이 "09:00 ○○○ 차장님 [본사]로 출근하셨습니다."로 바뀐다.
 *     외근직은 확인 없이 그 측정으로 기록만 남긴다. 퇴근 요약은 시각을 먼저 그리고 주간 숫자는 이어서 채운다.
 * 개발 중에는 주소에 ?sim=1 을 붙이면 시연 위치를 고를 수 있다(core/positions.js).
 * 구현 시점: Phase 2
 */
import { get, post } from '../core/api.js';
import { dayOf, hm, md, mondayOf } from '../core/dates.js';
import { ATTR, OSM, loadLeaflet } from '../core/mapPicker.js';
import { COARSE_M, canPunch, getSamples, sel, simMode, timeOnlyNote } from '../core/positions.js';
import { S } from '../core/state.js';
import { state as panelState } from './panel.js';
import * as M from './messages.js';


const TYPE_NAME = { fixed: '일반직', flex: '시차직', field: '외근직', free: '자율직' };
const VERB = { in: '출근하셨습니다', out: '퇴근하셨습니다', dirIn: '직출근하셨습니다', dirOut: '직퇴근하셨습니다' };
const ASKV = { in: '출근', out: '퇴근', dirIn: '직출근', dirOut: '직퇴근' };
export const who = r => `${r.name}${r.rank ? ' ' + r.rank : ''}님`;
const meters = n => (n >= 1000 ? (n / 1000).toFixed(1) + 'km' : n + 'm');

/** 위치 확인 결과 r 와 요청 종류(in|out|dirIn|dirOut|field)로 → { kind(실제 기록 종류), text, direct, place } */
export function plan(cmd, r) {
  const place = r.place ? r.place.name : '등록되지 않은 위치', t = TYPE_NAME[r.regime_type] || '직원';
  const loc = `[현재위치(${place}) · GPS 기반 확인]`;
  if (r.regime_type === 'field') {
    return { kind: 'field', direct: true, place, text: `${who(r)}은 외근직이십니다. 출근·퇴근은 없고 외근으로 기록만 남기겠습니다. ${loc}` };
  }
  if (cmd === 'field') return { kind: 'field', place, text: `${who(r)}은 ${t}입니다. ${loc} 외근으로 기록하시겠습니까?` };
  if (cmd === 'dirIn' || cmd === 'dirOut') {
    return { kind: cmd, place, text: `${who(r)}은 ${t}입니다. ${loc} ${ASKV[cmd]}으로 기록하시겠습니까? 관리자 확인 대기가 되며, 확인이 없으면 자동 승인됩니다.` };
  }
  const gated = r.regime_type === 'fixed' || r.regime_type === 'flex';
  if (gated && !r.own_site.inside) {
    if (r.place?.type === 'client') return { kind: 'field', place, text: `${who(r)}은 ${t}입니다. ${loc} 사업장(${r.own_site.name}) 반경 밖이지만 등록된 외근지입니다. 외근으로 기록하시겠습니까?` };
    const dir = cmd === 'in' ? 'dirIn' : 'dirOut';
    return { kind: dir, place, text: `${who(r)}은 ${t}입니다. ${loc} 사업장(${r.own_site.name}) 반경 ${r.own_site.r}m 밖입니다(${meters(r.own_site.dist)}). ${ASKV[dir]}으로 기록하시겠습니까? 관리자 확인 대기가 되며, 확인이 없으면 자동 승인됩니다.` };
  }
  return { kind: cmd, place, text: `${who(r)}은 ${t}입니다. ${loc} ${ASKV[cmd]}하시겠습니까?` };
}

const redraw = () => globalThis.dispatchEvent(new Event('wh:render'));
const FRESH_MS = 20000;
let fresh = null;          // { samples, at, pos } — 질문 카드에 쓴 측정. 20초 안에 [예]면 다시 재지 않는다

const remember = samples => { fresh = samples ? { samples, at: Date.now(), pos: sel.pos } : null; };
const reuseSamples = () => (fresh && fresh.pos === sel.pos && Date.now() - fresh.at < FRESH_MS ? fresh.samples : null);
const locateSamples = samples => post('/attendance/locate', { samples });

/** 저장되지 않는 진행 말풍선. 끝나면 같은 줄을 결과 문장으로 바꾼다. */
function progress(text) {
  const m = M.push({ who: 'bot', kind: 'typing', text });
  redraw();
  return m;
}
const progressText = (m, text) => { if (m) { m.text = text; M.refresh(m); } };
/** GPS 를 기다리는 동안 진행 말풍선에 지금 오차를 보여 준다(v4.90) */
const tick = wait => acc => progressText(wait, acc > COARSE_M ? `정확한 위치를 잡는 중… (오차 약 ${acc}m)` : `위치 확인 중… (오차 약 ${acc}m)`);
function finishLine(m, text, spot = null) {
  if (!m) { m = M.bot(text); if (spot && m) { m.spot = spot; M.save(); redraw(); } return m; }
  m.kind = 'text';
  m.who = 'bot';
  m.text = text;
  if (spot) m.spot = spot;                 // v4.77: 같은 말풍선 안에 찍힌 위치 지도
  M.save();
  redraw();
  return m;
}

const profile = () => ({ name: S.user?.name || '', rank: S.user?.hr?.rank || '' });

const openWhen = day => (day.open.t.slice(0, 10) === day.date ? hm(day.open.t) : `${md(day.open.t.slice(0, 10))} ${hm(day.open.t)}`);

/** 데스크톱: GPS 없이 시간만 기록할지 묻는다. day 는 이미 조회한 오늘 근태. */
async function startTime(cmd, day) {
  if (day.regime?.type === 'field') return M.bot('외근직은 출근·퇴근이 없습니다. 외근 기록은 모바일에서 GPS로 남겨 주세요.');
  const r = profile(), t = TYPE_NAME[day.regime?.type] || '직원';
  const note = timeOnlyNote();
  M.sys(note);
  M.card({ type: 'ask', cmd, kind: cmd, text: `${who(r)}은 ${t}입니다. ${note} ${ASKV[cmd]} 시간을 기록하시겠습니까?`, place: day.site?.name || '', timeOnly: true, state: '' });
}

/** /출근 등: 이미 출근 중이면 시각을 안내하고, 모바일이면 위치 확인, 아니면 시간만 기록한다. */
export async function start(cmd) {
  if (!canPunch() && cmd === 'field') return M.bot('외근 기록은 GPS가 필요해서 휴대폰에 설치한 워크 허브 앱에서만 가능합니다. ' + timeOnlyNote());
  const wait = progress('확인 중…');
  const drop = () => M.remove(wait.id);
  try {
    let day = null;
    if (cmd !== 'field' || !canPunch()) {
      day = await get('/attendance/day');
      // 외근직은 출근·퇴근이 없어 모든 기록이 외근이 된다: 열린 출근을 물으면 닫을 수 없어 같은 질문이 되풀이되므로 묻지 않는다.
      // 지난 열린 출근은 관리자가 정정한다.
      if ((cmd === 'in' || cmd === 'dirIn') && day.open && day.regime?.type !== 'field') {
        drop();
        if (day.fix && day.open.id === day.fix.in.id) {           // 지난 날 출근이 열린 채: 철야인지 퇴근 누락인지 묻는다(v4.51)
          return M.card({ type: 'missout', cmd, in: day.fix.in, end: day.fix.end, state: '' });
        }
        return M.bot(`${openWhen(day)}에 ${day.open.kind_name}한 상태입니다. 먼저 퇴근해 주세요.`);
      }
    }
    // 닫을 출근이 없으면 [예]를 누르기 전에 알려 준다(외근직은 출근·퇴근이 없어 제외)
    if ((cmd === 'out' || cmd === 'dirOut') && !day.open && day.regime?.type !== 'field') {
      drop();
      const last = (day.punches || []).filter(p => (p.kind === 'out' || p.kind === 'dirOut') && p.status !== '취소' && p.status !== '반려').pop();
      return M.bot(last ? `오늘 ${hm(last.t)}에 이미 ${last.kind_name}했습니다. 다시 기록하지 않았습니다.`
        : '출근 기록이 없어 퇴근을 기록할 수 없습니다. 먼저 출근해 주세요. 지난 퇴근을 못 찍었으면 /퇴근정정 을 입력하세요.');
    }
    if (!canPunch()) { drop(); return startTime(cmd, day); }
    if (S.cfg?.geo_consent && !S.user?.geo_consent?.at) {          // 운영: 첫 GPS 기록 전 위치정보 수집·이용 동의
      drop();
      let text = '위치정보 수집·이용에 동의해야 GPS 기록을 할 수 있습니다.';
      try { text = (await get('/attendance/geo-consent')).text; } catch { /* 기본 문구 */ }
      return M.card({ type: 'consent', cmd, text, state: '' });
    }
    progressText(wait, '위치 확인 중…');
    const samples = await getSamples(sel.pos, tick(wait));
    remember(samples);
    const r = await locateSamples(samples);
    const p = plan(cmd, r);
    drop();
    if (p.direct) { M.bot(p.text); return record(p.kind, r, p.place, null, false, samples); }
    M.card({ type: 'ask', cmd, kind: p.kind, text: p.text, place: p.place, sim: simMode() ? sel.pos : null, state: '' });
    redraw();
  } catch (e) {
    drop();
    if (e.status === 401) throw e;
    return M.bot('⚠ ' + e.message);
  }
}

/** 시연 위치 선택을 바꿨을 때 질문 카드를 다시 만든다(개발용). */
export async function relocate(mid, pos) {
  const m = M.find(mid);
  if (!m || m.demo || m.card.state) return;
  sel.pos = pos;
  try {
    const samples = await getSamples(sel.pos);
    remember(samples);
    const r = await locateSamples(samples), p = plan(m.card.cmd, r);
    Object.assign(m.card, { kind: p.kind, text: p.text, place: p.place, sim: pos }); M.save();
  } catch (e) { if (e.status === 401) throw e; M.bot('⚠ ' + e.message); }
}

/** (예)/(아니오) */
export async function answer(mid, yes) {
  const m = M.find(mid);
  if (!m || m.demo || m.card.state) return;
  if (!yes) { remember(null); m.card.state = 'no'; M.save(); return M.bot('취소했습니다. 기록하지 않았습니다.'); }
  m.card.state = 'yes'; M.save();
  if (m.card.timeOnly) return record(m.card.kind, profile(), m.card.place, m, true, null, progress('기록 중…'));
  const wait = progress(reuseSamples() ? '기록 중…' : '위치 확인 중…');
  try {
    let samples = reuseSamples();
    if (!samples) {
      samples = await getSamples(sel.pos, tick(wait));
      remember(samples);
      progressText(wait, '기록 중…');
    }
    await record(m.card.kind, profile(), m.card.place, m, false, samples, wait);
  } catch (e) {
    if (wait?.kind === 'typing') M.remove(wait.id);   // 성공 문장으로 바뀐 뒤에는 지우지 않는다
    if (e.status === 401) throw e;
    m.card.state = 'fail'; M.save();
    return M.bot('⚠ ' + e.message);
  }
}

async function record(kind, r, place, m, timeOnly = false, samples = null, wait = null) {
  if (!wait) wait = progress('기록 중…');
  else progressText(wait, '기록 중…');
  try {
    const p = await post('/attendance/punch', { kind, samples: timeOnly ? [] : samples });
    remember(null);
    const where = p.client || place || p.site;
    const pend = p.status === '확인대기' ? ' 관리자 확인 대기입니다(확인이 없으면 자동 승인).' : '';
    const done = timeOnly ? `${hm(p.t)} ${who(r)} 시간만 ${VERB[kind]}.${pend}`
      : kind === 'field' ? `${hm(p.t)} ${who(r)} [${where}]에서 외근 기록을 남겼습니다.`
      : `${hm(p.t)} ${who(r)} [${where}]로 ${VERB[kind]}.${pend}`;
    if (m?.card) {                        // 질문 카드 말풍선 안에서 결과 문장·지도로 바꾼다(한 말풍선)
      m.card.done = done;
      m.card.spot = timeOnly ? null : spotOf(p);
      M.remove(wait.id);
      M.save();
      redraw();
    } else finishLine(wait, done, timeOnly ? null : spotOf(p));
    if (kind === 'out' || kind === 'dirOut') {
      const follow = afterOut;
      afterOut = null;
      const shown = showSummary(p);
      if (follow) await start(follow);      // 철야 퇴근 뒤 이어서 오늘 출근
      await shown;
    }
  } catch (e) {
    if (wait?.kind === 'typing') M.remove(wait.id);
    if (e.status === 401) throw e;
    if (m) { m.card.state = 'fail'; M.save(); }
    afterOut = null;
    M.bot('⚠ ' + e.message);
  }
}

const spotOf = p => (p && p.lat != null && p.lng != null ? { lat: p.lat, lng: p.lng, place: p.client || p.site || '' } : null);

function summaryFields(d, w, just) {
  const punches = [...(d?.punches || [])];
  if (just && !punches.some(p => p.id === just.id)) punches.push(just);
  const live = punches.filter(p => p.status !== '취소' && p.status !== '반려');
  const ins = live.filter(p => p.kind === 'in' || p.kind === 'dirIn'), outs = live.filter(p => p.kind === 'out' || p.kind === 'dirOut');
  const row = w?.rows?.find(x => x.day === d?.date);
  const pairs = [];
  let cur = null;
  for (const p of live) {
    if (p.kind === 'field') continue;
    if (p.kind === 'in' || p.kind === 'dirIn') cur = p.t;
    else if (cur) { pairs.push([cur, p.t]); cur = null; }
  }
  if (cur) pairs.push([cur, null]);
  const first = live.find(p => p.kind !== 'field');
  const carry = (d?.fix?.next && first && (first.kind === 'out' || first.kind === 'dirOut') && d.fix.next.id === first.id)
    ? { in: d.fix.in.t, out: first.t, net: null } : null;
  return { in: ins[0]?.t, out: outs.at(-1)?.t, pairs, carry, worked: row ? row.net : (w ? 0 : null),
    week_worked: w ? w.worked : null, week_sched: w ? w.sched : null, week_ot: w ? w.ot_min : 0,
    gps: { in: ins[0] ? spotOf(ins[0]) : undefined, out: outs.length ? spotOf(outs.at(-1)) : undefined }, map: '' };
}

/** 퇴근 직후: 이미 아는 시각으로 카드를 먼저 그리고, 이번 주 숫자는 조회가 끝나면 채운다. */
async function showSummary(just) {
  const msg = M.card({ type: 'summary', ...summaryFields(panelState.day, null, just) });
  redraw();
  try {
    const [d, w] = await Promise.all([get('/attendance/day'), get('/attendance/week')]);
    const next = summaryFields(d, w, null);
    if (next.carry) {
      const day0 = dayOf(next.carry.in);
      let r0 = w.rows.find(x => x.day === day0);
      if (!r0) { try { r0 = (await get('/attendance/week?mon=' + mondayOf(day0))).rows.find(x => x.day === day0); } catch { /* 표시만 생략 */ } }
      next.carry.net = r0 ? r0.net : null;
    }
    Object.assign(msg.card, next);
    M.save();
    redraw();
  } catch (e) {
    if (e.status === 401) throw e;
  }
}

const maps = new Map();

/** 요약 카드의 [지도]. 같은 버튼을 다시 누르면 닫고, 다른 쪽을 누르면 그 위치로 바꾼다. */
export async function toggleMap(mid, which) {
  const m = M.find(mid);
  if (!m || m.demo || m.card?.type !== 'summary' || (which !== 'in' && which !== 'out')) return;
  if (m.card.map === which) { m.card.map = ''; m.card.mapErr = ''; M.save(); return; }
  m.card.map = which;
  m.card.mapErr = '';
  if (!m.card.gps) m.card.gps = {};
  if (m.card.gps[which] === undefined) {
    const t = which === 'in' ? m.card.in : m.card.out;
    try {
      const d = await get('/attendance/day' + (t ? '?date=' + t.slice(0, 10) : ''));
      const live = (d.punches || []).filter(p => p.status !== '취소' && p.status !== '반려');
      const list = live.filter(p => which === 'in' ? (p.kind === 'in' || p.kind === 'dirIn') : (p.kind === 'out' || p.kind === 'dirOut'));
      const hit = which === 'in' ? list[0] : list.at(-1);
      m.card.gps[which] = hit && hit.lat != null && hit.lng != null ? { lat: hit.lat, lng: hit.lng, place: hit.client || hit.site || '' } : null;
    } catch (e) {
      if (e.status === 401) throw e;
      m.card.mapErr = '위치를 불러오지 못했습니다.';
    }
  }
  M.save();
}

/** 열린 요약 지도만 Leaflet 로 그린다. 화면을 다시 그리면 이전 지도는 떼고 새로 붙인다. */
export async function mountMaps() {
  for (const [id, map] of maps) {
    const live = document.getElementById(id);
    if (!live || map.getContainer() !== live) { try { map.remove(); } catch { /* 이미 제거됨 */ } maps.delete(id); }
  }
  const els = [...document.querySelectorAll('.sum-map[data-lat]')];
  if (!els.length) return;
  const L = await loadLeaflet().catch(() => null);
  for (const el of els) {
    if (!document.body.contains(el) || maps.has(el.id)) continue;
    if (!L) { el.textContent = '지도를 불러오지 못했습니다.'; continue; }
    const lat = +el.dataset.lat, lng = +el.dataset.lng;
    const map = L.map(el, { zoomControl: true, attributionControl: true, scrollWheelZoom: false }).setView([lat, lng], 16);
    L.tileLayer(OSM, { maxZoom: 19, attribution: ATTR }).addTo(map);
    L.circleMarker([lat, lng], { radius: 8, color: '#fff', weight: 2, fillColor: '#1f6f5c', fillOpacity: 0.95 }).addTo(map);
    maps.set(el.id, map);
    setTimeout(() => { if (maps.get(el.id) === map) map.invalidateSize(); }, 60);
  }
}

// ---------- 퇴근 정정(지난 날 퇴근 누락 · v4.51) ----------
let afterOut = null;          // 철야로 퇴근한 뒤 이어서 할 기록(출근)

/** 철야/퇴근 누락 질문의 답. night → 지금 퇴근(철야로 계산) 후 이어서 출근, miss → 퇴근 시각 입력 카드 */
export async function missAnswer(mid, what) {
  const m = M.find(mid);
  if (!m || m.card.state) return;
  m.card.state = what; M.save();
  if (what === 'night') { afterOut = m.card.cmd; return start('out'); }
  return fixCard(m.card.in, null, m.card.cmd, m.card.end);
}

function fixCard(pin, next, then, end = '18:00') {
  const d0 = dayOf(pin.t);
  M.card({ type: 'fixout', in: pin, next, then, date: d0, time: end > hm(pin.t) ? end : '', state: '' });
}

/** /퇴근정정 또는 요약 카드의 [퇴근 정정]: 정정할 지난 출근을 서버에 묻는다. */
export async function fixStart(then = null, fromMid = null) {
  let tg;
  try { tg = (await get('/attendance/fix-out')).target; } catch (e) { if (e.status === 401) throw e; return M.bot('⚠ ' + e.message); }
  if (fromMid) { const m = M.find(fromMid); if (m) { m.card.fixAsked = true; M.save(); } }
  if (!tg) return M.bot('정정할 지난 퇴근이 없습니다. (오늘 이전 출근 중 퇴근이 없거나 다음 날로 넘어간 기록만 정정할 수 있고, 이미 정정 요청한 건은 관리자 확인을 기다립니다.)');
  return fixCard(tg.in, tg.next, then, tg.end);
}

export function fixInput(mid, field, value) {
  const m = M.find(mid);
  if (!m || m.card.state) return;
  m.card[field === 'date' ? 'date' : 'time'] = value; M.save();
}

/** 퇴근 시각 입력 카드의 [정정 요청]/[취소] */
export async function fixAnswer(mid, what) {
  const m = M.find(mid);
  if (!m || m.card.state === 'sent') return;
  if (what !== 'send') { m.card.state = 'cancel'; M.save(); return M.bot('퇴근 정정을 취소했습니다.'); }
  const c = m.card;
  if (!/^\d{2}:\d{2}$/.test(c.time || '')) return M.bot('퇴근 시각을 입력해 주세요. 예: 17:00');
  try {
    const r = await post('/attendance/fix-out', { in_id: c.in.id, date: c.date, time: c.time });
    c.state = 'sent'; c.r = r; M.save();
    M.bot(`${md(dayOf(c.in.t))} ${hm(c.in.t)} 출근의 퇴근을 ${md(c.date)} ${c.time} 으로 정정 요청했습니다. 관리자가 확인하면 근무시간에 반영됩니다(확인 전에는 그날 근무시간을 계산하지 않습니다).`);
  } catch (e) {
    if (e.status === 401) throw e;
    return M.bot('⚠ ' + e.message);
  }
  if (c.then) await start(c.then);
}

/** 위치정보 동의 카드의 (동의)/(동의 안 함). 동의하면 이어서 GPS 기록, 안 하면 시간만 기록으로. */
/** v5.4b 채팅 '취소': 위치 동의·퇴근 누락 카드를 닫는다(아무것도 기록하지 않는다). */
export function closeAsk(mid) {
  const m = M.find(mid);
  if (!m || m.card.state) return;
  m.card.state = 'cancel'; M.save();
  return M.bot(m.card.type === 'missout' ? '취소했습니다. 출근을 기록하지 않았습니다.' : '취소했습니다. 출퇴근을 기록하지 않았습니다.');
}

export async function consent(mid, yes) {
  const m = M.find(mid);
  if (!m || m.card.state) return;
  m.card.state = yes ? 'yes' : 'no'; M.save();
  if (!yes) {
    M.bot('동의하지 않아 위치는 기록하지 않습니다. 시간만 기록할 수 있고, 동의는 다음 출퇴근 때 다시 할 수 있습니다.');
    let day = null;
    try { day = await get('/attendance/day'); } catch (e) { if (e.status === 401) throw e; return M.bot('⚠ ' + e.message); }
    return startTimeOnly(m.card.cmd, day);
  }
  try {
    const r = await post('/attendance/geo-consent', { agree: true });
    S.user = { ...S.user, geo_consent: r.consent };
  } catch (e) { if (e.status === 401) throw e; return M.bot('⚠ ' + e.message); }
  M.bot('위치정보 수집·이용에 동의하셨습니다. 이어서 위치를 확인합니다.');
  return start(m.card.cmd);
}
function startTimeOnly(cmd, day) {
  const r = profile(), t = TYPE_NAME[day.regime?.type] || '직원';
  if (cmd === 'field') return M.bot('외근은 위치가 필요해서 동의 없이 기록할 수 없습니다.');
  M.card({ type: 'ask', cmd, kind: cmd, text: `${who(r)}은 ${t}입니다. 위치 없이 ${ASKV[cmd]} 시간만 기록하시겠습니까?`, place: day.site?.name || '', timeOnly: true, state: '' });
}
