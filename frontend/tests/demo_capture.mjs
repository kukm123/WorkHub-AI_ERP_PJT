// 시연 문서용 화면 캡처(실제 Edge). 개발 서버(데모 데이터) = argv[2], 운영 모드 서버(GPS) = argv[4], 토큰 = argv[5], 저장 폴더 = argv[3]
// 서버 데이터를 바꾸므로(결의 승인·완료 처리) 끝나면 데이터를 초기화한다.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9341', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9341/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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
const PROD = process.argv[4], TOK = PROD ? JSON.parse((await import('node:fs')).readFileSync(process.argv[5], 'utf8')) : null;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const DESK_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
await send('Runtime.enable'); await send('Page.enable');
for (const o of [URL_, PROD].filter(Boolean)) await send('Browser.grantPermissions', { origin: new URL(o).origin, permissions: ['geolocation'] });
let mode = 'd', geo = { latitude: 37.5349, longitude: 126.9024, accuracy: 12 };
const setGeo = async g => { geo = g || geo; await send('Emulation.setGeolocationOverride', geo); };
const desk = async () => { mode = 'd'; await send('Emulation.setUserAgentOverride', { userAgent: DESK_UA }); await send('Emulation.setTouchEmulationEnabled', { enabled: false }); await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }); };
const phone = async () => { mode = 'm'; await send('Emulation.setUserAgentOverride', { userAgent: IPHONE, platform: 'iPhone' }); await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }); await setGeo(); };
let appScript = null;
const appMode = async on => { if (appScript) { await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: appScript }); appScript = null; } if (on) appScript = (await send('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(navigator,'standalone',{get:()=>true})" })).result.identifier; };
const open = async (base, q = '') => { await send('Page.navigate', { url: base + q }); await sleep(2200); await setGeo(); };
const shots = [];
async function snap(name, prep, hl) {
  try {
    if (prep) await prep();
    await sleep(500);
    // 강조할 요소(마지막 일치)의 화면 좌표(CSS px) — 시연 문서가 '여기를 누르세요' 표시에 쓴다
    const box = hl ? await ev(`(()=>{const a=[...document.querySelectorAll(${JSON.stringify(hl)})]; const e=a[a.length-1]; if(!e) return null; const r=e.getBoundingClientRect(); return [r.x,r.y,r.width,r.height].map(Math.round);})()`) : null;
    const vw = await ev('innerWidth'), vh = await ev('innerHeight');
    const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 72 });
    writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from(r.result.data, 'base64')); shots.push({ name, vw, vh, box }); console.log('shot', name);
  } catch (e) { console.log('FAIL', name, e.message); }
}
const scrollTo = sel => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(e) e.scrollIntoView({block:'start'}); return !!e;})()`);
const typeMy = async v => { await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));})()`); await sleep(2500); };
const clearChat = () => ev(`Object.keys(localStorage).filter(k=>k.startsWith('wh_chat_')).forEach(k=>localStorage.removeItem(k))`);
const nav = id => click(`[data-act="page"][data-id="${id}"]`);
const hideDev = () => ev(`(()=>{const s=document.createElement('style'); s.textContent='[data-act=clock-set],[data-act=clock-real]{display:none!important}'; document.head.append(s);})()`);

// ===== 운영 모드(로그인 화면·GPS) =====
if (PROD) {
  await phone(); await appMode(false);
  await open(PROD); await ev('localStorage.clear()'); await open(PROD);
  await snap('m-login', null, '[data-act="google-login"]');
  await desk(); await open(PROD); await snap('d-login', null, '[data-act="google-login"]');
  // 휴대폰 브라우저: 설치 안내
  await phone(); await ev(`localStorage.setItem('wh_token', ${JSON.stringify(TOK.u_emp)}); localStorage.setItem('wh_page','my')`);
  await ev(`fetch('/attendance/geo-consent',{method:'POST',headers:{Authorization:'Bearer '+localStorage.getItem('wh_token'),'Content-Type':'application/json','Idempotency-Key':String(Math.random())},body:'{"agree":false}'})`);
  await clearChat(); await open(PROD);
  await typeMy('/출근'); await snap('m-browser-timeonly', null, '[data-act="pwa-install"]');
  await click('[data-act="chat-ask"][data-do="no"]').catch(() => { });
  // 설치 앱: 동의 → 위치 확인 → 출근
  await appMode(true); await clearChat(); await open(PROD);
  await typeMy('/출근'); await snap('m-gps-consent', null, '[data-act="chat-consent"][data-do="yes"]');
  await click('[data-act="chat-consent"][data-do="yes"]'); await sleep(3500); await snap('m-gps-ask', null, '[data-act="chat-ask"][data-do="yes"]');
  await click('[data-act="chat-ask"][data-do="yes"]'); await sleep(2500); await snap('m-gps-done', null, '#m-chat .mrow');
  await setGeo({ latitude: 37.5600, longitude: 126.9700, accuracy: 15 });
  await typeMy('/퇴근'); await sleep(1500); await snap('m-gps-out', null, '#m-chat .mrow');
  await click('[data-act="chat-ask"][data-do="no"]').catch(() => { });
  // PC: 시간만
  await appMode(false); await desk(); await clearChat(); await open(PROD);
  await typeMy('/퇴근'); await snap('d-pc-timeonly', null, '#m-chat .mrow');
  await click('[data-act="chat-ask"][data-do="no"]').catch(() => { });
}

