/**
 * 외부 시스템(캘린더·투두) 연동 어댑터 — 프런트 전용.
 * 일정·투두는 자체 서버가 아니라 외부 시스템의 API 로 연결해 표시할 예정이라, 화면은 이 모듈의 함수만 호출한다.
 * 지금은 '로컬 드라이버'(이 브라우저 localStorage, 사용자별)로 동작하는 시연용이며,
 * 외부 API 가 정해지면 아래 DRIVER 를 같은 모양의 함수 묶음으로 바꿔 끼우면 화면은 그대로 쓴다.
 *   globalThis.EXT_DRIVER = { calendar: { list(uid, from, to), add(uid, ev), remove(uid, id) },
 *                             todos: { list(uid), add(uid, t), toggle(uid, id), remove(uid, id) } }
 * 일정 = { id, series?, date, time?, end?, allDay?, title, scope?, kind?, client?, gcal?, room?, vis?, who?, people?, detail?, spanFrom?, spanTo?, spanStart?, spanEnd?, spanAll? }
 * 투두 = { id, kind: 'assigned'(지시받은 투두) | 'mine'(내가 기록), title, done, due?(YYYY-MM-DD 또는 표시용 문구), from?(지시자), to?/toName?(내가 지시한 대상), wbs? }
 *   지시받은 투두는 완료 체크만 할 수 있고(추가·삭제 불가), 내가 기록하는 투두는 추가·완료·삭제가 가능하다.
 *   wbs 는 wbsFrom:'ai' 로 처음 한 번만 넣고, 이후 임의 수정은 거절한다.
 * v4.82: 기본은 '서버 드라이버'(Firestore 컬렉션 cal_events·my_todos, 문서 번호 이메일_YYMMDD_###). 로컬 드라이버는 예전 기록을
 *   서버로 한 번 옮길 때(moveLocal)와 시험용으로만 남긴다.
 * 구현 시점: Phase 4(외부 연동은 별도) · v4.82 서버 저장
 */
import { del, get, patch, post } from './api.js';
import { S } from './state.js';
const ls = typeof localStorage !== 'undefined' ? localStorage : null;
const key = (k, uid) => `wh_ext_${k}_${uid}`;
const read = (k, uid) => { try { return JSON.parse(ls?.getItem(key(k, uid)) || '[]'); } catch { return []; } };
const write = (k, uid, v) => { try { ls?.setItem(key(k, uid), JSON.stringify(v)); } catch { /* 용량 초과 등은 무시 */ } };
const id = () => 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const cut = (v, n) => String(v || '').slice(0, n);
function calRow(ev) {
  return {
    id: ev.id || id(), series: ev.series || '', date: ev.date, time: ev.time || '', end: ev.end || '', allDay: !!ev.allDay,
    title: cut(ev.title, 80), scope: ev.scope || '', kind: ev.kind || '', client: cut(ev.client, 80), gcal: !!ev.gcal,
    room: ev.room || '', vis: ev.vis || '', who: cut(ev.who, 80), people: cut(ev.people, 80), detail: cut(ev.detail, 500),
    spanFrom: ev.spanFrom || ev.date, spanTo: ev.spanTo || ev.date, spanStart: ev.spanStart || '', spanEnd: ev.spanEnd || '', spanAll: !!ev.spanAll,
  };
}

// 시연용 '지시받은 투두'(외부 시스템이 연결되기 전 화면 확인용). 사용자마다 처음 한 번만 만들어 둔다.
const DEMO_ASSIGNED = [{ title: '주간 업무보고 작성', from: '오지원 과장', due: '이번 주 금요일' }, { title: '고객사 견적서 검토', from: '한대표', due: '다음 주 월요일' }];
const todoRead = uid => {
  let l = read('todo', uid);
  if (!ls?.getItem(key('todo_seed', uid))) {
    l = [...DEMO_ASSIGNED.map(d => ({ id: id(), kind: 'assigned', done: false, ...d })), ...l.map(t => ({ kind: 'mine', ...t }))];
    write('todo', uid, l); ls?.setItem(key('todo_seed', uid), '1');
  }
  return l.map(t => ({ kind: 'mine', ...t }));
};

export const WBS_LOCKED = '표준 업무 시간(WBS)은 임의로 수정할 수 없습니다.';

/** 사용자가 보낸 wbs 는 버리고, AI 가 처음 판단한 값만 남긴다. */
export function wbsOnCreate(t) {
  if (!t || t.wbsFrom !== 'ai') return undefined;
  const n = Number(t.wbs);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.round(n * 10) / 10;
}

