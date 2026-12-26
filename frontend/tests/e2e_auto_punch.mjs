// 자동 출퇴근 A안(v4.43) 점검(실제 Edge): /자동출퇴근 설정 카드·말로 바꾸는 예시 → 설정 저장(개인 절대 시각) →
// 알림을 눌러 열린 것처럼 ?auto=in 으로 열기: 사업장 밖(부산) = 기록 안 함 + 직접 기록 버튼 / 본사 = 자동 출근 + [취소] /
// 등록 거래처(GPS 덮어쓰기) = 직출근 / 앱이 화면에 있을 때의 확인(tick) / 정보 패널의 '자동' 표시·취소.
// 사용: 개발 서버(DEV_MODE=1, 새 데이터, DEV_CLOCK=2026-11-27T08:00:00+09:00)를 띄운 뒤 node frontend/tests/e2e_auto_punch.mjs http://localhost:8000/
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const CLIENT = { latitude: 37.5219, longitude: 126.9245, accuracy: 10 };     // 한빛유통 본사(등록 거래처)
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9351', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9351/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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
const sendText = async (t, wait = 1200) => { await typeInp(t); await click('[data-act="chat-send"]', wait); };
const until = async (fn, ms = 8000) => { for (let t = 0; t < ms; t += 250) { if (await fn()) return true; await sleep(250); } return false; };
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };
const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json',Authorization:'Bearer '+localStorage.getItem('wh_token')},body:${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'}}).then(r=>r.json())`);
const clock = t => api('POST', '/dev/clock', { now: t });
const setPos = p => ev(`import('./js/core/positions.js').then(m=>{m.sel.pos=${JSON.stringify(p)};return true})`);
const openAuto = async (kind, pos) => {
  await send('Page.navigate', { url: URL_ + '?auto=' + kind + (pos ? '&pos=' + pos : '') });   // 시연 위치는 주소로(개발 모드)
  await sleep(pos === 'gps' ? 7000 : 3000);   // 실제 GPS(v4.90): 정확한 측정이 들어온 뒤 표본을 더 모으는 시간(최대 3초)까지 기다린다
};

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ + '?sim=1' }); await sleep(1500);   // 시연 위치(개발 모드)
  await click('[data-act="login"][data-uid="u_owner"]', 2000);
  await clock('2026-11-27T08:00:00');
  await click('[data-act="page"][data-id="set"]', 600); await click('[data-act="page"][data-id="my"]', 1200);

  // 1) 설정 카드 + 말로 바꾸는 예시
  ok(await ev(`[...document.querySelectorAll('[data-act="chat-chip"][data-menu="punch"]')].length===1`), '퀵버튼 [출퇴근] 있음');
  await click('[data-act="chat-chip"][data-menu="punch"]', 300);
  await click('[data-act="chat-chip"][data-cmd="/자동출퇴근"]', 1500);
  let c = await chat();
  ok(c.includes('자동 출퇴근: 꺼짐') && c.includes('출근 확인: 08:30~09:00 · 5분마다') && c.includes('퇴근 확인: 17:30~18:30 · 10분마다'), '[자동 출퇴근] → 설정 카드(회사 기본값: 출근 -30~0/5, 퇴근 -30~+30/10)');
  ok(c.includes('나는 8시 30분부터 10분 단위로 확인해줘') && c.includes('(관리자)'), '말로 바꾸기 예시가 보임(관리자는 회사 기본값 예시 포함)');
  await click('[data-act="chat-chip"][data-cmd="나는 8시 30분부터 10분 단위로 확인해줘"]', 300);
  ok((await ev(`document.getElementById('inp').value`)) === '나는 8시 30분부터 10분 단위로 확인해줘', '예시를 누르면 입력창에 채워짐(보내면 AI 가 설정 명령으로 바꿈)');
  await typeInp('');

  // 2) 설정 저장(개인 절대 시각)
  await sendText('/자동출퇴근 켜기 출근=08:30~/10', 1500);
  c = await chat();
  ok(c.includes('my AI 제안') && c.includes('아직 실행되지 않았습니다') && !c.includes('저장함'), '인자 있는 /자동출퇴근 → 바로 저장하지 않고 제안 카드(전 → 후)');
  await sendText('네', 1500);
  c = await chat();
  ok(c.includes('저장함') && c.includes('자동 출퇴근: 켜짐') && c.includes('출근 확인: 08:30~09:00 · 10분마다'), '/자동출퇴근 켜기 출근=08:30~/10 → 저장(전 → 후 표시)');
  await sendText('/자동출퇴근 출근=-30~0/7', 1200);
  ok((await chat()).includes('5~30분'), '잘못된 간격(7분)은 거절 + 이유 안내');

  // 3) 알림을 눌러 열기(?auto=in) — 구간 전(08:00): 시간 아님 안내 + 직접 기록 버튼
  await openAuto('in');
  c = await chat();
  ok(c.includes('자동 출근 알림으로 열었습니다') && c.includes('확인 시간(08:30~09:00)이 아닙니다'), '구간 밖에 열면 기록하지 않고 시간 안내');
  ok(!(await ev('location.search')).includes('auto='), '주소의 ?auto= 표시는 지움(새로 고침해도 다시 실행되지 않음)');

  // 4) 구간 안 · 사업장 밖(부산) → 기록 안 함 + [출근]/[직출근] 버튼
  await clock('2026-11-27T08:40:00');
  await openAuto('in', 'bs');
  c = await chat();
  ok(c.includes('자동 출근 · 기록 안 됨') && c.includes('자동 출근이 안 되는 위치') && c.includes('직접 기록'), '사업장·거래처 밖 → "수동으로 하세요" 안내');
  ok(await ev(`!!document.querySelector('[data-act="chat-chip"][data-cmd="/직출근"][data-send="1"]')`), '안내 카드에 [직출근] 바로 버튼');
  const day0 = await api('GET', '/attendance/day');
  ok(day0.punches.length === 0, '기록은 남지 않음');

  // 5) 본사 → 자동 출근 + [취소]
  await openAuto('in', 'hq');
  c = await chat();
  ok(c.includes('자동 출근') && /08:4\d 출근 기록/.test(c) && c.includes('사업장 반경 안'), '본사 반경 안 → 자동 출근 기록');
  ok((await panel()).includes('자동'), '정보 패널 오늘 기록에 "자동" 표시');
  const p1 = (await api('GET', '/attendance/day')).punches[0];
  ok(p1.auto === 'A' && p1.kind === 'in', '서버 기록: auto=A, 출근');
  await click(`[data-act="auto-cancel"][data-mid]`, 800);
  await click('.dlg [data-dlg="yes"]', 1500);      // 디자인 확인창
  c = await chat();
  ok(c.includes('자동 기록을 취소했습니다') && c.includes('취소함'), '카드 [취소] → 취소(확인창 수락)');
  const d1 = await api('GET', '/attendance/day');
  ok(d1.punches.length === 1 && d1.punches[0].status === '취소' && !d1.open, '기록은 "취소"로 남고 산정에서 빠짐(근무 중 아님)');
  ok((await panel()).includes('취소'), '정보 패널에 "취소" 표시');

  // 6) 등록 거래처(실제 GPS 자리에 거래처 좌표) → 직출근(관리자 확인 대기)
  await send('Browser.grantPermissions', { permissions: ['geolocation'], origin: new URL(URL_).origin });
  await send('Emulation.setGeolocationOverride', CLIENT);
  await openAuto('in', 'gps');
  c = await chat();
  ok(c.includes('직출근 기록') && c.includes('한빛유통') && c.includes('관리자 확인 대기'), '등록 거래처 → 직출근으로 자동 기록(거래처 이름)');
  const d2 = await api('GET', '/attendance/day');
  const p2 = d2.punches.find(p => p.status !== '취소');
  ok(p2?.kind === 'dirIn' && p2.auto === 'A' && p2.client === '한빛유통 본사', '서버 기록: 직출근 · 거래처 · auto=A');
  // 정보 패널의 [취소]
  await click(`.m-right [data-act="auto-cancel"][data-id="${p2.id}"]`, 800);
  await click('.dlg [data-dlg="yes"]', 1500);      // 디자인 확인창
  ok((await api('GET', '/attendance/day')).punches.every(p => p.status === '취소'), '정보 패널 [취소]로도 취소');

  // 7) 앱이 화면에 있을 때 확인(tick): 구간 안 · 본사 → 조용히 자동 출근
  await setPos('hq');
  const k = await ev(`import('./js/chat/auto.js').then(m=>m.tick())`);
  await sleep(800);
  ok(k === 'in' && (await api('GET', '/attendance/day')).punches.some(p => p.status !== '취소' && p.auto === 'A'), '화면 확인(tick) → 간격이 지나면 자동 출근');
  ok((await ev(`import('./js/chat/auto.js').then(m=>m.tick())`)) === null, '이미 출근했으면 다시 시도하지 않음');

  // 8) 퇴근: 구간(17:30~18:30) 안 · 본사 → 자동 퇴근
  await clock('2026-11-27T18:05:00');
  await openAuto('out', 'hq');
  c = await chat();
  ok(/18:0\d 퇴근 기록/.test(c), '?auto=out → 자동 퇴근');
  ok(!(await api('GET', '/attendance/day')).open, '퇴근 후 근무 중 아님');

  // 9) 알림 모듈·서비스 워커
  ok(['off', 'denied', 'unsupported', 'on'].includes(await ev(`import('./js/core/push.js').then(m=>m.state())`)), '이 기기 알림 상태 확인 가능');
  ok((await api('GET', '/push/key')).key?.length > 80, 'VAPID 공개키 받음');
  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
} catch (e) {
  ok(false, '예외: ' + e.message);
} finally {
  console.log(`${n}개 점검`);
  ws.close(); proc.kill();
  process.exit();
}
