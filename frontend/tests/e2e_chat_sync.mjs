// my AI 대화 서버 동기화 점검(실제 Edge 2개 = 서로 다른 기기): 같은 사용자로 A(웹)·B(휴대폰 크기)에서 로그인,
// A 에서 보낸 대화가 B 에 보이고(돌아올 때 받아 옴), B 에서 보낸 것도 A 에 보이며, 다른 사용자에게는 안 보이고, [대화 지우기]는 모든 기기에서 지운다.
// 사용: 개발 서버(DEV_MODE=1, 데모 데이터)를 띄운 뒤 node frontend/tests/e2e_chat_sync.mjs http://localhost:8010/
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8010/';
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const procs = [];
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };

async function browser(port, w, h, mobile) {
  procs.push(spawn(EDGE, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' }));
  let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch(`http://localhost:${port}/json`)).json(); if (targets.length) break; } catch { } await sleep(250); }
  const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r));
  let id = 0; const pend = {}; const errors = [];
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
  ws.addEventListener('message', m => {
    const d = JSON.parse(m.data);
    if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; }
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    if (d.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true });
  });
  const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
  const b = {
    ev, errors,
    click: async (sel, wait = 900) => { const r = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`); if (!r) throw new Error('없음: ' + sel); await sleep(wait); },
    chat: () => ev(`document.getElementById('m-chat')?.innerText || ''`),
    say: async t => { await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(t)}; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(300); await b.click('[data-act="chat-send"]', 1500); },
    login: async uid => { await send('Page.navigate', { url: URL_ }); await sleep(1800); await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1800); await b.click(`[data-act="login"][data-uid="${uid}"]`, 2000); },
    reload: async () => { await send('Page.navigate', { url: URL_ }); await sleep(2500); },
    returnToApp: async () => { await ev(`window.dispatchEvent(new Event('focus'))`); await sleep(1500); },
  };
  return b;
}

const until = async (f, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await f()) return true; await sleep(400); } return false; };

try {
  const A = await browser(9346, 1366, 900, false), B = await browser(9347, 390, 844, true);
  await A.login('u_owner'); await B.login('u_owner');
  await A.click('[data-act="chat-clear"]', 800);                        // 이전 실행의 서버 대화 정리
  await A.click('.dlg [data-dlg="yes"]', 1500);
  await B.reload();
  const tag = 'SYNC' + Date.now().toString(36);

  // 1) A(웹)에서 보낸 명령·답 → B(휴대폰)에서 앱으로 돌아오면 보인다
  await A.say('/도움말 ' + tag);
  ok((await A.chat()).includes(tag), 'A(웹): 보낸 메시지가 대화창에 보임');
  await sleep(1500);                                                     // 1초 뒤 서버로 올림
  await B.returnToApp();
  ok(await until(async () => (await B.chat()).includes(tag)), 'B(휴대폰): 앱으로 돌아오자 A 에서 보낸 대화가 보임(서버 동기화)');
  ok((await B.chat()).includes('명령어') || (await B.chat()).includes('도움말'), 'B: A 의 명령 결과(도움말 카드)도 함께 보임');

  // 2) B 에서 보낸 것 → A 새로 열면(재접속) 보이고, A 의 것도 유지(병합)
  await B.say('/도움말 B' + tag);
  await sleep(1500);
  await A.reload();
  const ta = await A.chat();
  ok(ta.includes('B' + tag) && ta.includes(tag), 'A: 다시 열면 B 에서 보낸 대화와 자기 대화가 모두 보임(겹침 없이 병합)');
  const dup = await A.ev(`(document.getElementById('m-chat').innerText.match(/${tag}/g) || []).length`);
  ok(dup >= 2 && dup <= 4, `A: 같은 메시지가 중복되지 않음(${dup}회 — 명령 2개)`);

  // 3) 인사말 중복 없음: B 를 새로 열어도 오늘 대화가 이미 있으니 인사말이 더 생기지 않는다
  const greets0 = await B.ev(`fetch('/me/chat',{headers:{Authorization:'Bearer '+localStorage.getItem('wh_token')}}).then(r=>r.json()).then(d=>d.reduce((s,x)=>s+x.msgs.length,0))`);
  await B.reload(); await sleep(1500);
  const greets1 = await B.ev(`fetch('/me/chat',{headers:{Authorization:'Bearer '+localStorage.getItem('wh_token')}}).then(r=>r.json()).then(d=>d.reduce((s,x)=>s+x.msgs.length,0))`);
  ok(greets0 === greets1, `다시 열어도 서버 대화 수 그대로(${greets0} → ${greets1}, 인사말 중복 없음)`);

  // 4) 다른 사용자(같은 브라우저 B 에서 다른 계정)에게는 보이지 않는다
  await B.login('u_fm');
  ok(!(await B.chat()).includes(tag), '다른 사용자(전사 관리자)의 my AI 에는 보이지 않음(본인만)');
  const other = await B.ev(`fetch('/me/chat',{headers:{Authorization:'Bearer '+localStorage.getItem('wh_token')}}).then(r=>r.text())`);
  ok(!other.includes(tag), 'API(/me/chat)도 본인 대화만 돌려줌');

  // 5) [대화 지우기] → 모든 기기에서 지워짐
  await B.login('u_owner');
  ok(await until(async () => (await B.chat()).includes(tag)), 'B: 다시 소유자로 로그인하면(브라우저 사본 없음) 서버에서 대화를 받아 옴');
  await A.click('[data-act="chat-clear"]', 800);
  await A.click('.dlg [data-dlg="yes"]', 2000);
  await B.reload();
  ok(!(await B.chat()).includes(tag), 'A 에서 [대화 지우기] → B 에서도 지워짐');

  ok(!A.errors.length && !B.errors.length, '스크립트 오류 없음' + (A.errors.length + B.errors.length ? ': ' + [...A.errors, ...B.errors].join(' | ') : ''));
} catch (e) { ok(false, '중단: ' + e.message); }
finally { procs.forEach(p => p.kill()); console.log(`\n${n}개 점검`); process.exit(); }