const LOCAL = {
  name: '로컬(시연)',
  calendar: {
    list: async (uid, from, to) => read('cal', uid).filter(e => e.date >= from && e.date <= to).sort((a, b) => (a.date + (a.time || '')) < (b.date + (b.time || '')) ? -1 : 1),
    add: async (uid, ev) => { const e = calRow(ev); write('cal', uid, [...read('cal', uid), e]); return e; },
    addSeries: async (uid, ev) => {
      const series = ev.series || id();
      const rows = (ev.days || []).map(d => calRow({ ...ev, ...d, series }));
      write('cal', uid, [...read('cal', uid), ...rows]);
      return rows;
    },
    remove: async (uid, eid) => {
      const all = read('cal', uid);
      const hit = all.find(e => e.id === eid);
      const series = hit?.series;
      write('cal', uid, all.filter(e => (series ? e.series !== series : e.id !== eid)));
    },
  },
  todos: {
    list: async uid => todoRead(uid),
    add: async (uid, t) => {
      const x = { id: id(), kind: 'mine', title: String(t.title || '').slice(0, 80), done: false, due: t.due || '', to: t.to || '', toName: String(t.toName || '').slice(0, 40) };
      const wbs = wbsOnCreate(t);
      if (wbs != null) x.wbs = wbs;
      write('todo', uid, [...todoRead(uid), x]);
      return x;
    },
    patch: async (uid, tid, t) => {
      const list = todoRead(uid);
      const i = list.findIndex(x => x.id === tid);
      if (i < 0) return null;
      const cur = list[i];
      const next = { ...cur };
      for (const k of ['title', 'due', 'detail', 'date', 'span']) if (k in t && t[k] != null) next[k] = k === 'title' ? String(t[k]).slice(0, 80) : t[k];
      if (cur.wbs == null) { const wbs = wbsOnCreate(t); if (wbs != null) next.wbs = wbs; }
      else next.wbs = cur.wbs;
      list[i] = next;
      write('todo', uid, list);
      return next;
    },
    toggle: async (uid, tid) => write('todo', uid, todoRead(uid).map(t => (t.id === tid ? { ...t, done: !t.done } : t))),
    remove: async (uid, tid) => write('todo', uid, todoRead(uid).filter(t => t.id !== tid || t.kind === 'assigned')),   // 지시받은 투두는 삭제 불가
  },
};

/** v4.82 서버 저장. 남의 캘린더(uid ≠ 나)는 서버가 공개 범위로 걸러 준다. */
const q = encodeURIComponent;
const SERVER = {
  name: '서버 저장',
  calendar: {
    list: async (uid, from, to) => { await moveLocal(); return get(`/calendar/events?start=${q(from)}&end=${q(to)}${uid && uid !== S.user?.id ? `&uid=${q(uid)}` : ''}`); },
    add: async (uid, ev) => (await post('/calendar/events', { events: [ev] }))[0],
    addSeries: async (uid, ev) => {
      const series = ev.series || id();
      return post('/calendar/events', { events: (ev.days || []).map(d => ({ ...ev, ...d, series, days: undefined })) });
    },
    remove: (uid, eid) => del('/calendar/events/' + q(eid)),
  },
  todos: {
    list: async () => { await moveLocal(); return get('/todos'); },
    add: (uid, t) => post('/todos', t),
    patch: (uid, tid, t) => patch('/todos/' + q(tid), t),
    toggle: (uid, tid) => post(`/todos/${q(tid)}/toggle`),
    remove: (uid, tid) => del('/todos/' + q(tid)),
  },
};

/** 예전에 이 브라우저에만 저장했던 일정·투두를 서버로 한 번 옮긴다(시연용 '지시받은 투두'는 제외). */
let moving = null;
function moveLocal() {
  const uid = S.user?.id;
  if (!uid || !ls || ls.getItem(key('moved', uid))) return Promise.resolve();
  if (moving) return moving;
  const cal = read('cal', uid), todo = read('todo', uid).filter(t => t.kind !== 'assigned');
  if (!cal.length && !todo.length) { ls.setItem(key('moved', uid), '1'); return Promise.resolve(); }
  moving = post('/calendar/import-local', { cal, todo })
    .then(() => { ls.setItem(key('moved', uid), '1'); ls.removeItem(key('cal', uid)); ls.removeItem(key('todo', uid)); })
    .catch(() => { /* 다음에 다시 시도 */ })
    .finally(() => { moving = null; });
  return moving;
}

const driver = () => globalThis.EXT_DRIVER || SERVER;
export const extName = () => driver().name || '외부 시스템';
export const isLocal = () => driver() === LOCAL;
export const calendar = {
  list: (...a) => driver().calendar.list(...a),
  add: (...a) => driver().calendar.add(...a),
  addSeries: (uid, ev) => {
    const fn = driver().calendar.addSeries;
    if (fn) return fn(uid, ev);
    const series = ev.series || id();
    return Promise.all((ev.days || []).map(d => driver().calendar.add(uid, { ...ev, ...d, series })));
  },
  remove: (...a) => driver().calendar.remove(...a),
};
async function guardWbs(uid, tid, t) {
  if (!t || !('wbs' in t)) return t;
  const cur = (await driver().todos.list(uid)).find(x => x.id === tid);
  if (cur && cur.wbs != null && Number(t.wbs) !== Number(cur.wbs)) {
    const e = new Error(WBS_LOCKED);
    e.code = 'wbs_locked';
    throw e;
  }
  return t;
}
export const todos = {
  list: (...a) => driver().todos.list(...a),
  add: (uid, t) => {
    const body = { ...(t || {}) };
    delete body.wbs;
    delete body.wbsFrom;
    const wbs = wbsOnCreate(t);
    if (wbs != null) { body.wbs = wbs; body.wbsFrom = 'ai'; }
    return driver().todos.add(uid, body);
  },
  patch: async (uid, tid, t) => {
    const body = await guardWbs(uid, tid, t);
    const fn = driver().todos.patch;
    if (!fn) throw new Error(WBS_LOCKED);
    return fn(uid, tid, body);
  },
  toggle: (...a) => driver().todos.toggle(...a),
  remove: (...a) => driver().todos.remove(...a),
};
