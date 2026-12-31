/**
 * 대화 기록과 말풍선 렌더.
 * - 대화는 하루(날짜) 단위로 이어진다. 날짜가 바뀌면 화면에는 오늘 대화만 보이고, 최근 10일치 과거 대화는 [과거 대화] 버튼으로 불러온다.
 * - 서버 동기화(v4.37): 날짜별로 서버(/me/chat, 본인만)에 저장해 웹·휴대폰·설치 앱이 같은 대화를 본다.
 *   이 브라우저(localStorage)는 빠르게 띄우기 위한 사본이다. 바뀐 날짜만 1초 뒤 올리고(rev 로 충돌 감지 → 서버가 id 로 병합),
 *   화면을 열 때·앱으로 돌아올 때·30초마다 서버 것을 받아 온다. 10일이 지난 대화는 서버·브라우저 모두에서 지운다.
 * - 스트리밍 중인 답변은 refresh(m)로 해당 말풍선만 갱신한다(전체 화면 다시 그리기 없음).
 * 구현 시점: Phase 2
 */
import { del, get, put } from '../core/api.js';
import { nowIso } from '../core/clock.js';
import { addDays, dayOf, hm } from '../core/dates.js';
import { mdHtml } from '../core/md.js';
import { chip, esc } from '../core/util.js';
import * as cards from './cards.js';
import * as records from './records.js';

const KEY = u => 'wh_chat_' + u;
export const KEEP_DAYS = 10;
const ls = typeof localStorage !== 'undefined' ? localStorage : null;
let uid = null, list = [], today = '';
let revs = {}, pushed = {};          // 날짜 → 서버 rev / 마지막으로 서버와 맞춘 내용의 지문

export function open(u, todayStr) {
  today = todayStr;
  if (uid !== u) {
    uid = u;
    try { list = JSON.parse(ls?.getItem(KEY(u)) || '[]'); } catch { list = []; }
    try { ({ revs = {}, pushed = {} } = JSON.parse(ls?.getItem(SYNC(u)) || '{}')); } catch { revs = {}; pushed = {}; }
    list.forEach(m => { if (m.streaming) m.streaming = false; });      // 스트리밍 도중 새로고침된 답변은 끊긴 채로 확정
  }
  const cutoff = addDays(today, -KEEP_DAYS), n = list.length;
  list = list.filter(m => dayOf(m.t || today) >= cutoff);              // 오늘 포함 최근 10일 전까지만 보관
  if (list.length !== n) save();
}
const msgDay = m => dayOf(m.t || today);
export const todayList = () => list.filter(m => msgDay(m) >= today);
export function pastDays() {
  const g = new Map();
  for (const m of list) { const d = msgDay(m); if (d < today) { if (!g.has(d)) g.set(d, []); g.get(d).push(m); } }
  return [...g.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([day, msgs]) => ({ day, msgs }));
}
export const save = () => { try { ls?.setItem(KEY(uid), JSON.stringify(list.filter(m => m.kind !== 'typing'))); } catch { /* 용량 초과 등은 무시 */ } schedulePush(); };

