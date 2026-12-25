/**
 * my AI 재고. 조회·입고·불출·등록은 서버 원장을 그대로 쓴다.
 * 바코드는 회사 안에서 하나이고, 비슷한 이름은 등록 전에 확인한다.
 */
import { get, post } from '../core/api.js';
import { esc } from '../core/util.js';
import { toast } from '../core/toast.js';
import * as M from './messages.js';

const KIND = { in: '입고', out: '불출', reg: '등록' };
let cam = null;

const line = r => `${r.name} ${r.qty}${r.unit}${r.low ? ' · 안전재고 미달' : ''} · ${r.barcodes[0] || ''}`;

export async function lookup(q) {
  const query = String(q || '').trim();
  try {
    if (!query) {
      const d = await get('/stock');
      if (!d.rows?.length) return M.bot('등록된 재고가 없습니다. [등록]에서 바코드를 먼저 넣으세요.');
      const lines = d.rows.slice(0, 12).map(line);
      return M.bot(`재고 ${d.count}종입니다. 안전재고 미달 ${d.low}종.\n${lines.join('\n')}${d.rows.length > 12 ? `\n외 ${d.rows.length - 12}종` : ''}`);
    }
    const d = await get('/stock/lookup?q=' + encodeURIComponent(query));
    if (d.item) return M.bot(`${d.item.name}은 ${d.item.qty}${d.item.unit}입니다.${d.item.low ? ' 안전재고보다 적습니다.' : ''} 바코드 ${d.item.barcodes.join(', ')}.`);
    if (d.similar?.length) return M.bot(`'${query}'와 같은 품목은 없습니다. 비슷한 품목: ${d.similar.map(s => `${s.name} ${s.qty}${s.unit}`).join(', ')}.`);
    return M.bot(`'${query}' 재고가 없습니다. 바코드로 먼저 등록하세요.`);
  } catch (e) {
    if (e.status === 401) throw e;
    return M.bot('재고를 불러오지 못했습니다. ' + (e.message || ''));
  }
}

export function openMove(kind, prefill = {}) {
  M.card({ type: 'stock', mode: kind === 'out' ? 'out' : 'in', state: '', confirm: false,
    form: { barcode: prefill.barcode || '', name: prefill.name || '', qty: String(prefill.qty || '1'), unit: '개', safety: '0' },
    note: '', choices: [] });
}

export function openReg(prefill = {}) {
  M.card({ type: 'stock', mode: 'reg', state: '', confirm: false,
    form: { barcode: prefill.barcode || '', name: prefill.name || '', qty: '1', unit: prefill.unit || '개', safety: '0' },
    note: '바코드를 등록해야 품목이 생깁니다. 같은 바코드나 비슷한 이름은 새로 만들지 않고 확인합니다.', choices: [] });
}

function read(mid, card) {
  const v = k => document.querySelector(`[data-st="${CSS.escape(mid)}"][data-f="${k}"]`)?.value ?? card.form?.[k] ?? '';
  return { barcode: v('barcode').trim(), name: v('name').trim(), qty: v('qty').trim(), unit: v('unit').trim(), safety: v('safety').trim() };
}

function fail(e) {
  if (e.status === 401) throw e;
  M.bot(e.message || '재고를 처리하지 못했습니다.');
}

export async function act(mid, what, id) {
  const m = M.find(mid);
  if (!m || m.card?.type !== 'stock' || m.card.state === 'done' || m.card.state === 'cancel') return;
  if (what === 'cancel') { stopCam(); m.card.state = 'cancel'; M.save(); return; }
  if (what === 'scan') { m.card.scanning = true; M.save(); return; }
  if (what === 'stop') { stopCam(); m.card.scanning = false; M.save(); return; }
  const form = read(mid, m.card);
  m.card.form = { ...m.card.form, ...form };
  if (what === 'as-in') {
    m.card.mode = 'in';
    m.card.note = '등록된 품목으로 입고합니다. 수량을 확인하고 [입력]을 누르세요.';
    m.card.choices = [];
    M.save();
    return;
  }
  if (what === 'attach') {
    try {
      const item = await post('/stock/items', { mode: 'attach', item_id: id, barcode: form.barcode, name: form.name || '-' });
      m.card.state = 'done';
      m.card.scanning = false;
      stopCam();
      M.save();
      M.bot(`${item.name}에 바코드 ${item.barcodes.at(-1)}를 추가했습니다. 현재 ${item.qty}${item.unit}입니다.`);
    } catch (e) { fail(e); }
    return;
  }
  if (what === 'force') m.card.confirm = true;
  if (what !== 'run' && what !== 'force') return;
  if (m.card.state === 'saving') return;
  m.card.state = 'saving';
  try {
    if (m.card.mode === 'reg') await submitReg(m, form);
    else await submitMove(m, form);
  } catch (e) {
    if (m.card.state === 'saving') m.card.state = '';
    fail(e);
  }
}

