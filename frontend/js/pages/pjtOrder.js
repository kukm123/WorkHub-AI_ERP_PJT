/**
 * PJT 발주 양식(v4.78): '/발주 개발서버 1 50000000' 을 직접 치지 않고 고르고 입력한다.
 *  /발주 · [발주] 버튼 → 양식: 품목(구매 계획 드롭다운 또는 직접 입력) · 예산 항목 · 수량 · 단가
 *  → 금액과 '사용 가능 예산(잔여 − 승인 대기 발주)'을 입력하는 대로 바로 계산해 보여 준다(넘으면 확인 불가)
 *  → [확인] 하면 방에 발주서 카드가 올라오고, 이 PJT 의 PM 이 [승인]하면 예산에서 차감된다(서버 order_service).
 * 금액은 숫자 외에 '4000만', '1.5억', '6,500,000' 처럼 써도 된다.
 * 구현 시점: v4.78
 */
import { esc } from '../core/util.js';
import { commaInput, won } from '../modal/approval-doc.js';

let f = null;        // { plan, item, cat, qty, price(text) } — 열려 있으면 양식 표시


/** '4000만', '1.5억', '6,500,000원' → 원 단위 정수(읽지 못하면 0) */
export function parseWon(v) {
  const s = String(v || '').replace(/[,\s원]/g, '');
  if (!s) return 0;
  let total = 0, rest = s;
  const eok = rest.match(/^([\d.]+)억/);
  if (eok) { total += parseFloat(eok[1]) * 1e8; rest = rest.slice(eok[0].length); }
  const man = rest.match(/^([\d.]+)만/);
  if (man) { total += parseFloat(man[1]) * 1e4; rest = rest.slice(man[0].length); }
  if (rest) { if (!/^\d+(\.\d+)?$/.test(rest)) return 0; total += parseFloat(rest); }
  return Number.isFinite(total) ? Math.round(total) : 0;
}

export const isOpen = () => !!f;
export function close() { f = null; }

/** 구매 계획 중 아직 발주하지 않았거나 요청 중인 품목(드롭다운) */
const plans = d => (d.purchases?.rows || []).filter(x => x.status !== '입고 완료');
/** 발주에 쓸 수 있는 예산 항목(인건비 제외, 배정액 있는 것) */
const cats = d => (d.budget || []).filter(b => b.k !== 'labor' && b.alloc > 0);

export function open(d, text = '') {
  const first = cats(d).find(b => b.k === 'mat') || cats(d)[0];
  f = { plan: '', item: text.trim().slice(0, 60), cat: first?.k || 'mat', qty: '1', price: '' };
}

/** 예산 상황: 잔여(승인된 차감 반영) − 같은 항목의 승인 대기 발주 = 지금 쓸 수 있는 금액 */
function room(d) {
  const b = (d.budget || []).find(x => x.k === f.cat) || { name: '', left: 0, alloc: 0 };
  const pending = (d.orders || []).filter(o => o.status === '요청' && o.cat === f.cat).reduce((s, o) => s + o.amount, 0);
  const qty = Math.max(0, parseInt(f.qty, 10) || 0), price = parseWon(f.price), amount = qty * price;
  const usable = b.left - pending;
  return { b, pending, qty, price, amount, usable, after: usable - amount };
}

function summary(d) {
  const r = room(d);
  const over = r.amount > 0 && r.after < 0;
  return `<div class="po-sum ${over ? 'bad' : ''}">
    <div class="row" style="justify-content:space-between"><span class="small muted">발주 금액</span><b class="num">${r.amount ? won(r.amount) : '-'}</b></div>
    <div class="row small" style="justify-content:space-between"><span class="muted">${esc(r.b.name)} 사용 가능</span><span class="num">${won(r.usable)}</span></div>
    ${r.pending ? `<div class="small muted">잔여 ${won(r.b.left)} − 승인 대기 발주 ${won(r.pending)}</div>` : ''}
    <div class="row small" style="justify-content:space-between"><span class="muted">이 발주 후</span><b class="num" style="color:var(--${over ? 'bad' : 'ok'})">${r.amount ? won(r.after) : '-'}</b></div>
    ${over ? '<div class="small" style="color:var(--bad)">사용 가능 예산을 넘습니다. 금액을 줄이거나 PM과 예산을 조정하세요.</div>' : ''}</div>`;
}

