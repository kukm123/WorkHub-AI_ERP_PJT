/**
 * my AI 경비. 캘린더근태의 my 경비와 같은 서버 컬렉션(expenses)을 쓴다.
 * 결재 문자를 붙여 넣거나 '12/16 택시 12800'처럼 한 줄로 담고, 체크한 건만 그 달 내역으로 확정한다.
 * 이 브라우저에만 있던 내역은 처음 읽을 때 서버로 옮기고 지운다.
 */
import { patch, post } from '../core/api.js';
import { loadBag } from '../core/expenses.js';
import { addDays, dayOf, md } from '../core/dates.js';
import { nowIso } from '../core/clock.js';
import * as M from './messages.js';

let arm = false;
const paint = () => globalThis.dispatchEvent?.(new Event('wh:render'));

export { loadBag };
const won = n => Number(n || 0).toLocaleString('ko-KR') + '원';
const num = s => Number(String(s).replace(/[^0-9]/g, '')) || 0;
const today = () => dayOf(nowIso());

function ymd(year, mo, d, base) {
  const pad = n => String(n).padStart(2, '0');
  let iso = `${year}-${pad(mo)}-${pad(d)}`;
  const dt = new Date(Date.UTC(+year, +mo - 1, +d));
  if (dt.getUTCFullYear() !== +year || dt.getUTCMonth() !== +mo - 1 || dt.getUTCDate() !== +d) return '';
  if (iso > addDays(base, 31)) iso = `${+year - 1}-${pad(mo)}-${pad(d)}`;
  return iso;
}

/** 결재 문자 또는 '날짜 내용 금액'. 한 줄 형식은 담기 대기 중이거나 금액에 '원'이 있을 때만. */
export function parse(text, base = today()) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const year = base.slice(0, 4);
  const smsAmt = raw.match(/([\d,]{1,12})\s*원/);
  const smsDate = raw.match(/(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s+\d{1,2}:\d{2}/);
  if (smsAmt && smsDate && /승인|Web발신|일시불/.test(raw)) {
    const lines = raw.split(/\n/).map(s => s.trim()).filter(Boolean);
    const at = lines.findIndex(l => /\d{1,2}\s*[/.\-]\s*\d{1,2}\s+\d{1,2}:\d{2}/.test(l));
    let label = at >= 0 ? (lines[at + 1] || '') : '';
    label = label.replace(/\s*누적.*/, '').trim();
    if (!label || /원|승인/.test(label)) label = '카드결제';
    const date = ymd(year, smsDate[1], smsDate[2], base);
    const amt = num(smsAmt[1]);
    return date && amt ? { date, label: label.slice(0, 60), amt, receipt: '' } : null;
  }
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\S(?:.*\S)?)\s+([\d,]{2,12})\s*원?$/);
  if (iso) {
    const date = ymd(iso[1], iso[2], iso[3], base);
    const amt = num(iso[5]);
    return date && amt ? { date, label: iso[4].slice(0, 80), amt, receipt: '' } : null;
  }
  const lined = raw.match(/^(\d{1,2})\s*[/.\-월]\s*(\d{1,2})일?\s+(\S(?:.*\S)?)\s+([\d,]{2,12})\s*원?$/);
  if (lined && (arm || /원\s*$/.test(raw))) {
    const date = ymd(year, lined[1], lined[2], base);
    const amt = num(lined[4]);
    return date && amt ? { date, label: lined[3].slice(0, 80), amt, receipt: '' } : null;
  }
  return null;
}

function monthOf(day) { return (day || today()).slice(0, 7); }

export async function showMonth(day) {
  const m = monthOf(day);
  const bag = await loadBag();
  const items = bag.items.filter(it => (it.date || '').slice(0, 7) === m)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  M.card({
    type: 'explist', live: true, month: m, confirmed: !!bag.months[m],
    lead: `${+m.slice(5)}월에 모아 둔 경비입니다. 결산으로 넘길 건만 체크해 주세요.`,
    items: items.map(it => ({ id: it.id, date: it.date, label: it.label, amt: it.amt, on: !!it.on, receipt: it.receipt || '' })),
  });
  paint();
}

export function armAdd() {
  arm = true;
  M.bot('담을 경비를 보내 주세요. 결재 문자를 붙여 넣거나, 12/16 택시 12800 처럼 날짜·내용·금액을 한 줄로 적어도 됩니다. 영수증은 없어도 됩니다.');
}

export function take(text) {
  const row = parse(text);
  if (!row) { arm = false; return false; }
  arm = false;
  void (async () => {
    try {
      const bag = await loadBag();
      const dup = bag.items.some(it => it.date === row.date && it.label === row.label && it.amt === row.amt);
      if (!dup) await post('/expenses', row);
      M.bot(dup
        ? `${md(row.date)} ${row.label} ${won(row.amt)}은 이미 담겨 있습니다.`
        : `${md(row.date)} ${row.label} ${won(row.amt)}을 경비에 담았습니다. 증빙은 선택입니다.`);
      await showMonth(row.date);
    } catch (e) { M.bot(e.message || '경비를 담지 못했습니다.'); paint(); }
  })();
  return true;
}

export function openList() {
  arm = false;
  void showMonth(today()).catch(e => { M.bot(e.message || '경비를 불러오지 못했습니다.'); paint(); });
}

export function toggle(mid, index) {
  const m = M.find(mid);
  const it = m?.card?.type === 'explist' && m.card.live ? m.card.items?.[index] : null;
  if (!it?.id) return;
  const on = !it.on;
  it.on = on;
  M.save();
  void patch('/expenses/' + encodeURIComponent(it.id), { on }).catch(e => {
    it.on = !on;
    M.save();
    M.bot(e.message || '체크를 저장하지 못했습니다.');
    paint();
  });
}

export function confirm(mid) {
  const m = M.find(mid);
  if (m?.card?.type !== 'explist' || !m.card.live || m.card.confirmed) return;
  const month = m.card.month || monthOf(today());
  void (async () => {
    try {
      await post('/expenses/months', { month });
      m.card.confirmed = true;
      M.save();
      const picked = (m.card.items || []).filter(it => it.on);
      const sum = picked.reduce((s, it) => s + Number(it.amt || 0), 0);
      M.bot(`체크한 ${picked.length}건, ${won(sum)}을 ${+month.slice(5)}월 경비 내역으로 확정했습니다. 캘린더근태의 my 경비에도 같은 내역이 보입니다. 체크를 바꾸면 내역이 같이 수정됩니다.`);
      paint();
    } catch (e) { M.bot(e.message || '경비 확정을 저장하지 못했습니다.'); paint(); }
  })();
}