// ---------- 서버 동기화 ----------
const SYNC = u => 'wh_chat_sync_' + u;
const saveSync = () => { try { ls?.setItem(SYNC(uid), JSON.stringify({ revs, pushed })); } catch { /* 무시 */ } };
const dayMsgs = d => list.filter(m => m.kind !== 'typing' && msgDay(m) === d);
const payload = d => dayMsgs(d).filter(m => !m.streaming);
const finger = msgs => { const t = JSON.stringify(msgs); let h = 0; for (let i = 0; i < t.length; i++) h = (Math.imul(h, 31) + t.charCodeAt(i)) | 0; return t.length + ':' + h; };
const days = () => [...new Set(list.filter(m => m.kind !== 'typing').map(msgDay))];
let timer = null, busy = false, again = false;
function schedulePush() {
  if (!uid || typeof setTimeout === 'undefined') return;
  clearTimeout(timer);
  timer = setTimeout(() => { pushDirty().catch(() => { /* 오프라인 등: 다음 저장·받기 때 다시 */ }); }, 1000);
}
/** 서버 것으로 그날 목록을 바꾼다. 보내는 사이 이 기기에서 더 바뀌었으면 합치고(이 기기 우선) 다시 올린다. */
function adopt(d, msgs, rev, sentFinger) {
  const local = payload(d), live = dayMsgs(d).filter(m => m.streaming);
  let next = msgs;
  if (sentFinger !== undefined && finger(local) !== sentFinger) {
    const by = new Map(msgs.map(m => [m.id, m]));
    for (const m of local) by.set(m.id, m);
    next = [...by.values()].sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
    pushed[d] = '';                                 // 아직 서버와 다름 → 다시 올린다
  } else pushed[d] = finger(msgs);
  revs[d] = rev;
  const ids = new Set(next.map(m => m.id));
  const keep = list.filter(m => msgDay(m) !== d);
  list = [...keep, ...next, ...live.filter(m => !ids.has(m.id))].sort((a, b) => (msgDay(a) < msgDay(b) ? -1 : msgDay(a) > msgDay(b) ? 1 : 0));
}
async function pushDirty() {
  if (busy) { again = true; return; }
  busy = true;
  try {
    for (const d of days()) {
      const body = payload(d), f = finger(body);
      if (pushed[d] === f) continue;
      const r = await put('/me/chat/' + d, { rev: revs[d] || 0, msgs: body }).catch(e => (e.code === 'chat_old' ? null : Promise.reject(e)));
      if (r) adopt(d, r.msgs, r.rev, f); else pushed[d] = f;
    }
    saveSync();
    try { ls?.setItem(KEY(uid), JSON.stringify(list.filter(m => m.kind !== 'typing'))); } catch { /* 무시 */ }
  } finally { busy = false; }
  if (again) { again = false; await pushDirty(); }
}
/** 서버에서 받아 온다. 이 기기에만 바뀐 날짜는 올리고, 나머지는 서버 것으로 맞춘다. 화면이 바뀌었으면 true. */
export async function pull() {
  if (!uid) return false;
  const u = uid, before = finger(list.filter(m => m.kind !== 'typing'));
  const server = await get('/me/chat');
  if (u !== uid) return false;
  for (const s of server) {
    if (revs[s.day] === s.rev) continue;            // 이미 같은 판
    const mine = payload(s.day);
    const dirty = mine.length > 0 && pushed[s.day] !== finger(mine);   // 이 기기에만 있는 변경(처음 동기화 포함)
    if (dirty) continue;                            // 이 기기에서 바뀐 날: 아래 pushDirty 가 rev 충돌로 병합
    adopt(s.day, s.msgs, s.rev);
  }
  const cutoff = addDays(today, -KEEP_DAYS);
  list = list.filter(m => msgDay(m) >= cutoff);
  saveSync();
  try { ls?.setItem(KEY(uid), JSON.stringify(list.filter(m => m.kind !== 'typing'))); } catch { /* 무시 */ }
  await pushDirty();
  return finger(list.filter(m => m.kind !== 'typing')) !== before;
}
export const find = id => list.find(m => m.id === id);
export function push(m) {
  m.id = 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);    // 기기마다 겹치지 않는 id(서버 병합 기준)
  m.t = m.t || nowIso();
  list.push(m);
  if (list.length > 1500) list.splice(0, list.length - 1500);
  save();
  return m;
}
export const me = text => push({ who: 'me', kind: 'text', text });
export const bot = text => push({ who: 'bot', kind: 'text', text });
export const card = (c, who = 'bot') => push({ who, kind: 'card', card: c });
export const sys = text => push({ kind: 'system', text });
export function clear() { list = []; revs = {}; pushed = {}; saveSync(); try { ls?.setItem(KEY(uid), '[]'); } catch { /* 무시 */ } return del('/me/chat').catch(() => { }); }
export function remove(id) { list = list.filter(m => m.id !== id); }

