/**
 * my AI 경비. 캘린더근태의 my 경비와 같은 서버 컬렉션(expenses)을 쓴다.
 * 결재 문자를 붙여 넣거나 '12/16 택시 12800'처럼 한 줄로 담고, 체크한 건만 그 달 내역으로 확정한다.
 * 이 브라우저에만 있던 내역은 처음 읽을 때 서버로 옮기고 지운다.
 */
import { del, patch, post } from '../core/api.js';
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

const SMS_AT = /(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s+\d{1,2}:\d{2}(?::\d{2})?/;
const SMS_NOISE = /[\d,]+\s*원|승인|취소|카드|누적|잔액|일시불|할부|Web발신|^\[|\*|^[\d\s,.:/()-]*$/;
/** 결제 문자에서 가맹점 이름: 시각 뒤 같은 줄 → 다음 줄 → 카드사·금액 줄이 아닌 첫 줄(은행마다 순서가 다르다). */
function shopOf(raw) {
  const lines = raw.split(/\n/).map(s => s.trim()).filter(Boolean);
  const at = lines.findIndex(l => SMS_AT.test(l));
  const clean = s => String(s || '').replace(/\s*(누적|잔액).*/, '').trim();
  const after = at >= 0 ? clean(lines[at].slice(lines[at].search(SMS_AT)).replace(SMS_AT, '')) : '';
  return [after, clean(lines[at + 1]), ...lines.slice(at + 1).map(clean), ...lines.slice(0, Math.max(0, at)).map(clean)]
    .find(s => s && !SMS_NOISE.test(s)) || '카드결제';
}

/** 말로 적은 한 줄을 'M/D 내용 금액원' 으로 맞춘다: 어제·오늘, 2만원, 끝의 '경비 담아줘'. */
function tidy(raw, base) {
  const ask = /\s*(?:경비(?:로|에)?\s*)?(?:담아|넣어|추가|등록|신청|청구)\s*(?:해)?\s*(?:줘|주세요|요|할게요?)?[.!]?$/;
  const back = { 오늘: 0, 어제: 1, 그저께: 2, 그제: 2 };
  let s = raw.replace(/^(오늘|어제|그저께|그제)\s+/, (_, w) => { const d = addDays(base, -back[w]); return `${+d.slice(5, 7)}/${+d.slice(8, 10)} `; });
  if (ask.test(s)) s = s.replace(ask, '');
  return s.replace(/(\d+(?:\.\d+)?)\s*만\s*(?:(\d)\s*천)?\s*원/, (_, m, c) => `${Math.round(m * 10000) + (c ? c * 1000 : 0)}원`).trim();
}

/** 결재 문자 또는 '날짜 내용 금액'. 한 줄 형식은 담기 대기 중이거나 금액에 '원'이 있을 때만. */
export function parse(text, base = today(), force = arm) {
  let raw = String(text || '').trim();
  if (!raw) return null;
  const year = base.slice(0, 4);
  const smsAmt = raw.match(/([\d,]{1,12})\s*원/);
  const smsDate = raw.match(/(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s+\d{1,2}:\d{2}/);
  if (smsAmt && smsDate && /승인|Web발신|일시불/.test(raw)) {
    const label = shopOf(raw);
    const date = ymd(year, smsDate[1], smsDate[2], base);
    const amt = num(smsAmt[1]);
    return date && amt ? { date, label: label.slice(0, 60), amt, receipt: '', ...(/취소/.test(raw.replace(label, '')) ? { cancelled: true } : {}) } : null;
  }
  raw = tidy(raw, base);
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\S(?:.*\S)?)\s+([\d,]{2,12})\s*원?$/);
  if (iso) {
    const date = ymd(iso[1], iso[2], iso[3], base);
    const amt = num(iso[5]);
    return date && amt ? { date, label: iso[4].slice(0, 80), amt, receipt: '' } : null;
  }
  const lined = raw.match(/^(\d{1,2})\s*[/.\-월]\s*(\d{1,2})일?\s+(\S(?:.*\S)?)\s+([\d,]{2,12})\s*원?$/);
  if (lined && (force || /원\s*$/.test(raw))) {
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

export function take(text, force = arm) {
  if (/고쳐|고치|수정|바꿔|변경|빼\s*(줘|주)|빼줘|지워|삭제|취소해/.test(String(text || ''))) { arm = false; return false; }   // 고치기·빼기 말은 새 경비로 담지 않는다
  const row = parse(text, today(), force);
  if (!row) { arm = false; return false; }
  arm = false;
  void (async () => {
    try {
      const line = `${md(row.date)} ${row.label} ${won(row.amt)}`;
      const bag = await loadBag();
      if (row.cancelled) {                    // 승인취소 문자는 지출이 아니다: 담지 않고, 담아 둔 원래 건이 있으면 빼도록 안내
        const old = bag.items.filter(it => it.label === row.label && it.amt === row.amt && it.date <= row.date).pop();
        M.bot(`승인취소 문자라 경비에 담지 않았습니다(${line}).` + (old ? ` 앞서 담은 ${md(old.date)} ${old.label} ${won(old.amt)}은 아래 목록에서 [빼기]를 눌러 주세요.` : ''));
        if (old) await showMonth(old.date);
        paint();
        return;
      }
      const r = await post('/expenses', row);
      if (r.dup) { M.card({ type: 'expdup', text: `${line}은 이미 담겨 있습니다.`, row, state: '' }); paint(); return; }
      const mon = monthOf(row.date), now_ = (await loadBag()).items.filter(it => (it.date || '').slice(0, 7) === mon);   // v5.7c 경비 구분 머리글 + 그달 건수·합계
      M.bot(`💰 **경비**\n- ${line}을 경비에 담았습니다.\n- ${+mon.slice(5)}월 담은 경비 ${now_.length}건 · 합계 ${won(now_.reduce((s, it) => s + Number(it.amt || 0), 0))}\n증빙은 선택입니다. 결재는 /경비 목록에서 올릴 건을 체크한 뒤 '경비 결재 올려 줘'라고 말해 주세요.`);
      await showMonth(row.date);
    } catch (e) { M.bot(e.message || '경비를 담지 못했습니다.'); paint(); }
  })();
  return true;
}

/** 같은 날 같은 금액의 두 번째 건: [한 건 더 담기] / [그대로 두기] */
export async function again(mid, what) {
  const m = M.find(mid);
  if (m?.card?.type !== 'expdup' || m.card.state) return;
  if (what !== 'add') { m.card.state = 'no'; M.save(); return; }
  m.card.state = 'add';                       // 먼저 잠가 두 번 눌러도 한 번만 담는다
  try {
    await post('/expenses', { ...m.card.row, again: true });
    M.save();
    await showMonth(m.card.row.date);
  } catch (e) { m.card.state = ''; M.save(); M.bot(e.message || '경비를 담지 못했습니다.'); }
}

/** 목록 카드의 [빼기] */
export async function remove(mid, id) {
  const m = M.find(mid);
  if (m?.card?.type !== 'explist' || !m.card.live) return;
  try {
    await del('/expenses/' + encodeURIComponent(id));
    m.card.items = m.card.items.filter(it => it.id !== id);
    M.save();
  } catch (e) { M.bot(e.message || '경비를 빼지 못했습니다.'); }
}

export function openList() {
  arm = false;
  void showMonth(today()).catch(e => { M.bot(e.message || '경비를 불러오지 못했습니다.'); paint(); });
}

export function toggle(mid, index) {
  const m = M.find(mid);
  const it = m?.card?.type === 'explist' && m.card.live && !m.card.state ? m.card.items?.[index] : null;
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

/** v5.4 채팅 '취소': 경비 목록 카드를 닫는다(확정하지 않음, 체크·[경비 내역으로 확정] 잠금) */
export function cancelList(mid) {
  const m = M.find(mid);
  if (m?.card?.type !== 'explist' || m.card.confirmed || m.card.state) return;
  m.card.state = 'cancel'; M.save();
  M.bot(`${+(m.card.month || monthOf(today())).slice(5)}월 경비 목록을 닫았습니다. 확정하지 않았습니다.`);
  paint();
}

export function confirm(mid) {
  const m = M.find(mid);
  if (m?.card?.type !== 'explist' || !m.card.live || m.card.confirmed || m.card.state) return;
  if (!(m.card.items || []).some(it => it.on)) { M.bot('체크한 건이 없습니다. 확정할 건을 먼저 체크해 주세요.'); paint(); return; }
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