export function html(d) {
  if (!f) return '';
  const ps = plans(d), cs = cats(d), r = room(d);
  const ok = (f.plan || f.item.trim()) && r.qty >= 1 && r.price >= 1 && r.after >= 0;
  // v5.6e 모달: 채팅 입력칸 위에 끼우지 않고 화면 위에 띄운다(같은 입력칸 id, Esc·✕·취소로 닫기)
  return `<div class="dlg-back po-back" role="presentation"><div class="po-form card po-modal" role="dialog" aria-modal="true" aria-label="발주 요청 양식">
    <div class="row" style="justify-content:space-between"><b>🧾 발주 요청</b><button class="btn tiny" data-act="po-close" data-esc="1" aria-label="발주 양식 닫기">✕</button></div>
    <label class="lbl" for="po-plan">품목</label>
    <select id="po-plan" class="sel"><option value="">직접 입력</option>${ps.map(x => `<option value="${esc(x.id)}" ${f.plan === x.id ? 'selected' : ''}>${esc(x.item)} · ${x.qty}개 × ${won(x.price)} (${esc(x.status)})</option>`).join('')}</select>
    ${f.plan ? '' : `<input id="po-item" class="fld mt" maxlength="60" placeholder="품목 이름 (예: 개발 서버)" value="${esc(f.item)}">`}
    <div class="po-grid mt">
      <div><label class="lbl" for="po-cat">예산 항목</label><select id="po-cat" class="sel" ${f.plan ? 'disabled' : ''}>${cs.map(b => `<option value="${b.k}" ${f.cat === b.k ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></div>
      <div><label class="lbl" for="po-qty">수량</label><input id="po-qty" class="fld" type="number" min="1" inputmode="numeric" value="${esc(f.qty)}"></div>
      <div><label class="lbl" for="po-price">단가(원)</label><input id="po-price" class="fld" inputmode="numeric" placeholder="예: 6,500,000 · 4000만" value="${esc(f.price)}"></div>
    </div>
    <div id="po-sum">${summary(d)}</div>
    <div class="row mt" style="justify-content:flex-end"><button class="btn" data-act="po-close">취소</button><button class="btn btn-p" id="po-ok" data-act="po-submit" ${ok ? '' : 'disabled'}>확인 · 발주서 올리기</button></div>
    <div class="small muted mt">확인하면 이 방에 발주서가 올라가고, PM이 승인하면 예산에서 차감됩니다.</div></div></div>`;
}

/** 입력할 때마다: 다시 그리지 않고(포커스 유지) 금액·예산 칸과 확인 버튼만 바꾼다. */
export function input(el, d) {
  if (!f) return false;
  const k = { 'po-item': 'item', 'po-qty': 'qty', 'po-price': 'price' }[el.id];
  if (!k) return false;
  if (k === 'price' && /^[\d,\s]*$/.test(el.value)) commaInput(el);      // v5.6 숫자만 적으면 입력칸에도 쉼표('4000만' 같은 글은 그대로)
  f[k] = el.value;
  const s = document.getElementById('po-sum'), b = document.getElementById('po-ok');
  if (s) s.innerHTML = summary(d);
  const r = room(d);
  if (b) b.disabled = !((f.plan || f.item.trim()) && r.qty >= 1 && r.price >= 1 && r.after >= 0);
  return true;
}

/** 드롭다운: 구매 계획을 고르면 품목·예산 항목·수량·단가를 계획 값으로 채운다(바꿀 수 있음). 다시 그려야 함 → true */
export function change(el, d) {
  if (!f) return false;
  if (el.id === 'po-plan') {
    f.plan = el.value;
    const p = plans(d).find(x => x.id === f.plan);
    if (p) Object.assign(f, { item: p.item, cat: p.cat || 'mat', qty: String(p.qty), price: Number(p.price).toLocaleString('ko-KR') });
    return true;
  }
  if (el.id === 'po-cat') { f.cat = el.value; return true; }
  return false;
}

/** 서버로 보낼 값. 문제가 있으면 { error } */
export function payload(d, th) {
  if (!f) return { error: '발주 양식이 닫혀 있습니다.' };
  const r = room(d);
  if (!f.plan && !f.item.trim()) return { error: '품목을 고르거나 입력하세요.' };
  if (r.qty < 1 || r.price < 1) return { error: '수량과 단가를 확인하세요.' };
  if (r.after < 0) return { error: '사용 가능 예산을 넘습니다.' };
  return { item: f.plan ? '' : f.item.trim(), plan: f.plan || null, cat: f.cat, qty: r.qty, price: r.price, th };
}
