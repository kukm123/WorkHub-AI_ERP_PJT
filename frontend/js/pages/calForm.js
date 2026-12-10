/**
 * 근태/캘린더 일정 입력 양식. 구분·일정 종류·일정 시간·제목은 필수, 공개 범위 기본은 전사.
 * 거래처는 거래처 미팅·방문점검·원격점검·상주근무에서만 필수. 상주·점검은 회의실을 두지 않는다.
 * 연속 10일까지. 회의실은 같은 시간에 한 건만.
 */
import { addDays, dow } from '../core/dates.js';

export const KINDS = {
  내부: ['사내미팅', '거래처 미팅', '원격점검', '일반', '휴가', '기타'],
  외부: ['일반 미팅', '거래처 미팅', '방문점검', '일반', '기타', '상주근무'],
};
export const CLIENT_KINDS = new Set(['거래처 미팅', '방문점검', '원격점검', '상주근무']);
export const NO_ROOM = new Set(['방문점검', '원격점검', '상주근무']);
export const ROOMS = ['10층 베란다', '10층 라라', '10층 그린룸', '10층 에어', '10층 탈건', '10층 휴게실', '11층 1호기', '11층 2호기', '세라젬룸'];
export const VIS = ['전사', '내본부', '특정인', '개인(비공개)'];

export function blankForm(date) {
  return {
    start: date, end: date, startTime: '09:00', endTime: '10:00', allDay: false,
    title: '', scope: '내부', kind: '사내미팅', client: '', gcal: false,
    room: '', vis: '전사', who: '', people: '', detail: '',
  };
}

export function applyQuick(f, q, today) {
  const n = { ...f };
  if (q === 'am') { n.allDay = false; n.startTime = '09:00'; n.endTime = '12:00'; n.end = n.start; }
  else if (q === 'pm') { n.allDay = false; n.startTime = '13:00'; n.endTime = '18:00'; n.end = n.start; }
  else if (q === 'day') { n.allDay = true; n.end = n.start; }
  else if (q === 'two') { n.allDay = true; n.end = addDays(n.start, 1); }
  else if (q === 'today') { n.start = today; n.end = today; }
  else if (q === 'tom') { n.start = addDays(today, 1); n.end = n.start; }
  else if (q === 'week') {
    const s = addDays(n.start || today, -dow(n.start || today));
    n.start = s; n.end = addDays(s, 6); n.allDay = true;
  }
  return n;
}

const mins = t => {
  const [h, m] = String(t || '').split(':');
  const hh = Number(h), mm = Number(m);
  if (!Number.isInteger(hh) || (mm !== 0 && mm !== 30) || hh < 0 || hh > 23) return null;
  return hh * 60 + mm;
};

export function eachDay(a, b) {
  if (!a || !b || b < a) return [];
  const out = [];
  for (let d = a, n = 0; d <= b && n <= 10; d = addDays(d, 1), n += 1) out.push(d);
  return out;
}

/** 오류 문구. 통과하면 빈 문자열. */
export function checkForm(f) {
  const scope = f.scope === '외부' ? '외부' : '내부';
  const kinds = KINDS[scope];
  if (!kinds.includes(f.kind)) return '일정 종류를 고르세요.';
  if (!String(f.title || '').trim()) return '제목을 입력하세요.';
  if (!f.start || !f.end) return '일정 시간을 입력하세요.';
  if (f.end < f.start) return '종료일은 시작일 이후여야 합니다.';
  if (addDays(f.start, 9) < f.end) return '일정은 연속 10일까지 등록합니다.';
  if (!f.allDay) {
    const a = mins(f.startTime), b = mins(f.endTime);
    if (a == null || b == null) return '일정 시간은 시와 분(00 또는 30)으로 고르세요.';
    if (f.start === f.end && b <= a) return '종료 시각은 시작 시각보다 뒤여야 합니다.';
  }
  if (CLIENT_KINDS.has(f.kind) && !String(f.client || '').trim()) return '거래처를 입력하세요.';
  if (!VIS.includes(f.vis || '전사')) return '공개 범위를 고르세요.';
  if (f.vis === '특정인' && !String(f.who || '').trim()) return '특정인을 입력하세요.';
  return '';
}

/** 하루씩 차지하는 구간. 가운데 날은 종일, 첫날·마지막 날은 시작·종료 시각. */
export function daySlices(f) {
  const days = eachDay(f.start, f.end);
  const span = { spanFrom: f.start, spanTo: f.end, spanStart: f.allDay ? '' : f.startTime, spanEnd: f.allDay ? '' : f.endTime, spanAll: !!f.allDay };
  return days.map(date => {
    const mid = date !== f.start && date !== f.end;
    if (f.allDay || mid) return { ...span, date, time: '', end: '', allDay: true };
    if (f.start === f.end) return { ...span, date, time: f.startTime, end: f.endTime, allDay: false };
    if (date === f.start) return { ...span, date, time: f.startTime, end: '24:00', allDay: false };
    return { ...span, date, time: '00:00', end: f.endTime, allDay: false };
  });
}

function occ(ev) {
  if (ev.allDay || !ev.time) return ev.allDay ? [0, 1440] : null;
  const a = mins(ev.time === '24:00' ? '23:30' : ev.time);
  const end = ev.end === '24:00' ? 1440 : mins(ev.end || '');
  if (a == null) return null;
  const b = end == null ? a + 30 : end;
  return b > a ? [a, b] : null;
}

/** 같은 회의실·같은 날·시간이 겹치면 안내 문구. */
export function roomClash(slices, room, existing) {
  if (!room) return '';
  for (const s of slices) {
    const mine = occ(s);
    if (!mine) continue;
    for (const e of existing || []) {
      if ((e.room || '') !== room || e.date !== s.date) continue;
      const other = occ(e.allDay ? { allDay: true } : e);
      if (other && mine[0] < other[1] && other[0] < mine[1]) return `${room}은 같은 시간에 이미 예약되어 있습니다.`;
    }
  }
  return '';
}
