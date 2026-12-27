// 입력창 안내(실제 Edge): 명령 뒤에 이어 쓸 내용이 옅은 글씨로 보이고, 쓴 만큼 줄어들며, 보내는 글에는 들어가지 않는다.
// 사용: 키를 비운 개발 서버를 띄운 뒤  node frontend/tests/e2e_guide.mjs http://localhost:8000/ [스크린샷 폴더]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9378;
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
const shot = async name => { if (!SHOTS) return; const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64')); };
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };

const say = async (v, wait = 1800) => {
  await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));})()`);
  await sleep(wait);
};
/** v5.2 저장되는 슬래시(/연차·/연장 등)는 제안 카드를 먼저 띄운다: 보내고 '네'로 확인 */
const sayGo = async (v, wait = 1800) => { await say(v, wait); await say('네', wait); };
const chatText = () => ev(`document.getElementById('m-chat')?.innerText || ''`);
const api = (path, method = 'GET', uid = null) => ev(`(async()=>{let tk=localStorage.getItem('wh_token'); const uid=${JSON.stringify(uid)};
  if(uid) tk=(await (await fetch('/auth/dev-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uid})})).json()).token;
  return (await fetch(${JSON.stringify(path)},{method:'${method}',headers:{Authorization:'Bearer '+tk}})).json()})()`);
const until = async (x, ms = 20000) => { for (let t = 0; t < ms; t += 250) { if (await ev(x).catch(() => false)) return true; await sleep(250); } return false; };
const seen = (s, ms = 8000) => until(`(document.getElementById('m-chat')?.innerText||'').includes(${JSON.stringify(s)})`, ms);
/** 마지막으로 보이는 그 버튼을 누르고, 확인창이 뜨면 확인한다 */
const press = async sel => {
  await ev(`[...document.querySelectorAll('#m-chat ${sel}')].pop().click()`); await sleep(400);
  await ev(`document.querySelector('[data-dlg="yes"]')?.click()`); await sleep(1300);
};
const put = async v => { await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(80); return ev(`document.querySelector('#inp-guide .gh')?.textContent || ''`); };
try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: URL_ });
  const btn = `document.querySelector('[data-act="login"][data-uid="u_me"]')`;
  await until('!!' + btn); await ev(btn + '.click()'); await until(`!!document.getElementById('inp')`); await sleep(1500);
  const T = [['/연장', ' [12/2] 2시간 [사유 배포 작업]'], ['/연장 ', '[12/2] 2시간 [사유 배포 작업]'], ['/연장 12/2', ' 2시간 [사유 배포 작업]'], ['/연장 2', ' [12/2] [사유 배포 작업]'],
    ['/연장 12/2 1시간 30분 ', '[사유 배포 작업]'], ['/연장 12/2 18:00~21:00', ' [사유 배포 작업]'], ['/연장 2 사유 배포', ' [12/2]'], ['/연차 내일 ', '[~ 12/26] [보상]'], ['/반차 12/28', ' 오전|오후 [보상]'],
    ['/보상휴가 12/24 1.5시간', ' [늦게출근|일찍퇴근]'], ['/경비 11/26 ', '택시 12800원'], ['/경비 11/26 택시 ', '12800원'], ['/경비 11/26 택시 12800원', ''], ['/출근', ''], ['/연장 밥', ' [12/2] 2시간 [사유 배포 작업]'],
    ['/연장 (12/2) ', '2시간 [사유 배포 작업]'], ['/연장 [12/2] [2시간]', ' [사유 배포 작업]'], ['/연장 12/', ' 2시간 [사유 배포 작업]'], ['/연장 12/2 2시간 사유 ', '배포 작업'], ['/연장 12/2 2시간 사유 배포', ''], ['/연차 12/24 ~ ', '12/26 [보상]'], ['/연차 12/24 보상', ' [~ 12/26]'],
    ['/보상휴가 (12/24) 2시간 늦게출근', ''], ['/근무 주', ' [오늘|주간|월간|지난주|지지난주|지난달|미달]'], ['/근무 주간', ''], ['/일정 내일 ', '14시 고객사 미팅'], ['/일정 내일 14시 ', '고객사 미팅'], ['/일정 내일 14시 회의', ''], ['내일 연차', ''], ['', '']];
  for (const [v, want] of T) { const got = await put(v); ok(got === want, `"${v}" → "${want}"` + (got === want ? '' : ` (실제 "${got}")`)); }
  const pos = `(()=>{const t=document.getElementById('inp'), g=document.getElementById('inp-guide'), a=getComputedStyle(t), b=getComputedStyle(g), r=t.getBoundingClientRect(), q=g.getBoundingClientRect(); return a.font===b.font && a.paddingLeft===b.paddingLeft && a.paddingTop===b.paddingTop && a.lineHeight===b.lineHeight && Math.abs(r.top-q.top)<1 && Math.abs(r.left-q.left)<1 && Math.abs(r.width-q.width)<1 && Math.abs(r.height-q.height)<1})()`;
  await put('/연장'); ok(await ev(pos), '데스크톱: 안내 글자와 입력 글자의 위치·글꼴이 같음'); await shot('pc');
  await ev(`document.querySelector('[data-act="chat-chip"][data-cmd="/연장 "]').click()`); await sleep(600);
  ok(await ev(`document.getElementById('inp').value === '/연장 ' && document.querySelector('#inp-guide .gh')?.textContent.startsWith('[12/2]')`), '[연장] 버튼을 눌러도 안내가 보임');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 2, mobile: true }); await sleep(500);
  await put('/연장 '); ok(await ev(pos), '모바일: 위치·글꼴이 같음'); await shot('mobile');
  await put('/연장 12/2 2시간 사유 운영 서버 정기 점검과 배포 작업을 같이 진행해서 늦게까지 남습니다'); await put('/연차 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라');
  ok(await ev(`(() => { const t = document.getElementById('inp'), a = document.querySelector('#inp-guide'), g = a.querySelector('.gh-in'); return t.clientHeight > 40 && a.classList.contains('multi') && Math.abs(a.getBoundingClientRect().height - t.getBoundingClientRect().height) < 1 && g.getClientRects().length >= 2; })()`), '모바일에서 두 줄 이상이어도 입력한 글 뒤에 이어짐'); await shot('mobile-multi');
  const U = await ev(`import('/js/chat/cmddefs.js').then(m => ['/연장 (12/2) 2시간 사유 배포(2차)', '/연장 [12/2] [2시간] [사유 배포 작업]', '/경비 11/26 택시(왕복) 12800원', '/연차 [12/24] [~ 12/26] [보상]', '(12/2) 연장'].map(m.unwrap))`);
  ok(U.join('|') === '/연장 12/2 2시간 사유 배포(2차)|/연장 12/2 2시간 사유 배포 작업|/경비 11/26 택시(왕복) 12800원|/연차 12/24 ~ 12/26 보상|(12/2) 연장', '괄호 벗기기: 날짜·시간·사유만, 내용 안의 괄호는 그대로 ' + U.join('|'));
  await sayGo('/연장 (12/8) 3시간 [사유 점검]'); await seen('12/8(화)');
  ok((await api('/ot-requests')).some(r => r.date === '2026-12-08' && r.reason === '점검'), '괄호째 보내도 그대로 신청됨');
  await sayGo('/연장 2'); await seen('19:00~21:00');
  const o = await api('/ot-requests');
  ok(o.some(r => r.date === '2026-11-27' && r.reason === 'my AI에서 신청') && await ev(`!document.querySelector('#inp-guide .gh')`), '보낸 글에 안내 문구가 섞이지 않고, 보낸 뒤 사라짐');
  ok(!errors.length, '화면 예외 없음 ' + errors.join(' | '));
  console.log(`\n점검 ${n}건`);
} finally { ws.close(); proc.kill(); }
