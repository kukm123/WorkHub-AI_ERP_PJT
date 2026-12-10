// my AI 오늘 안내(v4.83) 브라우저 E2E (실제 Edge/Chrome, 의존 패키지 없음, Node 22+).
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
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9357', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9357/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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

const apiCall = (m, p, b) => ev(`import('/js/core/api.js').then(a => a.api(${JSON.stringify(m)}, ${JSON.stringify(p)}${b === undefined ? '' : ', ' + JSON.stringify(b)}))`);
await login('u_me');
await sleep(800);
let card = await ev(`document.querySelector('.card.brief')?.innerText || ''`);
ok(card.includes('오늘 안내') && card.includes('11월 27일(금)') && card.includes('김서연 차장님'), '그날 첫 화면 = 오늘 안내 카드');
ok(card.includes('오늘 일정') && card.includes('투두') && card.includes('주간 업무보고 작성') && card.includes('진행 중 PJT') && card.includes('통합 ERP 고도화'), '일정·투두·진행 중 PJT 표시');
ok(card.includes('승인 대기'), 'PM 은 승인 대기 건수');
ok(await ev(`document.querySelectorAll('.card.brief').length`) === 1, '한 번만');
// 일정·휴가가 있는 날: 대화를 지우면 오늘 안내를 다시 받음
await apiCall('POST', '/calendar/events', { events: [{ date: '2026-11-27', time: '14:00', end: '15:00', title: '고객 미팅', client: '대성건설' }] });
await apiCall('POST', '/leaves', { date: '2026-11-27', type: '연차', hours: 4, half: 'pm' });
await ev(`document.querySelector('[data-act="chat-clear"]').removeAttribute('data-confirm')`);
await click('[data-act="chat-clear"]'); await sleep(800);
card = await ev(`document.querySelector('.card.brief')?.innerText || ''`);
ok(card.includes('14:00~15:00') && card.includes('고객 미팅') && card.includes('대성건설'), '오늘 일정(시각·장소)');
ok(card.includes('오후 반차') && card.includes('13:00 퇴근') && card.includes('휴가가 있는 날'), '오늘 반차: 시각까지 안내(시차 근무 휴게 13시 기준)');
console.log('  카드: ' + card.replace(/\s+/g, ' ').slice(0, 300));
await shot('brief', 1400); await shot('brief', 390);
await click('.br-pjt');
ok((await text()).includes('PJT-2026-014') || (await text()).includes('통합 ERP 고도화'), 'PJT 줄을 누르면 그 프로젝트 방으로');
// 새로 고침해도 다시 안 생김(같은 날)
await click('[data-act="page"][data-id="my"]'); await sleep(600);
ok(await ev(`document.querySelectorAll('.card.brief').length`) === 1, '같은 날 다시 들어와도 한 번만');
ok(errors.length === 0, '스크립트 오류 없음 ' + errors.join(' / '));
ws.close(); proc.kill();
console.log(`${n}개 확인`);
