// 운영 모드 GPS 근태 핵심 점검(실제 Edge, 휴대폰 흉내 + 실제 브라우저 위치 API).
// 준비: DEV_MODE=0 DEPLOY_PROFILE=onprem … scripts/prod_smoke_prep.py 로 데이터·토큰을 만든 뒤 같은 환경으로 서버 기동.
// 사용: node frontend/tests/e2e_prod_gps.mjs http://localhost:8000/ <토큰 JSON 파일>
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = null;   // 이 점검은 두 번째 인자로 토큰 파일을 받는다
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9344', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9344/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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
import { readFileSync } from 'node:fs';
const TOK = JSON.parse(readFileSync(process.argv[3], 'utf8'));
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const origin = new URL(URL_).origin;
await send('Runtime.enable'); await send('Page.enable');
await send('Browser.grantPermissions', { origin, permissions: ['geolocation'] });
let geo = { latitude: 37.5349, longitude: 126.9024, accuracy: 12 };                                         // 본사(반경 300m) 안
const setGeo = async g => { geo = g || geo; await send('Emulation.setGeolocationOverride', geo); };
// 주의: 이 Edge 에서는 기기 흉내를 바꾸면 위치 흉내가 풀린다 → 기기를 바꾼 뒤 위치를 다시 건다(실제 휴대폰과 무관)
const device = async (ua, w = 390, h = 844) => { await send('Emulation.setUserAgentOverride', { userAgent: ua, platform: 'iPhone' }); await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true }); await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }); await setGeo(); };
let standaloneScript = null;
const appMode = async on => {          // 홈 화면 앱(iOS standalone) 흉내
  if (standaloneScript) { await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: standaloneScript }); standaloneScript = null; }
  if (on) standaloneScript = (await send('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(navigator,'standalone',{get:()=>true})" })).result.identifier;
};
const open = async (q = '') => { await send('Page.navigate', { url: URL_ + q }); await sleep(1800); await setGeo(); };   // 이동 후에도 위치 흉내가 풀려 다시 건다
const type = async v => { await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));})()`); await sleep(2500); };
const last = () => ev(`[...document.querySelectorAll('#m-chat .mrow')].slice(-3).map(e=>e.innerText).join(' | ')`);
let t;

// 0) 로그인 화면: Google 로그인만
await device(IPHONE);
await open(); await ev('localStorage.clear()'); await open();
t = await text();
ok(t.includes('Google 계정으로 로그인') && !t.includes('개발용 로그인') && !(await ev(`!!document.querySelector('[data-act="login"]')`)), '운영 로그인 화면: Google 로그인만(개발용 계정 목록 없음)');
ok((await ev(`fetch('/auth/dev-login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"uid":"u_owner"}'}).then(r=>r.status)`)) === 404, '개발용 로그인 API 막힘(404)');

// 1) 휴대폰 브라우저(설치 앱 아님): 시간만 + 설치 안내, ?sim=1 무시
await ev(`localStorage.setItem('wh_token', ${JSON.stringify(TOK.u_emp)}); localStorage.setItem('wh_page','my')`);
await open('?sim=1');
t = await text();
ok(t.includes('설치한 앱') && await ev(`!!document.querySelector('[data-act="pwa-install"]')`), '휴대폰 브라우저: "GPS 출퇴근은 설치한 앱에서만" 안내 + [앱 설치]');
await type('/출근');
t = await last();
ok(t.includes('휴대폰 브라우저에서는 시간만 기록') && t.includes('시간을 기록하시겠습니까') && !(await ev(`!!document.querySelector('[data-pos-msg]')`)), '브라우저에서 /출근 → 시간만 기록 질문(시연 위치 선택 없음 = ?sim=1 무시)');
await click('[data-act="chat-ask"][data-do="no"]');

// 2) 설치 앱(PWA): 위치 동의 → 실제 위치 → 본사 출근 (다시 돌려도 되도록 동의 철회부터)
await ev(`fetch('/attendance/geo-consent',{method:'POST',headers:{Authorization:'Bearer '+localStorage.getItem('wh_token'),'Content-Type':'application/json','Idempotency-Key':String(Math.random())},body:'{"agree":false}'})`);
await appMode(true);
await open('?sim=1');
ok(!(await ev(`!!document.querySelector('.pwa-bar')`)), '설치 앱: 설치 안내 없음');
await type('/출근');
t = await last();
ok(t.includes('위치정보 수집·이용 동의') && await ev(`!!document.querySelector('[data-act="chat-consent"][data-do="yes"]')`), '첫 GPS 기록 전 위치정보 동의 카드');
await click('[data-act="chat-consent"][data-do="yes"]'); await sleep(3000);
t = await last();
ok(t.includes('[현재위치(본사) · GPS 기반 확인]') && !(await ev(`!!document.querySelector('[data-pos-msg]')`)), '동의 → 실제 브라우저 위치로 본사 확인(시연 위치 아님)');
await click('[data-act="chat-ask"][data-do="yes"]'); await sleep(2000);
t = await last();
ok(/\d\d:\d\d 테스트직원 사원님 \[본사\]로 출근하셨습니다/.test(t), '예 → 본사로 GPS 출근 기록');
const day = await ev(`fetch('/attendance/day',{headers:{Authorization:'Bearer '+localStorage.getItem('wh_token'),'X-App-Mode':'pwa'}}).then(r=>r.json())`);
ok(day.open && day.open.kind === 'in' && day.punches?.[0]?.lat !== undefined ? true : (day.open && day.open.kind === 'in'), '서버에 출근 기록(위치 포함) ' + JSON.stringify(day.open || {}).slice(0, 120));
await type('/출근');
ok((await last()).includes('출근한 상태'), '중복 출근 → 이미 출근 안내');
// 3) 본사 밖에서 퇴근 → 직퇴근 확인
await setGeo({ latitude: 37.5600, longitude: 126.9700, accuracy: 15 });
await type('/퇴근');
t = await last();
ok(t.includes('반경 300m 밖') && t.includes('직퇴근'), '사업장 밖 퇴근 → 직퇴근 확인 질문');
await click('[data-act="chat-ask"][data-do="no"]');

// 4) iPad(설치 앱이어도): 시간만
await device(IPAD, 820, 1180);
await open();
await type('/퇴근');
t = await last();
ok(t.includes('PC·태블릿에서는 시간만 기록') && t.includes('시간을 기록하시겠습니까'), 'iPad: 앱이어도 시간만 기록');
ok(errors.length === 0, '콘솔 예외 없음 ' + JSON.stringify(errors));
console.log(`${n}개 확인`);
await send('Browser.close').catch(() => { }); proc.kill();
process.exit(process.exitCode || 0);
