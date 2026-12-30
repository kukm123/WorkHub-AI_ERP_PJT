// 로딩 표시·로그인 유지(v4.47) 점검(실제 Edge): 첫 접속 스피너 · 상단 탭 이동 스피너 · 일부 영역(캘린더·설정·관리 탭) 스켈레톤 ·
// 빠른 응답에서는 깜빡이지 않음 · 로그인 90일 유지(새로 열어도 로그인 상태) · 기간이 끝난 토큰은 다시 로그인.
// 사용: 개발 서버(DEV_MODE=1, 새 데이터)를 띄운 뒤 node frontend/tests/e2e_loading.mjs http://localhost:8000/
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9352', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9352/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pend = {}; const errors = [];
ws.addEventListener('message', m => {
  const d = JSON.parse(m.data);
  if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; }
  if (d.method === 'Runtime.exceptionThrown') { const x = d.params.exceptionDetails; errors.push((x.exception?.description || x.text) + ' @' + x.url + ':' + x.lineNumber); }
  if (d.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true });
});
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
const clickNow = sel => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`);
const click = async (sel, wait = 600) => { if (!(await clickNow(sel))) throw new Error('없음: ' + sel); await sleep(wait); };
const until = async (expr, ms = 8000) => { for (let t = 0; t < ms; t += 50) { if (await ev(expr)) return true; await sleep(50); } return false; };
const slow = ms => send('Network.emulateNetworkConditions', { offline: false, latency: ms, downloadThroughput: -1, uploadThroughput: -1 });
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };

try {
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });

  // 1) 첫 접속: 스크립트가 그리기 전에도 스피너가 HTML 에 들어 있음
  const raw = await (await fetch(URL_)).text();
  ok(raw.includes('class="spin"') && raw.includes('워크 허브를 여는 중'), '첫 접속 HTML 에 전체 화면 스피너(스크립트 전에도 보임)');
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()');
  await slow(400);
  await send('Page.navigate', { url: URL_ });
  ok(await until(`!!document.querySelector('#page .spin')`, 3000), '느린 네트워크: 첫 화면 준비 동안 스피너 표시');
  ok(await until(`!!document.querySelector('[data-act="login"]')`, 15000) && !(await ev(`!!document.querySelector('#page .spin')`)), '준비되면 스피너가 사라지고 로그인 화면');
  await slow(0);

  // 2) 로그인 → 90일 토큰
  await click('[data-act="login"][data-uid="u_owner"]', 2000);
  const exp = await ev(`JSON.parse(atob(localStorage.getItem('wh_token').split('.')[0].replace(/-/g,'+').replace(/_/g,'/'))).exp`);
  const days = (exp * 1000 - Date.now()) / 86400000;
  ok(days > 89.9 && days <= 90, `로그인 토큰 유지 기간 90일 (${days.toFixed(2)}일)`);
  await send('Page.navigate', { url: URL_ }); await sleep(2000);
  ok(await ev(`!!document.querySelector('#nav .tab') && !document.querySelector('[data-act="login"]')`), '새로 열어도 로그인 유지(다시 로그인 안 함)');

  // 3) 상단 탭 이동(전체 화면) → 스피너
  await slow(500);
  await clickNow('[data-act="page"][data-id="att"]');
  ok(await until(`!!document.querySelector('#page .spin')`, 2000), '느린 탭 이동(근태) → 본문 전체 스피너');
  ok(await until(`!!document.querySelector('.att-tabs') && document.body.innerText.includes('캘린더')`, 15000) && !(await ev(`!!document.querySelector('#page .spin')`)), '불러오면 근태 화면으로 바뀜');

  // 4) 일부 영역 조회(캘린더 다음 달) → 그 영역만 스켈레톤, 나머지 화면은 그대로
  await clickNow('[data-act="cal-nav"][data-d="1"]');
  ok(await until(`!!document.querySelector('#cal-body .skel')`, 2000), '캘린더 [›] → 캘린더 영역만 스켈레톤');
  ok(await ev(`document.body.innerText.includes('내가 기록하는 투두') && !document.querySelector('#page .spin')`), '그동안 나머지 화면(투두 등)은 그대로');
  ok(await until(`!document.querySelector('#cal-body .skel') && document.querySelectorAll('#cal-body .cal-c').length >= 35`, 15000), '불러오면 캘린더로 바뀜');

  // 5) 설정 > 관리 탭 → 본문만 스켈레톤
  await slow(0); await click('[data-act="page"][data-id="set"]', 1500); await slow(500);
  const sub = await ev(`[...document.querySelectorAll('[data-act="set-sub"]')].map(b=>b.dataset.id)`);
  await clickNow(`[data-act="set-sub"][data-id="${sub.includes('admin') ? 'admin' : sub[1]}"]`);
  ok(await until(`!!document.querySelector('#set-body .skel')`, 2000) && await ev(`!!document.querySelector('.tabs-l1')`), '설정 하위 탭 → 본문만 스켈레톤(탭 줄은 그대로)');
  await until(`!document.querySelector('#set-body .skel')`, 15000);
  if (await ev(`document.querySelectorAll('[data-act="adm-grp"]').length > 1`)) {
    await clickNow(`[data-act="adm-grp"]:not(.on)`);
    ok(await until(`!!document.querySelector('#adm-body .skel')`, 2000), '관리 메뉴 이동 → 관리 본문만 스켈레톤');
    await until(`!document.querySelector('#adm-body .skel')`, 15000);
  }

  // 6) 빠른 응답(지연 없음)은 스피너·스켈레톤 없이 바로(깜빡임 방지)
  await slow(0);
  await clickNow('[data-act="page"][data-id="my"]');
  let flashed = false;
  for (let i = 0; i < 12; i++) { if (await ev(`!!document.querySelector('#page .spin')`)) flashed = true; await sleep(25); }
  ok(!flashed, '빠른 탭 이동은 스피너를 띄우지 않음(0.15초 지연)');

  // 7) 기간이 끝난 토큰 → 로그인 화면 + 안내
  await ev(`(()=>{const [b,s]=localStorage.getItem('wh_token').split('.');const d=JSON.parse(atob(b.replace(/-/g,'+').replace(/_/g,'/')));d.exp=1;localStorage.setItem('wh_token', btoa(JSON.stringify(d)).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'')+'.'+s);})()`);
  await send('Page.navigate', { url: URL_ }); await sleep(2500);
  ok(await ev(`!!document.querySelector('[data-act="login"]')`), '변조·만료 토큰은 로그인 화면으로');
  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
} catch (e) {
  ok(false, '예외: ' + e.message);
} finally {
  console.log(`${n}개 점검`);
  ws.close(); proc.kill();
  process.exit();
}