// ---------- 렌더 ----------
const labels = m => {
  if (m.who === 'me') return m.demo ? chip('예시', 'warn') : '';
  let h = m.demo ? chip('예시', 'warn') + ' ' : '';
  h += m.src === 'claude' ? chip(m.by || 'AI', 'ok') : m.src === 'basic' ? chip('일반 챗봇') : '';
  if (m.web) h += ' ' + chip(m.searches?.length ? '일반 질문 · 웹 검색' : '일반 질문');
  if (m.route === 'internal') h += ' ' + chip('내부 데이터 · 집계값만', 'ok');
  return h;
};
const chartSlot = () => '<div class="chart-slot" aria-live="polite">차트 생성 중입니다<span class="chart-dots" aria-hidden="true"></span></div>';
const splitCharts = html => {
  const charts = [];
  const text = String(html || '').replace(/<div class="chart"[\s\S]*?<\/svg><\/div>/g, block => { charts.push(block); return ''; });
  return { text, charts: charts.join('') };
};
const asksForPaste = line => /그릴 수 없|만들 수 없/.test(line) || (/차트|그래프/.test(line) && /붙여|받으시면|보내\s*주/.test(line));
const rendered = m => {
  const raw = String(m.text || '').trimStart();
  if (!raw) return { text: '', charts: '' };
  const full = mdHtml(raw);
  const { charts } = splitCharts(full);
  if (!charts) return { text: splitCharts(full).text, charts: '' };
  const shown = raw.split('\n').map(line => line.split(/(?<=다\.)\s+/).filter(s => !asksForPaste(s)).join(' ')).filter(line => line.trim()).join('\n');
  return { text: splitCharts(shown === raw ? full : mdHtml(shown)).text, charts };
};
const bubbleInner = m => {
  const thinking = (m.streaming && !m.text) ? '<span class="muted">my AI가 생각 중입니다 …</span>' : '';
  return (m.text ? rendered(m).text : thinking) + (m.streaming && m.text ? '<span class="caret"></span>' : '') + spotMap(m);
};
/** v4.77: 출근·퇴근·외근 기록 말풍선 아래(같은 말풍선 안) 찍힌 위치 핀 지도. 그리기는 punch.mountMaps 가 한다. */
const spotMap = m => {
  const s = m.spot;
  if (!s || !Number.isFinite(+s.lat) || !Number.isFinite(+s.lng)) return '';
  const label = `기록된 위치${s.place ? ': ' + s.place : ''} 지도`;
  return `<div class="sum-map punch-map" id="pm-${esc(m.id)}" data-lat="${+s.lat}" data-lng="${+s.lng}" role="img" aria-label="${esc(label)}"></div>`
    + (s.place ? `<div class="small muted punch-map-cap">📍 ${esc(s.place)}</div>` : '');
};
const chartArea = m => {
  const { charts } = rendered(m);
  if (charts) return charts;
  return (m.streaming && m.charting) ? chartSlot() : '';
};
const manyCharts = html => (String(html).match(/class="chart"/g) || []).length > 1;
const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : null;
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const extras = m => {
  let h = '';
  if (m.searches?.length) h += `<div class="small muted">웹 검색: ${m.searches.map(esc).join(' · ')}${m.streaming && !m.text ? ' …' : ''}</div>`;
  if (m.searchOffer && !m.searches?.length) h += m.searchOfferUsed
    ? '<div class="small muted mt">웹 검색을 요청했습니다.</div>'
    : `<div class="row mt"><button class="btn btn-p" data-act="chat-search" data-mid="${m.id}" ${m.streaming ? 'disabled' : ''}>구글 검색을 해드릴까요?</button></div>`;
  const src = (m.sources || []).filter(s => safeUrl(s.url)).slice(0, 8);
  if (src.length) h += `<div class="small src">출처 ${src.map((s, i) => `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" title="${esc(s.title || s.url)}">${i + 1}. ${esc(host(s.url))}</a>`).join(' ')}</div>`;
  if (m.datePick) h += calHtml(m);
  if (m.quick?.length && !m.streaming) h += quickHtml(m);
  return h;
};
/** 답 글에 나온 명령의 [실행] 버튼(누르면 한 번 실행하고 '실행함'으로 바뀐다). "실행"이라고 답해도 같다. */
const quickHtml = m => (m.quickUsed
  ? `<div class="small muted mt">실행함 · ${esc(m.quickUsed)}</div>`
  : `<div class="row mt" style="gap:.35rem;flex-wrap:wrap">${m.quick.map(c => `<button class="btn btn-p" data-act="chat-quick" data-mid="${esc(m.id)}" data-cmd="${esc(c)}" title="${esc(c)} 실행">${esc(c.slice(1))} 실행</button>`).join('')}</div>`);