async function submitReg(m, form) {
  if (!form.barcode || !form.name) { m.card.state = ''; return M.bot('바코드와 품목 이름을 입력하세요.'); }
  const byCode = await get('/stock/lookup?q=' + encodeURIComponent(form.barcode));
  if (byCode.item) {
    m.card.state = '';
    m.card.note = `이 바코드는 이미 ${byCode.item.name} (${byCode.item.qty}${byCode.item.unit})입니다.`;
    m.card.choices = [{ do: 'as-in', id: byCode.item.id, label: '이 품목으로 입고' }];
    M.save();
    return;
  }
  const byName = await get('/stock/lookup?q=' + encodeURIComponent(form.name));
  if (byName.item && !m.card.confirm) {
    m.card.state = '';
    m.card.note = `같은 이름의 품목 ${byName.item.name}이 있습니다. 바코드를 그 품목에 추가하세요.`;
    m.card.choices = [{ do: 'attach', id: byName.item.id, label: `${byName.item.name}에 바코드 추가` }];
    M.save();
    return;
  }
  if (byName.similar?.length && !m.card.confirm) {
    m.card.state = '';
    m.card.note = '비슷한 품목이 있습니다. 같은 품목이면 바코드를 추가하고, 다른 품목이면 신규로 등록하세요.';
    m.card.choices = byName.similar.map(s => ({ do: 'attach', id: s.id, label: `${s.name}에 바코드 추가` }));
    m.card.choices.push({ do: 'force', id: '', label: '다른 품목으로 등록' });
    M.save();
    return;
  }
  const item = await post('/stock/items', { mode: 'new', barcode: form.barcode, name: form.name, unit: form.unit || '개', safety: form.safety || 0, confirm: !!m.card.confirm });
  m.card.state = 'done';
  m.card.scanning = false;
  stopCam();
  M.save();
  M.bot(`${item.name}을 등록했습니다. 바코드 ${item.barcodes.join(', ')}. 현재 ${item.qty}${item.unit}입니다.`);
}

async function submitMove(m, form) {
  const qty = Number(form.qty);
  if (!form.barcode && !form.name) { m.card.state = ''; return M.bot('바코드나 등록된 품목 이름을 입력하세요.'); }
  if (!qty || qty < 1) { m.card.state = ''; return M.bot('수량은 1 이상으로 입력하세요.'); }
  const item = await post('/stock/moves', { kind: m.card.mode, qty, barcode: form.barcode, name: form.name });
  m.card.state = 'done';
  m.card.scanning = false;
  stopCam();
  M.save();
  M.bot(`${item.name} ${KIND[m.card.mode]} ${qty}${item.unit}을 반영했습니다. 현재 ${item.qty}${item.unit}입니다.${item.low ? ' 안전재고보다 적습니다.' : ''}`);
}

export function cardHtml(m) {
  const c = m.card;
  const f = c.form || {};
  const fid = k => `st-${m.id}-${k}`;
  const field = (k, label, inner) => `<div class="en-f"><label class="lbl" for="${fid(k)}">${label}</label>${inner}</div>`;
  const text = (k, label, v, attrs = '') => field(k, label, `<input id="${fid(k)}" class="fld" data-st="${esc(m.id)}" data-f="${k}" value="${esc(v || '')}" ${attrs}>`);
  const lock = c.state === 'done' || c.state === 'cancel' || c.state === 'saving';
  const dis = m.demo ? 'disabled' : '';
  const body = lock ? '' : `<div class="en-grid">
      ${text('barcode', '바코드', f.barcode, `autocomplete="off" ${dis}`)}
      ${c.mode === 'reg' ? text('name', '품목 이름', f.name, dis) : text('name', '품목 이름 (바코드가 있으면 생략)', f.name, dis)}
      ${c.mode === 'reg' ? '' : text('qty', '수량', f.qty, `inputmode="numeric" ${dis}`)}
      ${c.mode === 'reg' ? text('unit', '단위', f.unit, dis) + text('safety', '안전재고', f.safety, `inputmode="numeric" ${dis}`) : ''}
    </div>
    <div class="row mt">${c.scanning ? `<button type="button" class="btn" data-act="stk-do" data-do="stop" data-mid="${esc(m.id)}" ${dis}>스캔 닫기</button>` : `<button type="button" class="btn" data-act="stk-do" data-do="scan" data-mid="${esc(m.id)}" ${dis}>카메라로 스캔</button>`}</div>
    ${c.scanning && !m.demo ? `<div class="mt" data-st-cam="${esc(m.id)}" style="max-width:16rem"></div>` : ''}
    ${c.note ? `<div class="small mt">${esc(c.note)}</div>` : ''}
    ${c.choices?.length ? `<div class="row mt" style="flex-wrap:wrap">${c.choices.map(x => `<button type="button" class="btn" data-act="stk-do" data-do="${esc(x.do)}" data-id="${esc(x.id || '')}" data-mid="${esc(m.id)}" ${dis}>${esc(x.label)}</button>`).join('')}</div>` : ''}`;
  const foot = c.state === 'done' ? '' : c.state === 'cancel' ? '<div class="mt"><span class="chip">취소함</span></div>'
    : c.state === 'saving' ? '<div class="small mt">반영하는 중…</div>'
    : `<div class="row mt"><button type="button" class="btn btn-p" data-act="stk-do" data-do="run" data-mid="${esc(m.id)}" ${dis}>입력</button><button type="button" class="btn" data-act="stk-do" data-do="cancel" data-mid="${esc(m.id)}" ${dis}>취소</button></div>`;
  return `<div class="card" style="width:min(34rem,100%)"><div class="card-k">재고 · ${KIND[c.mode] || ''}${lock ? '' : ' · 아직 반영되지 않았습니다'}</div>${body}${foot}</div>`;
}

