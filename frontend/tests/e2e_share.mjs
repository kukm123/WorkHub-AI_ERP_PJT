// 일정·투두 서버 저장 + my AI 서버 조회 허용(v4.82) 브라우저 E2E (실제 Edge/Chrome, 의존 패키지 없음, Node 22+).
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
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9355', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9355/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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
// 예전 로컬 저장분(이 브라우저)을 남겨 둔 상태에서 로그인
await ev(`localStorage.setItem('wh_ext_cal_u_me', JSON.stringify([{id:'x1',date:'2026-11-28',title:'로컬에 있던 일정',vis:'전사'}])); localStorage.setItem('wh_ext_todo_u_me', JSON.stringify([{id:'t1',kind:'mine',title:'로컬에 있던 투두',done:false},{id:'t2',kind:'assigned',title:'시연용',from:'x',done:false}]))`);
await login('u_me');
await click('[data-act="page"][data-id="att"]');
await sleep(800);
let t = await text();
ok(t.includes('서버 저장') && !t.includes('이 기기만 저장'), '캘린더 표시: 서버 저장(이 기기만 저장 안내 사라짐)');
ok(t.includes('로컬에 있던 투두') && !t.includes('시연용'), '예전 로컬 투두는 서버로 한 번 옮김(시연용 지시받은 투두 제외)');
ok(await ev(`localStorage.getItem('wh_ext_todo_u_me') === null && localStorage.getItem('wh_ext_moved_u_me') === '1'`), '옮긴 뒤 로컬 사본 삭제');
const evs = await apiCall('GET', '/calendar/events?start=2026-11-01&end=2026-12-31');
ok(evs.some(e => e.title === '로컬에 있던 일정' && /^seoyeon\.kim@company\.kr_\d{6}_\d{3}$/.test(e.id)), '서버 문서 번호 이메일_YYMMDD_###: ' + evs.map(e => e.id).join(','));
ok(t.includes('주간 업무보고 작성') && t.includes('오지원 과장'), '지시받은 투두(서버)');
await apiCall('POST', '/calendar/events', { events: [{ date: '2026-11-30', title: '팀 공개 회의', vis: '전사' }, { date: '2026-11-30', title: '개인 병원', vis: '개인' }] });
await apiCall('POST', '/todos', { title: '박과장 지시 투두', to: 'u_jh', toName: '박지훈 과장' });
await shot('share-att', 1400);
// 다른 브라우저(같은 브라우저 재로그인)에서도 보임 + 남의 개인 일정은 숨김
await login('u_jh');
await click('[data-act="page"][data-id="att"]');
t = await text();
ok(t.includes('박과장 지시 투두') && t.includes('김서연 차장'), '지시한 투두가 받는 사람 목록에(지시자 표시)');
const other = await apiCall('GET', '/calendar/events?start=2026-11-01&end=2026-12-31&uid=u_me');
ok(other.some(e => e.title === '팀 공개 회의') && !other.some(e => e.title === '개인 병원'), '남의 캘린더: 공개 범위 개인은 숨김');
// 내 계정 › my AI 서버 조회 허용
await login('u_me');
await click('[data-act="page"][data-id="set"]');
await clickIf('[data-act="set-sub"][data-id="account"]');
t = await text();
ok(t.includes('my AI 서버 조회 허용') && t.includes('허용 안 함'), '내 계정에 서버 조회 허용 설정(기본 꺼짐)');
// 꺼져 있으면: 화면에 불러온 자료만 질문과 함께 보냄
await click('[data-act="page"][data-id="att"]');
let snap = await ev(`import('/js/chat/localInfo.js').then(m => m.snapshot('2026-11-27'))`);
ok(Array.isArray(snap.schedule) && Array.isArray(snap.week) && Array.isArray(snap.todo), '허용 안 함 → 근태 탭에 불러온 일정·주간 근무·투두를 함께 보냄');
await click('[data-act="page"][data-id="set"]');
await clickIf('[data-act="set-sub"][data-id="account"]');
await ev(`(()=>{const c=document.getElementById('ai-share'); c.checked=true; c.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(900);
t = await text();
ok(t.includes('허용함') && (await ev(`!!document.getElementById('ai-share').checked`)), '체크 → 허용함');
await shot('share-setting', 1400); await shot('share-setting', 390);
snap = await ev(`import('/js/chat/localInfo.js').then(m => m.snapshot('2026-11-27'))`);
ok(!snap.schedule && !snap.week && 'expense' in snap, '허용 → 서버가 직접 조회하므로 경비만 보냄');
ok(errors.length === 0, '스크립트 오류 없음 ' + errors.join(' / '));
ws.close(); proc.kill();
console.log(`${n}개 확인`);
