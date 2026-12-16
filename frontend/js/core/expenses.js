/**
 * 내 경비 서버 저장. 컬렉션 expenses.
 * 이 브라우저에만 있던 내역(wh_my_exp_)은 처음 읽을 때 한 번 옮기고 지운다.
 */
import { S } from './state.js';
import { get, post } from './api.js';

const key = () => 'wh_my_exp_' + (S.user?.id || '');
let moving = null;

async function migrate() {
  if (moving) return moving;
  moving = (async () => {
    const k = key();
    let bag = null;
    try { bag = JSON.parse(localStorage.getItem(k) || ''); } catch { bag = null; }
    const items = Array.isArray(bag?.items) ? bag.items : [];
    const months = bag?.months && typeof bag.months === 'object' ? Object.keys(bag.months).filter(m => bag.months[m]) : [];
    if (!items.length && !months.length) return;
    await post('/expenses/import', { items, months });
    localStorage.removeItem(k);
  })();
  try { await moving; } catch (e) { moving = null; throw e; }
}

export async function loadBag() {
  await migrate();
  const x = await get('/expenses');
  return { items: Array.isArray(x.items) ? x.items : [], months: x.months && typeof x.months === 'object' ? x.months : {} };
}
