// 퇴근 정정(v4.51) 점검(실제 Edge): 지난 날 출근이 열린 채 출근 → 철야/퇴근 누락 질문 → 퇴근 시각 입력 → 관리자 확인 대기 → 이어서 출근 /
// 관리자 확정 후 반영 / 철야 → 요약 카드에 넘어온 퇴근 + [퇴근 시각 정정] / 말로 요청(일반 챗봇 규칙).
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터)를 띄운 뒤 node frontend/tests/e2e_fix_out.mjs http://localhost:8000/
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9361', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9361/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pend = {}; const errors = [];
ws.addEventListener('message', m => {
  const d = JSON.parse(m.data);
  if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; }
  if (d.method === 'Runtime.exceptionThrown') { const x = d.params.exceptionDetails; errors.push((x.exception?.description || x.text) + ' @' + (x.url || x.scriptId) + ':' + x.lineNumber); }
  if (d.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true });
});
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
const click = async (sel, wait = 500) => { const r = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`); if (!r) throw new Error('없음: ' + sel); await sleep(wait); };
const chat = () => ev(`document.getElementById('m-chat')?.innerText || ''`);
const panel = () => ev(`document.querySelector('.m-right')?.textContent || ''`);
const typeInp = async t => { await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(t)}; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(150); };
const sendText = async (t, wait = 1500) => { await typeInp(t); await click('[data-act="chat-send"]', wait); };
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };
const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json',Authorization:'Bearer '+localStorage.getItem('wh_token')},body:${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'}}).then(r=>r.json())`);
const clock = async t => { await api('POST', '/dev/clock', { now: t }); await send('Page.reload'); await sleep(2500); };   // 개발 시계를 건너뛰면 새로 고침(탭 캐시·날짜 다시 맞춤)
const last = sel => ev(`(()=>{const a=[...document.querySelectorAll(${JSON.stringify(sel)})]; const e=a.pop(); if(!e) return false; e.click(); return true;})()`).then(async r => { if (!r) throw new Error('없음: ' + sel); await sleep(1200); });
const setFx = async (f, v) => { await ev(`(()=>{const e=[...document.querySelectorAll('[data-fx][data-f="${f}"]')].pop(); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('${f === 'date' ? 'change' : 'input'}',{bubbles:true}));})()`); await sleep(200); };
const row = async (mon, day) => (await api('GET', '/attendance/week?mon=' + mon)).rows.find(r => r.day === day);

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await click('[data-act="login"][data-uid="u_owner"]', 2000);
  await clock('2026-12-05T10:15:00');

  // 1) 12/5 10:15 출근(PC: 시간만) → 퇴근 없이 다음 날
  await sendText('/출근'); await last('[data-act="chat-ask"][data-do="yes"]');
  ok((await api('GET', '/attendance/day')).open?.t.startsWith('2026-12-05T10:15'), '12/5 10:15 출근(시간만)');
  await clock('2026-12-06T10:26:00');
  await sendText('/출근');
  let c = await chat();
  ok(c.includes('12/5(토) 10:15 출근 후 퇴근 기록이 없습니다') && c.includes('철야였어요') && c.includes('퇴근을 못 찍었어요'), '다음 날 출근 → 철야/퇴근 누락 질문');

  // 2) 퇴근 누락 → 시각 입력 → 정정 요청 → 이어서 오늘 출근
  await last('[data-act="chat-miss"][data-do="miss"]');
  c = await chat();
  ok(c.includes('퇴근 정정 · 관리자 확인') && c.includes('12/5(토) 10:15 출근의 실제 퇴근 시각'), '[퇴근을 못 찍었어요] → 퇴근 시각 입력 카드');
  await setFx('time', '10:00'); await last('[data-act="chat-fix"][data-do="send"]');
  ok((await chat()).includes('보다 뒤여야 합니다'), '출근 전 시각은 거절');
  await setFx('time', '17:00'); await last('[data-act="chat-fix"][data-do="send"]');
  c = await chat();
  ok(c.includes('12/5(토) 17:00 으로 정정 요청했습니다') && c.includes('관리자 확인 대기'), '정정 요청 → 관리자 확인 대기');
  ok(/출근 시간을 기록하시겠습니까/.test(c.split('정정 요청했습니다').pop()), '이어서 오늘 출근 확인 카드');
  await last('[data-act="chat-ask"][data-do="yes"]');
  let d = await api('GET', '/attendance/day');
  ok(d.open?.t.startsWith('2026-12-06T10:26') && !d.fix, '오늘 10:26 출근 기록됨');
  ok((await row('2026-11-30', '2026-12-05')).net === 0, '관리자 확인 전: 12/5 근무시간 계산 안 함');

  // 3) 관리자 화면: 퇴근 정정 표시 → 확정 → 12/5 = 10:15~17:00
  await click('[data-act="page"][data-id="set"]', 1500); await click('[data-act="set-sub"][data-id="admin"]', 1500);
  await click('[data-act="adm-grp"][data-id="att"]', 1500);
  if (await ev(`!!document.querySelector('[data-act="adm-tab"][data-id="chk"]')`)) await click('[data-act="adm-tab"][data-id="chk"]', 1500);
  const at = await ev(`document.getElementById('page')?.innerText || ''`);
  ok(at.includes('퇴근 정정') && at.includes('본인 입력(퇴근 누락)'), '관리자 근태 확인: 퇴근 정정 표시(기간 밖이어도)');
  const fx = (await api('GET', '/admin/attendance/pending')).pending.find(p => p.fix);
  ok(fx && fx.t.startsWith('2026-12-05T17:00'), '관리자 대기 목록에 정정 건');
  ok((await api('POST', `/admin/attendance/${fx.id}/confirm`)).status === '확정', '관리자 확정');
  const r5 = await row('2026-11-30', '2026-12-05');
  ok(r5.net > 0 && r5.t_out === 17 * 60, `확정 후 12/5 = 10:15~17:00 (${(r5.net / 60).toFixed(1)}h)`);
  await click('[data-act="page"][data-id="my"]', 1500);

  // 4) 철야: 12/6 출근이 열린 채 12/7 09:00 → [철야였어요] → 지금 퇴근 → 요약에 넘어온 퇴근 표시 → 이어서 출근
  await clock('2026-12-07T09:00:00');
  await sendText('/출근');
  await last('[data-act="chat-miss"][data-do="night"]');
  await last('[data-act="chat-ask"][data-do="yes"]'); await sleep(800);
  c = await chat();
  ok(c.includes('12/6(일) 10:26 출근 → 12/7(월) 09:00 퇴근') && c.includes('출근한 날 근무로 계산합니다(철야)'), '철야 → 지금 퇴근 · 요약 카드에 넘어온 퇴근 표시');
  ok(/출근 시간을 기록하시겠습니까/.test(c.split('철야)').pop()), '이어서 오늘 출근 확인 카드');
  await last('[data-act="chat-ask"][data-do="yes"]');
  ok((await api('GET', '/attendance/day')).open?.t.startsWith('2026-12-07T09:00'), '12/7 09:00 출근');

  // 5) 요약 카드의 [퇴근 시각 정정] (이미 다음 날로 넘어간 퇴근)
  await last('[data-act="chat-fixstart"]');
  c = await chat();
  ok(c.includes('12/6(일) 10:26 출근의 실제 퇴근 시각') && c.includes('12/7(월) 09:00 기존 퇴근 앞'), '[퇴근 시각 정정] → 기존 퇴근 앞이어야 한다는 입력 카드');
  await setFx('time', '19:00'); await last('[data-act="chat-fix"][data-do="send"]');
  ok((await chat()).includes('12/6(일) 19:00 으로 정정 요청했습니다'), '넘어간 퇴근도 정정 요청');
  ok(!(await ev(`[...document.querySelectorAll('[data-act="chat-fixstart"]')].length`)), '요약 카드의 정정 버튼은 한 번만');

  // 6) 말로 요청(AI 없음 → 일반 챗봇 규칙) → /퇴근정정 → 대상 없음 안내
  await sendText('어제 퇴근 못 찍었어', 2500);
  ok((await chat()).includes('정정할 지난 퇴근이 없습니다'), '"어제 퇴근 못 찍었어" → /퇴근정정(이미 요청 → 대상 없음 안내)');
  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
} catch (e) {
  ok(false, '예외: ' + e.message);
} finally {
  console.log(`${n}개 점검`);
  ws.close(); proc.kill();
  process.exit();
}