const isoOf = (y, mo, d) => `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const dowSun = iso => { const [y, mo, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, mo - 1, d)).getUTCDay(); };
const daysIn = (y, mo) => new Date(Date.UTC(y, mo, 0)).getUTCDate();
/** 날짜를 다시 물을 때 그달 달력. 고른 날은 'M월 D일'로 이어서 보낸다. */
function calHtml(m) {
  const p = m.datePick;
  const y = p.year, mo = p.month;
  const minM = String(p.min || '').slice(0, 7), maxM = String(p.max || '').slice(0, 7);
  const key = isoOf(y, mo, 1).slice(0, 7);
  const marks = new Set(p.marks || []), hols = new Set(p.holidays || []);
  const head = ['일', '월', '화', '수', '목', '금', '토'].map((w, i) => `<span class="cal-w${i === 0 ? ' sun' : ''}">${w}</span>`).join('');
  const cells = Array(dowSun(isoOf(y, mo, 1))).fill('<span></span>');
  for (let d = 1; d <= daysIn(y, mo); d++) {
    const iso = isoOf(y, mo, d);
    const sun = dowSun(iso) === 0, sat = dowSun(iso) === 6;
    const off = p.off && (sun || sat || hols.has(iso));
    const past = p.min && iso < p.min;
    const dis = past || off;
    const cls = [sun ? 'sun' : '', marks.has(iso) ? 'mark' : '', iso === p.min ? 'today' : ''].filter(Boolean).join(' ');
    const say = `${mo}월 ${d}일`;
    cells.push(`<button type="button" class="cal-d${cls ? ' ' + cls : ''}" data-act="chat-day" data-say="${esc(say)}" ${dis ? 'disabled' : ''} aria-label="${esc(say)}${off ? ' 휴일' : ''}">${d}</button>`);
  }
  const nav = (dir, label, stop) => `<button type="button" data-act="chat-cal" data-mid="${esc(m.id)}" data-dir="${dir}" aria-label="${label}" ${stop ? 'disabled' : ''}>${dir < 0 ? '‹' : '›'}</button>`;
  return `<div class="cal-pick" role="group" aria-label="${y}년 ${mo}월 날짜 선택"><div class="cal-h">${nav(-1, '이전 달', minM && key <= minM)}<b>${y}년 ${mo}월</b>${nav(1, '다음 달', maxM && key >= maxM)}</div><div class="cal-g">${head}${cells.join('')}</div></div>`;
}

export function rowHtml(m) {
  if (m.kind === 'system') return `<div class="row" style="justify-content:center;padding:.5rem 1rem"><div class="sys">${esc(m.text)}</div></div>`;
  if (m.kind === 'typing') return `<div class="mrow" id="mt-${m.id}"><div class="avatar" aria-hidden="true">AI</div><div class="mcol"><div class="bubble muted" aria-live="polite">${esc(m.text || 'my AI가 생각 중입니다 …')}</div></div></div>`;
  const mine = m.who === 'me';
  let body;
  if (m.kind === 'sheet') body = records.html(m.sheet);
  else if (m.kind === 'card') body = cards.html(m);
  else if (mine) body = `<div class="bubble" style="white-space:pre-wrap;word-break:keep-all;overflow-wrap:break-word">${esc(m.text)}</div>`;
  else {
    const area = chartArea(m);
    body = `<div class="bubble md ${m.web ? 'wide' : ''}" id="mb-${m.id}">${bubbleInner(m)}</div><div id="mc-${m.id}" class="chart-area${manyCharts(area) ? ' many' : ''}">${area}</div><div id="ms-${m.id}" class="mx">${extras(m)}</div>`;
  }
  return `<div class="mrow ${mine ? 'mine' : ''}">${mine ? '' : '<div class="avatar" aria-hidden="true">AI</div>'}
    <div class="mcol"><div class="small muted" style="margin-bottom:.15rem">${mine ? '' : 'my AI · '}${hm(m.t)} <span id="mh-${m.id}">${labels(m)}</span></div>${body}</div></div>`;
}

/** 스트리밍 중 해당 말풍선만 갱신(프레임당 1회). 사용자가 위로 스크롤해 읽는 중이면 따라 내려가지 않는다. */
const pending = new Set();
let raf = 0;
export function refresh(m) {
  pending.add(m);
  if (!raf) raf = (globalThis.requestAnimationFrame || (f => setTimeout(f, 16)))(flush);
}
function flush() {
  raf = 0;
  const c = document.getElementById('m-chat');
  const near = !c || c.scrollHeight - c.scrollTop - c.clientHeight < 90;
  for (const m of pending) {
    const typing = document.querySelector(`#mt-${m.id} .bubble`);
    if (typing) typing.textContent = m.text || 'my AI가 생각 중입니다 …';
    const b = document.getElementById('mb-' + m.id), slot = document.getElementById('mc-' + m.id), x = document.getElementById('ms-' + m.id), h = document.getElementById('mh-' + m.id);
    if (b) { b.innerHTML = bubbleInner(m); b.classList.toggle('wide', !!m.web); }
    if (slot) {
      const next = chartArea(m);
      const waiting = next.includes('chart-slot');
      slot.classList.toggle('many', manyCharts(next));
      if (!(waiting && slot.querySelector('.chart-slot'))) slot.innerHTML = next;   // 대기 중에는 점 애니메이션을 유지
    }
    if (x) x.innerHTML = extras(m);
    if (h) h.innerHTML = labels(m);
  }
  pending.clear();
  if (c && near) c.scrollTop = c.scrollHeight;
}