function stopCam() {
  if (!cam) return;
  cam.stream?.getTracks().forEach(t => t.stop());
  if (cam.timer) cancelAnimationFrame(cam.timer);
  cam = null;
}

/** 스캔을 연 카드가 화면에 있으면 카메라로 1D·QR을 읽어 바코드 칸에 넣는다. */
export function mountScan() {
  const box = document.querySelector('[data-st-cam]');
  if (!box) { stopCam(); return; }
  const mid = box.dataset.stCam;
  if (cam?.mid === mid && box.querySelector('video')) return;
  stopCam();
  if (!globalThis.BarcodeDetector || !navigator.mediaDevices?.getUserMedia) {
    box.innerHTML = '<div class="small muted">이 브라우저는 카메라 스캔을 지원하지 않습니다. 스캐너로 찍거나 코드를 입력하세요.</div>';
    return;
  }
  const mine = { mid, stream: null, timer: 0 };
  cam = mine;
  (async () => {
    try {
      const formats = (await BarcodeDetector.getSupportedFormats?.()) || ['qr_code', 'code_128', 'ean_13', 'code_39'];
      const det = new BarcodeDetector({ formats });
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      if (cam !== mine) { stream.getTracks().forEach(t => t.stop()); return; }
      mine.stream = stream;
      const video = document.createElement('video');
      video.setAttribute('playsinline', '');
      video.muted = true;
      video.style.width = '100%';
      box.appendChild(video);
      video.srcObject = stream;
      await video.play();
      const tick = async () => {
        if (cam !== mine) return;
        try {
          const codes = await det.detect(video);
          const value = codes[0]?.rawValue?.trim();
          if (value) {
            const input = document.querySelector(`[data-st="${CSS.escape(mid)}"][data-f="barcode"]`);
            if (input) input.value = value;
            stopCam();
            box.replaceChildren();
            const note = document.createElement('div');
            note.className = 'small muted';
            note.textContent = '읽었습니다. 내용을 확인하고 [입력]을 누르세요.';
            box.appendChild(note);
            return;
          }
        } catch { /* 다음 프레임에서 다시 읽는다 */ }
        if (cam === mine) mine.timer = requestAnimationFrame(() => { tick(); });
      };
      tick();
    } catch {
      if (cam === mine) {
        stopCam();
        box.innerHTML = '<div class="small muted">카메라를 열지 못했습니다. 스캐너로 찍거나 코드를 입력하세요.</div>';
      }
    }
  })();
}

/** 채팅 문장이 재고 조회·등록·입고·불출이면 처리하고 true. v5.0: AI 를 쓸 수 없을 때만 불린다(commands.localRule).
 *  끝의 '알려줘'·'보여줘'·'좀'·'주세요' 같은 말은 떼고 본다("재고 현황 알려줘" = "재고 현황"). */
const TAIL = /(을|를|좀|은|는)?(알려|보여|조회해|확인해)?(줘|줄래|주세요|주실래요|봐|줘요)?[.?!~]*$/;
export async function fromText(raw) {
  const t = String(raw || '').trim();
  const sp = t.replace(/\s+/g, '').replace(TAIL, '').replace(/좀$/, '');
  if (!sp || sp.length > 100 || t.startsWith('/')) return false;
  if (/^(재고현황|재고조회|재고보여|재고알려|현재재고|전체재고|재고)$/.test(sp)) { await lookup(); return true; }
  if (/^재고(등록|추가)$/.test(sp)) { openReg(); return true; }
  if (/^재고(입고|불출|출고)$/.test(sp)) { openMove(/입고/.test(sp) ? 'in' : 'out'); return true; }
  const named = sp.match(/^(.+?)재고(현황|조회|몇개|몇|있어|남았|보여|알려)?$/);
  if (named && named[1] && !/프로젝트|PJT|발주|모듈/.test(named[1])) { await lookup(named[1]); return true; }
  if (/재고/.test(sp) && /입고|불출|출고/.test(sp)) {
    const kind = /입고/.test(sp) ? 'in' : 'out';
    const num = t.match(/(\d+)/);
    const name = t.replace(/재고|입고|불출|출고|해\s*줘|해\s*주세요|부탁|개|대|롤|박스/g, ' ').replace(/\d+/g, ' ').replace(/\s+/g, ' ').trim();
    openMove(kind, { name, qty: num ? num[1] : '1' });
    return true;
  }
  if (/재고/.test(sp) && /등록/.test(sp)) {
    const name = t.replace(/재고|등록|해\s*줘|해\s*주세요/g, ' ').replace(/\s+/g, ' ').trim();
    openReg({ name });
    return true;
  }
  return false;
}
