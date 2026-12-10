// 1:1 서버 메시징·실시간 동기화 점검(실제 Edge 3개): A=u_me(웹), B=u_jh(휴대폰), C=u_me(휴대폰, A 의 다른 기기).
// 아무것도 누르지 않아도(포커스·새로 고침 없이) 상대·내 다른 기기에 몇 초 안에 나타나는지, 두 사람 외에는 못 보는지.
// 사용: 개발 서버(DEV_MODE=1, 새 데이터)를 띄운 뒤 node frontend/tests/e2e_dm_realtime.mjs http://localhost:8000/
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
    click: async (sel, wait = 700) => { const r = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`); if (!r) throw new Error('없음: ' + sel); await sleep(wait); },
    text: () => ev(`document.body.innerText`),
    chat: () => ev(`document.getElementById('m-chat')?.innerText || ''`),
    say: async (t, act = 'chat-send') => { await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(t)}; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(200); await b.click(`[data-act="${act}"]`, 300); },
    login: async uid => { await send('Page.navigate', { url: URL_ }); await sleep(1800); await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1800); await b.click(`[data-act="login"][data-uid="${uid}"]`, 2500); },
  };
  return b;
}
// 기다리며 확인(포커스·클릭 없이). 걸린 시간도 돌려준다.
const within = async (f, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await f()) return Date.now() - t0; await sleep(200); } return -1; };

try {
  const A = await browser(9351, 1366, 900, false), B = await browser(9352, 390, 844, true), C = await browser(9353, 390, 844, true);
  await A.login('u_me'); await B.login('u_jh'); await C.login('u_me');
  const tag = 'DM' + Date.now().toString(36);

  // 1) A 가 박지훈을 초대 → B 목록에 대화방이 저절로 생긴다
  await A.click('[data-act="dm-invite"]', 900);
  await A.ev(`(()=>{const s=document.getElementById('dm-peer'); s.value='u_jh'; s.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(1200);
  ok((await A.text()).includes('두 사람만'), 'A: 대화방 열림(1:1 · 두 사람만)');
  let t = await within(async () => !!(await B.ev(`!!document.querySelector('[data-act="dm-open"][data-id="u_me"]')`)));
  ok(t >= 0, `B: 아무것도 누르지 않아도 대화방이 목록에 생김(${t}ms)`);

  // 2) A 가 보냄 → B 에 '새 메시지', C(A 의 휴대폰)에도 대화방
  await A.say('안녕하세요 ' + tag, 'dm-send');
  ok((await A.chat()).includes(tag), 'A: 보낸 말풍선 바로 표시(비동기 전송)');
  t = await within(async () => (await B.ev(`document.querySelector('[data-act="dm-open"][data-id="u_me"]')?.textContent || ''`)).includes('새 메시지 1건'));
  ok(t >= 0, `B: 새 메시지 1건 표시(${t}ms)`);
  t = await within(async () => !!(await C.ev(`!!document.querySelector('[data-act="dm-open"][data-id="u_jh"]')`)));
  ok(t >= 0, `C(내 휴대폰): 같은 대화방이 생김(${t}ms)`);

  // 3) B 가 열어 읽고 답장 → 열려 있는 A 화면에 실시간
  await B.click('[data-act="chat-drawer"][data-side="left"]', 400).catch(() => { });
  await B.click('[data-act="dm-open"][data-id="u_me"]', 1200);
  ok((await B.chat()).includes(tag), 'B: 대화방을 열면 A 의 메시지');
  await B.say('네 반가워요 ' + tag, 'dm-send');
  t = await within(async () => (await A.chat()).includes('네 반가워요 ' + tag));
  ok(t >= 0 && t < 4000, `A: 열어 둔 대화방에 B 의 답장이 실시간으로(${t}ms)`);
  ok(!(await A.chat()).includes('보내는 중'), 'A: 보낸 메시지 상태가 서버 저장으로 바뀜(보내는 중 아님)');

  // 4) C(내 휴대폰)에서 열면 양쪽 대화 모두, C 에서 보낸 것도 A·B 에
  await C.click('[data-act="chat-drawer"][data-side="left"]', 400).catch(() => { });
  await C.click('[data-act="dm-open"][data-id="u_jh"]', 1200);
  const tc = await C.chat();
  ok(tc.includes('안녕하세요 ' + tag) && tc.includes('네 반가워요 ' + tag), 'C: 내 다른 기기에서도 같은 1:1 대화');
  await C.say('휴대폰에서 보냄 ' + tag, 'dm-send');
  t = await within(async () => (await A.chat()).includes('휴대폰에서 보냄') && (await B.chat()).includes('휴대폰에서 보냄'));
  ok(t >= 0, `C 에서 보낸 것 → A(웹)·B(상대) 모두 실시간(${t}ms)`);

  // 5) my AI 도 실시간: A 에서 보낸 명령이 C 에 포커스 없이 나타남
  await A.click('[data-act="dm-home"]', 600); await C.click('[data-act="chat-drawer"][data-side="left"]', 300).catch(() => { }); await C.click('[data-act="dm-home"]', 600);
  await A.say('/도움말 ' + tag);
  t = await within(async () => (await C.chat()).includes('/도움말 ' + tag), 8000);
  ok(t >= 0, `my AI: A(웹)에서 보낸 것이 C(휴대폰)에 실시간(${t}ms, 포커스 없이)`);

  // 6) 제3자(소유자)는 대화방도 내용도 못 봄
  await B.login('u_owner');
  ok(!(await B.ev(`!!document.querySelector('[data-act="dm-open"]')`)), '소유자: 남의 1:1 대화방이 목록에 없음');
  const peek = await B.ev(`fetch('/dm/u_jh',{headers:{Authorization:'Bearer '+localStorage.getItem('wh_token')}}).then(r=>r.status)`);
  ok(peek === 404, `소유자: API 로도 남의 1:1 못 읽음(${peek})`);

  const errs = [...A.errors, ...B.errors, ...C.errors];
  ok(!errs.length, '스크립트 오류 없음' + (errs.length ? ': ' + errs.join(' | ') : ''));
} catch (e) { ok(false, '중단: ' + e.message); }
finally { procs.forEach(p => p.kill()); console.log(`\n${n}개 점검`); process.exit(); }
