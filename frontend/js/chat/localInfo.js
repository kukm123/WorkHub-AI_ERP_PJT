/**
 * my AI 근태 질의응답 — 질문과 함께 보내는 '화면 자료'(v4.76, v4.82 개편).
 * - 'my AI 서버 조회 허용'을 켠 사람: 서버가 기록을 직접 조회하므로 경비(아직 이 기기에만 있음)만 보낸다.
 * - 켜지 않은 사람: 캘린더근태 탭에 지금 불러와 있는 자료(일정·투두·주간 근무·휴가·연장)와 경비만 보낸다. 서버는 AI 가
 *   lookup_my_info 를 부를 때만 이 자료를 모델에 넘긴다. 실패하면 빈 값(질문은 그대로 보냄).
 */
import { S } from '../core/state.js';
import { addDays } from '../core/dates.js';
import { loaded } from '../pages/att.js';

const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined && o[k] !== '').map(k => [k, o[k]]));

export async function snapshot(today) {
  const uid = S.user?.id;
  if (!uid) return {};
  const out = {};
  try {
    const x = JSON.parse(localStorage.getItem('wh_my_exp_' + uid) || '{}');
    const from = addDays(today, -90);
    out.expense = (Array.isArray(x.items) ? x.items : []).filter(it => (it.date || '') >= from)
      .slice(-150).map(it => pick(it, ['date', 'label', 'amt']));
  } catch { /* 경비 없음 */ }
  if (S.user.ai_share) return out;
  try {
    const a = loaded();
    if (a) {
      if (a.schedule) out.schedule = a.schedule.slice(0, 150).map(e => pick(e, ['date', 'time', 'end', 'allDay', 'title', 'kind', 'client', 'room']));
      out.todo = (a.todo || []).slice(0, 80).map(t => pick(t, ['title', 'done', 'due', 'kind', 'from']));
      out.week = a.week; out.leave = a.leave; out.ot = a.ot;
      if (a.leave_bal) out.leave_bal = a.leave_bal;
    }
  } catch { /* 화면 자료 없음 */ }
  return out;
}
