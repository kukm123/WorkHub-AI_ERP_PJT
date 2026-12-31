/**
 * my AI 근태 질의응답 — 질문과 함께 보내는 '화면 자료'(v4.76, v4.82 개편).
 * - 'my AI 서버 조회 허용'을 켠 사람: 서버가 기록을 직접 조회한다. 경비도 서버 컬렉션이다.
 * - 켜지 않은 사람: 캘린더근태 탭에 지금 불러와 있는 자료(일정·투두·주간 근무·휴가·연장)와 경비만 보낸다. 서버는 AI 가
 *   lookup_my_info 를 부를 때만 이 자료를 모델에 넘긴다. 실패하면 빈 값(질문은 그대로 보냄).
 * - v5.7e 캘린더근태 탭을 아직 안 열어 투두가 없으면, 화면에 떠 있는 오늘 안내 카드의 투두(앞 몇 개 + 전체 수)를 보낸다(todo_src='brief').
 *   둘 다 없으면 투두를 보내지 않고, 서버는 '없다'가 아니라 '아직 확인할 수 없다'고 답한다.
 */
import { S } from '../core/state.js';
import { addDays } from '../core/dates.js';
import { loaded } from '../pages/att.js';
import { loadBag } from '../core/expenses.js';
import { todayList } from './messages.js';

const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined && o[k] !== '').map(k => [k, o[k]]));

export async function snapshot(today) {
  const uid = S.user?.id;
  if (!uid) return {};
  const out = {};
  try {
    const x = await loadBag();
    const from = addDays(today, -90);
    out.expense = x.items.filter(it => (it.date || '') >= from).slice(-150).map(it => pick(it, ['date', 'label', 'amt']));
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
  if (!out.todo) {
    const b = todayList().filter(m => m.kind === 'card' && m.card?.type === 'brief').at(-1)?.card?.data;
    if (b && Array.isArray(b.todos)) {
      out.todo = b.todos.slice(0, 20).map(t => ({ ...pick(t, ['title', 'due', 'from']), done: false }));
      out.todo_src = 'brief'; out.todo_count = Number.isInteger(b.todo_count) ? b.todo_count : out.todo.length;
    }
  }
  return out;
}
