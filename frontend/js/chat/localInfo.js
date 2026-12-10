/**
 * my AI 근태 질의응답(v4.76): 일정·투두·경비는 지금 이 기기(브라우저)에만 저장되어 서버가 볼 수 없다.
 * 질문을 보낼 때 내 것만 작게 요약해 함께 보내고, 서버는 AI 가 lookup_my_info 로 그 항목을 조회할 때만 모델에 전달한다.
 * 범위: 일정 지난 14일 ~ 앞으로 60일, 투두 전부(최대 80), 경비 지난 90일. 실패하면 빈 값(질문은 그대로 보냄).
 */
import { S } from '../core/state.js';
import { calendar, todos } from '../core/extApi.js';
import { addDays } from '../core/dates.js';

const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined && o[k] !== '').map(k => [k, o[k]]));

export async function snapshot(today) {
  const uid = S.user?.id;
  if (!uid) return {};
  const out = {};
  try {
    out.schedule = (await calendar.list(uid, addDays(today, -14), addDays(today, 60)) || [])
      .slice(0, 150).map(e => pick(e, ['date', 'time', 'end', 'allDay', 'title', 'kind', 'client', 'room']));
  } catch { /* 일정 없음 */ }
  try {
    out.todo = (await todos.list(uid) || []).slice(0, 80).map(t => pick(t, ['title', 'done', 'due', 'kind', 'from']));
  } catch { /* 투두 없음 */ }
  try {
    const x = JSON.parse(localStorage.getItem('wh_my_exp_' + uid) || '{}');
    const from = addDays(today, -90);
    out.expense = (Array.isArray(x.items) ? x.items : []).filter(it => (it.date || '') >= from)
      .slice(-150).map(it => pick(it, ['date', 'label', 'amt']));
  } catch { /* 경비 없음 */ }
  return out;
}
