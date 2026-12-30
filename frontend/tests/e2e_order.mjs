// PJT 발주 양식(v4.78) 브라우저 E2E (실제 Edge/Chrome, 의존 패키지 없음, Node 22+).
// 사용: 새 데이터 + ANTHROPIC_API_KEY= + DEV_CLOCK=2026-11-27T09:00:00+09:00 로 서버를 띄운 뒤
//   node frontend/tests/e2e_pjt.mjs http://localhost:8000/ [스크린샷폴더]   (브라우저 경로 EDGE_PATH)
// 서버 데이터를 바꾸므로(결의 승인·완료 처리) 끝나면 데이터를 초기화한다.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9351', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9351/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pend = {}; const errors = []; const dialogs = [];
ws.addEventListener('message', m => {
  const d = JSON.parse(m.data);
  if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; }
  if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  if (d.method === 'Page.javascriptDialogOpening') { dialogs.push(d.params.message); send('Page.handleJavaScriptDialog', { accept: true }); }
});
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
const text = () => ev('document.body.innerText');
const click = async sel => { const ok = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`); if (!ok) throw new Error('없음: ' + sel); await sleep(800); };

const clickIf = async sel => { if (await ev(`!!document.querySelector(${JSON.stringify(sel)})`)) await click(sel); };
// 설정 > 관리: 묶음(adm-grp) → 묶음 안 화면(adm-tab). 묶음에 화면이 하나면 화면 탭은 없다
const admTab = async id => { await click(`[data-act="adm-grp"][data-leaves~="${id}"]`); await clickIf(`[data-act="adm-tab"][data-id="${id}"]`); };
const setv = async (sel, v, evn = 'input') => { await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); e.focus(); if(e.type==='checkbox') e.checked=${JSON.stringify(v)}; else e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event(${JSON.stringify(evn)},{bubbles:true}));})()`); await sleep(350); };
const say = async v => { await setv('#pjt-inp', v); await ev(`document.getElementById('pjt-inp').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`); await sleep(1000); };
const toastT = () => ev(`document.getElementById('toast').textContent`);
const login = async uid => { if (await ev(`!!document.querySelector('[data-act="logout"]')`)) await click('[data-act="logout"]'); await click(`[data-act="login"][data-uid="${uid}"]`); };
async function shot(name, w = 1400) {
  if (!SHOTS) return;
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: w < 600 });
  await sleep(300);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOTS, `${name}-${w}.png`), Buffer.from(r.result.data, 'base64'));
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
}
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };

await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: URL_ }); await sleep(1500);
await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);

// ---------- 발주 양식 ----------
await login('u_me');
await click('[data-act="page"][data-id="pjt"]');
await click('[data-act="pjt-open"][data-id="p_demo1"]');
await click('[data-act="pjt-pick"][data-cmd="/발주"]');
ok(await ev(`!!document.querySelector('.po-form')`), '[발주] 버튼 → 발주 양식이 열림(직접 타이핑 없음)');
const md = await ev(`(()=>{const b=document.querySelector('.po-back'), f=document.querySelector('.po-modal'); if(!b||!f) return null; const r=b.getBoundingClientRect(), q=f.getBoundingClientRect(); return {fixed: getComputedStyle(b).position==='fixed', cover: r.left<=0 && r.top<=0 && r.right>=innerWidth-1 && r.bottom>=innerHeight-1, inView: q.top>=0 && q.bottom<=innerHeight+1, dlg: f.getAttribute('role')==='dialog' && f.getAttribute('aria-modal')==='true', notInChat: !f.closest('#pjt-chat')};})()`);
ok(md && md.fixed && md.cover && md.inView && md.dlg && md.notInChat, `v5.6e 발주 양식은 화면 위 모달(뒤를 덮고 양식 전체가 화면 안) (${JSON.stringify(md)})`);
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(600);
ok(!(await ev(`!!document.querySelector('.po-form')`)), 'Esc → 발주 모달 닫힘');
await click('[data-act="pjt-pick"][data-cmd="/발주"]');
ok(await ev(`document.getElementById('po-ok').disabled`), '빈 양식에서는 확인 버튼 잠김');
const opts = await ev(`[...document.querySelectorAll('#po-plan option')].map(o=>o.textContent)`);
ok(opts[0] === '직접 입력' && opts.length >= 1, '품목 드롭다운: 직접 입력 + 구매 계획 ' + (opts.length - 1) + '개');
await setv('#po-item', '테스트 장비');
await setv('#po-qty', '2');
await setv('#po-price', '300만');
let s = await ev(`document.getElementById('po-sum').innerText`);
ok(s.includes('6,000,000원') && s.includes('사용 가능') && s.includes('이 발주 후'), '입력하는 대로 금액·사용 가능 예산·발주 후 잔액 표시: ' + s.replace(/\s+/g, ' '));
ok(!(await ev(`document.getElementById('po-ok').disabled`)), '값이 맞으면 확인 버튼 열림');
ok((await ev(`document.activeElement?.id`)) === 'po-price', '입력 중 포커스 유지(다시 그리지 않음)');
await setv('#po-price', '999억');
s = await ev(`document.getElementById('po-sum').innerText`);
ok(s.includes('넘습니다') && (await ev(`document.getElementById('po-ok').disabled`)), '사용 가능 예산을 넘으면 경고 + 확인 잠김');
await setv('#po-price', '300만');
await shot('po-form', 420);
await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 800, deviceScaleFactor: 1, mobile: true }); await sleep(500);
const mm = await ev(`(()=>{const f=document.querySelector('.po-modal').getBoundingClientRect(); return {w: Math.round(f.width), bottom: Math.round(innerHeight - f.bottom), top: Math.round(f.top)};})()`);
ok(mm.w >= 370 && mm.bottom <= 1 && mm.top >= 0, `375px: 발주 모달이 아래에서 올라온 시트(폭 전체, 화면 안) (${JSON.stringify(mm)})`);
if (SHOTS) { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SHOTS, 'po-modal-375.png'), Buffer.from(r.result.data, 'base64')); }
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(400);
await click('#po-ok');
let t = await text();
ok(!(await ev(`!!document.querySelector('.po-form')`)) && t.includes('발주서') && t.includes('테스트 장비') && t.includes('6,000,000원'), '확인 → 양식 닫히고 방에 발주서 카드');
ok(await ev(`!!document.querySelector('[data-act="pjt-ord"][data-do="approve"]')`), 'PM 에게 [승인 · 예산 차감] 버튼');
await shot('po-card', 420);
await say('/발주 서버/장비비/4000만원');
ok((await ev(`document.getElementById('po-item')?.value`)) === '서버 장비비', '직접 친 /발주 도 양식으로(품목 글자만 채움, 금액은 다시 확인)');
await click('[data-act="po-close"]');
const ids = await ev(`[...document.querySelectorAll('[data-act="pjt-ord"][data-do="approve"]')].map(b=>b.dataset.id)`);
await click(`[data-act="pjt-ord"][data-do="approve"][data-id="${ids.at(-1)}"]`);
t = await text();
ok(t.includes('PM 승인') && t.includes('발주 승인 · 테스트 장비'), 'PM 승인 → 발주서에 승인자 표시 + 예산 차감 안내');
ok(errors.length === 0, '스크립트 오류 없음 ' + errors.join(' / '));
ws.close(); proc.kill();
console.log(`${n}개 확인`);
