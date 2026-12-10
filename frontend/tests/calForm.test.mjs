import assert from 'node:assert/strict';
import { applyQuick, blankForm, checkForm, daySlices, roomClash } from '../js/pages/calForm.js';

const f = blankForm('2026-12-02');
assert.equal(checkForm(f), '제목을 입력하세요.');
assert.equal(checkForm({ ...f, title: '주간회의' }), '');
assert.equal(checkForm({ ...f, title: '주간회의', end: '2026-12-12' }), '일정은 연속 10일까지 등록합니다.');
assert.equal(checkForm({ ...f, title: '주간회의', endTime: '09:00' }), '종료 시각은 시작 시각보다 뒤여야 합니다.');
assert.equal(checkForm({ ...f, title: '견적', scope: '외부', kind: '거래처 미팅' }), '거래처를 입력하세요.');
assert.equal(checkForm({ ...f, title: '견적', scope: '외부', kind: '거래처 미팅', client: '부산 고객사' }), '');
assert.equal(checkForm({ ...f, title: '설치', scope: '외부', kind: '상주근무', client: '대구 병원', allDay: true }), '');
assert.equal(checkForm({ ...f, title: '공유', vis: '특정인' }), '특정인을 입력하세요.');

const am = applyQuick({ ...f, title: '주간회의' }, 'am', '2026-12-02');
assert.equal(am.startTime, '09:00');
assert.equal(am.endTime, '12:00');
const two = applyQuick(f, 'two', '2026-12-02');
assert.equal(two.allDay, true);
assert.equal(two.end, '2026-12-03');
const week = applyQuick({ ...f, start: '2026-12-02' }, 'week', '2026-12-02');
assert.equal(week.start, '2026-11-29');
assert.equal(week.end, '2026-12-05');

const slices = daySlices({ ...f, title: '연속', start: '2026-12-02', end: '2026-12-03', startTime: '10:00', endTime: '15:00', allDay: false });
assert.equal(slices.length, 2);
assert.deepEqual([slices[0].time, slices[0].end, slices[1].time, slices[1].end], ['10:00', '24:00', '00:00', '15:00']);
const booked = [{ date: '2026-12-02', room: '10층 그린룸', time: '09:30', end: '10:30', allDay: false }];
assert.match(roomClash(slices, '10층 그린룸', booked), /이미 예약/);
assert.equal(roomClash(slices, '10층 라라', booked), '');
assert.equal(roomClash(daySlices({ ...f, allDay: true, title: '종일' }), '세라젬룸', [{ date: '2026-12-02', room: '세라젬룸', allDay: true }]), '세라젬룸은 같은 시간에 이미 예약되어 있습니다.');

globalThis.localStorage = {
  m: new Map(),
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; },
  setItem(k, v) { this.m.set(k, String(v)); },
  removeItem(k) { this.m.delete(k); },
};
const { calendar } = await import('../js/core/extApi.js');
const rows = await calendar.addSeries('u1', {
  days: slices, title: '연속', scope: '내부', kind: '사내미팅', room: '10층 라라', vis: '전사',
});
assert.equal(rows.length, 2);
assert.equal(rows[0].series, rows[1].series);
const listed = await calendar.list('u1', '2026-12-01', '2026-12-04');
assert.equal(listed.length, 2);
await calendar.remove('u1', rows[0].id);
assert.equal((await calendar.list('u1', '2026-12-01', '2026-12-04')).length, 0);

console.log('calForm ok');