// ===== 개발 서버(데모 데이터): 업무 화면 =====
await desk(); await appMode(false);
await open(URL_); await ev('localStorage.clear()'); await open(URL_);
await login('u_me'); await sleep(800);
await typeMy('/연차 12/24'); await snap('d-my', null, '#m-chat .mrow');
await nav('att'); await hideDev(); await snap('d-att');
await nav('pjt'); await click('[data-act="pjt-open"][data-id="p_demo1"]'); await sleep(600);
await snap('d-pjt-guide', null, '.pjt-guide');
await click('.pjt-guide [data-act="pjt-guide"]').catch(() => { });
await say('/할일 @박지훈 배포 체크리스트 작성 ~12/20');
await say('@에이전트 예산 소진 현황 알려줘');
await snap('d-pjt-room', null, '#pjt-chat .mrow');
// 증빙 문서: 끌어다 놓기 → 업로드 창
await ev(`(()=>{const el=document.querySelector('.m-center'); const dt=new DataTransfer(); dt.items.add(new File(['%PDF-1.4 demo'], '개발서버_견적서.pdf', {type:'application/pdf'})); el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));})()`); await sleep(600);
await setv('#fd-title', '개발 서버 견적서');
await snap('d-pjt-upload', null, '.doc-up');
await click('[data-act="fd-up"]'); await sleep(3500);
await snap('d-pjt-doc', null, '#pjt-chat .mrow');
// PJT등록
await nav('reg'); await sleep(500);
await setv('#rg-name', '물류 대시보드 구축'); await setv('#rg-client', '대한물류');
await click('[data-act="op-toggle"][data-key="ppl"]'); await setv('#op-q-ppl', '박지훈');
await snap('d-reg-orgpicker', null, '.op-tree');
await click('[data-act="op-pick"][data-key="ppl"][data-id="u_jh"]'); await setv('#op-q-ppl', '');
await click('[data-act="op-toggle"][data-key="ppl"]');
await setv('[data-regk="u_jh"]', 'PL', 'change');
await click('[data-act="reg-pur-add"]'); await setv('[data-pur="0|item"]', 'GPU 서버'); await setv('[data-pur="0|price"]', '20000000');
await ev('scrollTo(0,0)'); await snap('d-reg-form');
await snap('d-reg-preview', () => scrollTo('.doc'), '.doc');
await click('[data-act="reg-submit"]'); await sleep(800);
await login('u_tl'); await nav('reg'); await click('[data-act="doc-open"]'); await sleep(600);
await snap('d-approval', null, '[data-act="doc-ok"]');
await click('[data-act="doc-ok"]');
// PJT완료
await login('u_me'); await nav('close'); await setv('#cl-sel', 'p_demo1', 'change'); await sleep(800);
await snap('d-close');
await snap('d-close-settle', () => scrollTo('#close-submit'), '#close-submit');
// 대시보드(소유자)
await login('u_owner'); await nav('dash'); await sleep(800);
for (const k of ['att', 'sales', 'pjt', 'stock']) await snap('d-dash-' + k, async () => { await click(`[data-act="dash-tab"][data-id="${k}"]`); await sleep(700); await ev('scrollTo(0,0)'); }, `[data-act="dash-tab"][data-id="${k}"]`);
await nav('set'); await snap('d-set-admin');
// ===== 휴대폰(데모 데이터) =====
await phone(); await appMode(true); await open(URL_);
await nav('my').catch(() => { }); await snap('m-my-app');
await nav('pjt').catch(() => { }); await click('[data-act="pjt-open"][data-id="p_demo1"]').catch(() => { }); await click('.pjt-guide [data-act="pjt-guide"]').catch(() => { }); await snap('m-pjt');
await nav('dash').catch(() => { }); await snap('m-dash');
await nav('set'); await click('[data-act="set-sub"][data-id="account"]'); await snap('m-set-pwa', () => scrollTo('[aria-labelledby="pwa-h"]'), '[data-act="pwa-update"]');
writeFileSync(join(SHOTS, 'shots.json'), JSON.stringify(shots));
console.log('errors', JSON.stringify(errors).slice(0, 400));
await send('Browser.close').catch(() => { }); proc.kill(); process.exit(0);
