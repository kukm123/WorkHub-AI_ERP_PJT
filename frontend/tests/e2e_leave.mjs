// 휴가 신청·취소·알림(v4.98) 점검(실제 Edge): 여러 날 복합(오후반차~연차~오전반차) · 보상휴가 30분 단위 ·
// 카드의 '지금 잔여 → 승인 뒤 잔여' · [신청 취소] · 관리자 승인 알림이 my AI 에 도착 · 캘린더근태 휴가 양식·[취소].
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터, DEV_CLOCK=2026-11-27T09:00:00+09:00)를 띄운 뒤
//   node frontend/tests/e2e_leave.mjs http://localhost:8000/ [스크린샷 폴더]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9371;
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
const cards = `[...document.querySelectorAll('#m-chat .card')].filter(c => c.querySelector('.card-k')?.textContent.includes('휴가 신청'))`;
const lastCard = () => ev(`(${cards}).pop()?.innerText || ''`);
const chatText = () => ev(`document.getElementById('m-chat')?.innerText || ''`);
const api = (path, method = 'GET', token = null) => ev(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:{Authorization:'Bearer '+(${JSON.stringify(token)}||localStorage.getItem('wh_token'))}}).then(r=>r.json())`);

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev(`document.querySelector('[data-act="login"][data-uid="u_me"]').click()`); await sleep(2500);

  // 1) 여러 날 복합: 12/2(수) 오후반차 ~ 12/3·12/4 종일 ~ 12/7(월) 오전반차 (주말 12/5·12/6 빠짐) = 연차 3일
  await say('/연차 12/2 오후 ~ 12/7 오전');
  ok((await chatText()).includes('my AI 제안') && !(await api('/leaves')).some(l => l.date === '2026-12-03'), '/연차 → 바로 저장하지 않고 제안 카드');
  await say('네');
  let t = await lastCard();
  ok(t.includes('12/2(수) 오후반차 ~ 12/7(월) 오전반차 연차 4일간 (3일)'), '여러 날 복합 신청 요약: ' + t.split('\n')[1]);
  ok(t.includes('12/3(목) 종일') && t.includes('12/4(금) 종일') && !t.includes('12/5'), '날짜별 내역(주말 제외)');
  ok(/연차 잔여 [\d.]+일/.test(t) && t.includes('이번 신청 3일') && /모두 승인되면 잔여 -?[\d.]+일/.test(t), '지금 잔여 · 이번 신청 · 승인 뒤 잔여 표시');
  ok(t.includes('신청 취소'), '[신청 취소] 버튼');
  await shot('leave-multi');

  // 2) 보상휴가 30분 단위
  await sayGo('/보상휴가 12/9 1.5시간 늦게출근');
  t = await lastCard();
  ok(t.includes('12/9(수) 보상휴가 1.5시간(출근 늦춤)') && t.includes('이번 신청 1.5시간'), '보상휴가 1.5시간(출근 늦춤) · 시간 단위 잔여');
  await say('/보상휴가 12/10 1.2시간');
  ok((await chatText()).includes('30분(0.5시간) 단위'), '30분 단위가 아니면 서버 안내');
  await say('/연차');
  ok((await chatText()).includes('언제 쓰실지 날짜를 알려 주세요'), '날짜 없으면 묻는다');

  // 3) [신청 취소] → 묶음 전체 취소
  await ev(`(${cards})[0].querySelector('[data-act="chat-lvcancel"]').click()`); await sleep(500);
  ok(await ev(`document.querySelector('.dlg-msg')?.textContent.includes('신청을 취소할까요')`), '취소 확인창');
  await ev(`document.querySelector('[data-dlg="yes"]').click()`); await sleep(1500);
  ok((await ev(`(${cards})[0].innerText`)).includes('취소함'), '카드 [신청 취소] → 취소함');
  const mine = await api('/leaves');
  ok(mine.filter(l => l.date >= '2026-12-02' && l.date <= '2026-12-07').every(l => l.status === '취소'), '서버: 4일 모두 취소');

  // 4) 관리자가 보상휴가 승인 → 본인 my AI 에 알림
  const comp = mine.find(l => l.date === '2026-12-09');
  const adm = await ev(`fetch('/auth/dev-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uid:'u_fm'})}).then(r=>r.json()).then(j=>j.token)`);
  const r = await api(`/admin/leaves/${comp.id}/approve`, 'POST', adm);
  ok(r.status === '승인', '관리자 승인');
  let got = false;
  for (let i = 0; i < 20 && !got; i++) { await sleep(700); got = (await chatText()).includes('휴가 승인'); }
  ok(got, '승인 알림이 my AI 대화에 도착(실시간)');
  await shot('leave-notice');

  // 5) 캘린더근태: 휴가 양식(끝일·첫날/끝날·시간 단위) · 내역 [취소]
  await ev(`[...document.querySelectorAll('#nav .tab')].find(b=>b.textContent.includes('캘린더근태')).click()`); await sleep(2500);
  ok(await ev(`['lv-d','lv-e','lv-h','lv-eh','lv-n','lv-p'].every(i => document.getElementById(i))`), '휴가 양식: 시작일·끝일·첫날·끝날·시간(30분)·시간 위치');
  ok(await ev(`document.getElementById('lv-h').innerText.includes('종일(8h)')`), '종일 길이는 근로제도 기준(주 40h → 8h)');
  ok(await ev(`!!document.querySelector('[data-act="leave-cancel"]')`), '내역에 [취소] 버튼(오늘 이후 승인 건)');
  await ev(`document.querySelector('.att-leave')?.scrollIntoView()`); await sleep(400);
  await shot('leave-att');

  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(n + '개 점검');
} finally {
  ws.close(); proc.kill();
}
