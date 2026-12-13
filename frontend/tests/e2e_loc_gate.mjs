// 설치한 휴대폰 앱의 정확한 위치 권한 확인(v4.88) 점검(실제 Edge): 휴대폰 UA + 앱(standalone) 모드로 열 때
//  1) 권한이 꺼져 있으면(denied) → 설정에서 켜는 방법 안내 창
//  2) 아직 묻지 않았으면(prompt) → 허용 요청 창
//  3) 브라우저(앱 모드가 아님)에서는 아무 창도 띄우지 않음
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터)를 띄운 뒤 node frontend/tests/e2e_loc_gate.mjs http://localhost:8000/
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const ORIGIN = new URL(URL_).origin;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9365;
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${PORT}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch(`http://localhost:${PORT}/json`)).json(); if (targets.length) break; } catch { } await sleep(250); }
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pend = {}; const errors = [];
ws.addEventListener('message', m => {
  const d = JSON.parse(m.data);
  if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; }
  if (d.method === 'Runtime.exceptionThrown') { const x = d.params.exceptionDetails; errors.push((x.exception?.description || x.text) + ' @' + (x.url || '') + ':' + x.lineNumber); }
  if (d.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true });
});
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
const click = async (sel, wait = 500) => { const r = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`); if (!r) throw new Error('없음: ' + sel); await sleep(wait); };
const dlgText = () => ev(`document.querySelector('.dlg')?.innerText || ''`);
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };

// 설치한 앱(standalone) 흉내: 쪽 스크립트가 읽기 전에 display-mode 조회 결과를 바꾼다(flag 가 켜진 동안만)
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(()=>{const o=window.matchMedia.bind(window);
  window.matchMedia=q=>{ if(localStorage.getItem('__fake_standalone')==='1' && /display-mode:\\s*(standalone|fullscreen)/.test(q))
    return {matches:true,media:q,onchange:null,addEventListener(){},removeEventListener(){},addListener(){},removeListener(){}}; return o(q); };})()` });
const asPhoneApp = async (permission) => {
  await send('Emulation.setUserAgentOverride', { userAgent: PHONE_UA });
  await ev(`localStorage.setItem('__fake_standalone','1')`);
  await send('Browser.setPermission', { origin: ORIGIN, permission: { name: 'geolocation' }, setting: permission });
  await send('Page.reload'); await sleep(3000);
};

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await click('[data-act="login"][data-uid="u_owner"]', 2000);

  // 3) 브라우저(앱 모드 아님): 안내 창 없음
  await send('Emulation.setUserAgentOverride', { userAgent: PHONE_UA });
  await ev(`localStorage.setItem('__fake_standalone','0')`);
  await send('Browser.setPermission', { origin: ORIGIN, permission: { name: 'geolocation' }, setting: 'denied' });
  await send('Page.reload'); await sleep(3000);
  ok((await dlgText()) === '', '브라우저에서 열면 위치 안내 창을 띄우지 않음');

  // 1) 설치한 앱 + 꺼짐 → 설정에서 켜는 방법 안내
  await asPhoneApp('denied');
  const t1 = await dlgText();
  ok(t1.includes('위치 권한이 꺼져 있어') && t1.includes('정확한 위치'), '설치한 앱 + 위치 꺼짐 → 설정에서 켜는 방법 안내');
  await click('[data-dlg="no"]', 500);

  // 2) 설치한 앱 + 아직 안 물어봄 → 허용 요청 창
  await asPhoneApp('prompt');
  const t2 = await dlgText();
  ok(t2.includes('정확한 위치 권한이 필요합니다'), '설치한 앱 + 아직 미정 → 허용 요청 창');
  await click('[data-dlg="no"]', 500);
  ok((await dlgText()) === '', '"나중에" 를 누르면 창이 닫힘');

  // 4) 허용 상태: 첫 위치가 흐려도(GPS 잡히기 전) 앱을 열 때 잘못 경고하지 않음(v4.90)
  const geo = acc => send('Emulation.setGeolocationOverride', { latitude: 37.5351, longitude: 126.9028, accuracy: acc });
  await geo(2000);
  await send('Browser.setPermission', { origin: ORIGIN, permission: { name: 'geolocation' }, setting: 'granted' });
  await send('Page.reload'); await sleep(3500);
  ok((await dlgText()) === '', '허용 상태 + 첫 위치 흐림(2km) → 앱을 열 때 경고 창 없음');

  // 5) 측정: 정확한 위치면 바로 3개 표본
  const measure = `import('/js/core/positions.js').then(m => { const prog = []; const t0 = Date.now();
    return m.getSamples('gps', a => prog.push(a)).then(s => ({ ok: true, n: s.length, acc: s.map(x => x.acc), prog, ms: Date.now() - t0 }), e => ({ ok: false, msg: e.message, prog, ms: Date.now() - t0 })); })`;
  await geo(8);
  let r = await ev(measure);
  ok(r.ok && r.n === 3 && r.acc.every(a => a <= 300) && r.ms < 6000, `정확한 위치(8m) → 표본 3개, ${r.ms}ms`);

  // 6) 처음엔 흐리다가(2km) 정확해지면(15m) 기다렸다가 정확한 값으로 기록
  await geo(2000);
  await ev(`window.__m = ${measure}; 1`);
  await sleep(2500); await geo(15);
  r = await ev('window.__m');
  ok(r.ok && r.acc.every(a => a === 15) && r.prog.includes(2000), `흐림(2km) → 정확(15m): 기다렸다가 정확한 값만 사용, 진행 표시 ${JSON.stringify(r.prog)}`);

  // 7) 20초 동안 계속 흐리면 기록하지 않고 안내(설정 탓으로 단정하지 않음)
  await geo(2000);
  r = await ev(measure);
  ok(!r.ok && r.msg.includes('정확한 위치를 잡지 못해') && r.msg.includes('2000m') && r.msg.includes('실외나 창가') && r.ms >= 19000, `계속 흐림 → 20초 뒤 안내: ${r.msg}`);

  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(n + '개 점검');
} finally {
  ws.close(); proc.kill();
}
