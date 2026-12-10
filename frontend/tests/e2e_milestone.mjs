// PJT 마일스톤(v4.81) 브라우저 E2E (실제 Edge/Chrome, 의존 패키지 없음, Node 22+).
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
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9354', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9354/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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

await login('u_me');
await click('[data-act="page"][data-id="pjt"]');
await click('[data-act="pjt-open"][data-id="p_demo1"]');
await clickIf('[data-act="pd-close"][data-esc]');
// 발주 → 승인 → 입고: 결과 줄이 가운데가 아니라 그 발주서 카드 안 '진행 기록'에
await click('[data-act="pjt-pick"][data-cmd="/발주"]');
await setv('#po-item', '개발 서버1'); await setv('#po-qty', '1'); await setv('#po-price', '3500만'); await click('#po-ok');
const oid = await ev(`[...document.querySelectorAll('[data-act="pjt-ord"][data-do="approve"]')].at(-1).dataset.id`);
await click(`[data-act="pjt-ord"][data-do="approve"][data-id="${oid}"]`);
await click(`[data-act="pjt-ord"][data-do="receive"][data-id="${oid}"]`);
const inCard = await ev(`document.querySelector('[data-card="order:${oid}"] .ms-list')?.innerText.replace(/\s+/g,' ') || ''`);
ok(inCard.includes('발주 승인 · 개발 서버1') && inCard.includes('예산 경고') && inCard.includes('입고 완료'), '발주서 카드 안 진행 기록: ' + inCard);
const loose = await ev(`[...document.querySelectorAll('#pjt-chat .sys')].map(x=>x.innerText).filter(t=>t.includes('개발 서버1')).length`);
ok(loose === 0, '같은 내용이 가운데 줄로 따로 뜨지 않음');
ok((await ev(`[...document.querySelectorAll('#pjt-chat .sys')].map(x=>x.innerText)`)).some(t => t.includes('인건비 소진율 82%')), '카드가 없는 기록(시드의 인건비 경고)은 예전처럼 가운데 줄');
await ev(`document.querySelector('[data-card="order:${oid}"]').scrollIntoView({block:'center'})`);
await shot('ms-card', 1400); await shot('ms-card', 390);
// 할일 상태도 카드 안으로
await say('/할일 마일스톤 확인');
await click('[data-act="pjt-task"][data-to="doing"]');
ok((await ev(`[...document.querySelectorAll('[data-card^="task:"] .ms-list')].map(x=>x.innerText).join('|')`)).includes('할일 → 진행중'), '할일 상태 변경도 할일 카드 안에');
// 마일스톤 모달
await click('[data-act="pjt-ms"]');
let t = await ev(`document.querySelector('.demo-view')?.innerText || ''`);
ok(t.includes('마일스톤 기록') && t.includes('발주 승인 · 개발 서버1') && t.includes('인건비 소진율 82%'), '[마일스톤] → 기록 모달(목록)');
const order = await ev(`[...document.querySelectorAll('.ms-row')].map(x=>x.querySelector('.small').innerText)`);
ok(order[0].includes('할일 → 진행중'), '최신 기록이 위: ' + order.slice(0, 3).join(' / '));
await shot('ms-modal', 1400); await shot('ms-modal', 390);
await click('[data-act="pjt-ms-f"][data-id="order"]');
const fo = await ev(`[...document.querySelectorAll('.ms-row')].map(x=>x.innerText)`);
ok(fo.length >= 3 && fo.every(x => /발주|예산|입고/.test(x)), '분류(발주·예산)만 보기: ' + fo.length + '건');
await click('[data-act="pjt-ms-go"]');
await sleep(400);
ok(!(await ev(`!!document.querySelector('.demo-view')`)) && await ev(`!!document.querySelector('.ms-hit')`), '[카드 보기] → 모달 닫고 그 카드로 이동·강조');
await click('[data-act="pjt-ms"]');
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(500);
ok(!(await ev(`!!document.querySelector('.demo-view')`)), 'Esc 로 닫힘');
ok(errors.length === 0, '스크립트 오류 없음 ' + errors.join(' / '));
ws.close(); proc.kill();
console.log(`${n}개 확인`);
