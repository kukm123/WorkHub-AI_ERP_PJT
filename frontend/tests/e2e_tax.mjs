// 홈택스 매입·매출 점검(실제 Edge + 이 스크립트가 띄우는 가짜 팝빌 서버, 요청 서명까지 확인): 권한 지정 → 연결 → 가져오기 → 대시보드 → 세금계산서 상세.
// 사용: 개발 서버(DEV_MODE=1, 새 데이터, DEV_CLOCK=2026-11-27T09:00:00+09:00, POPBILL_AUTH_URL·POPBILL_API_URL=http://localhost:9460)를 띄운 뒤
//   node frontend/tests/e2e_tax.mjs http://localhost:8000/ [스크린샷 폴더]
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9391;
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
const api = (path, method = 'GET', uid = null, body = null) => ev(`(async()=>{let tk=localStorage.getItem('wh_token'); const uid=${JSON.stringify(uid)}, body=${JSON.stringify(body)};
  if(uid) tk=(await (await fetch('/auth/dev-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uid})})).json()).token;
  return (await fetch(${JSON.stringify(path)},{method:'${method}',headers:{'Content-Type':'application/json',Authorization:'Bearer '+tk},...(body?{body:JSON.stringify(body)}:{})})).json()})()`);
const until = async (x, ms = 20000) => { for (let t = 0; t < ms; t += 250) { if (await ev(x).catch(() => false)) return true; await sleep(250); } return false; };


// ---------- 가짜 팝빌 ----------
const SECRET = Buffer.from('workhub-e2e-secret').toString('base64'), CORP = '1234567890';
const NAMES = ['한빛유통', '대성건설', '대한물류', '세진정밀 주식회사 서울중앙지점 아주 긴 거래처 이름', '누리헬스케어'];
const inv = (i, kind) => {
  const m = 1 + i % 11, d = `2026${String(m).padStart(2, '0')}${String(1 + i * 7 % 27).padStart(2, '0')}`, v = (kind === 'SELL' ? 3200000 : 1400000) + i * 137000, n = NAMES[i % 5];
  const me = ['1234567890', '우리회사'], you = [String(2208100000 + i % 5), n], [s, b] = kind === 'SELL' ? [me, you] : [you, me];
  return { ntsconfirmNum: (kind[0] + String(i).padStart(3, '0')).padEnd(24, '0'), writeDate: d, issueDate: d, sendDate: d, taxType: i % 9 ? '과세' : '면세', purposeType: '청구', modifyYN: i === 7, itemName: i % 2 ? '시스템 유지보수 용역' : '<b>개발</b> 용역',
    supplyCostTotal: String(v), taxTotal: String(i % 9 ? v / 10 : 0), totalAmount: String(i % 9 ? v * 1.1 : v), invoicerCorpNum: s[0], invoicerCorpName: s[1], invoicerCEOName: '김대표', invoiceeCorpNum: b[0], invoiceeType: '사업자', invoiceeCorpName: b[1], invoiceeCEOName: '이대표' };
};
const DB = { SELL: Array.from({ length: 60 }, (_, i) => inv(i, 'SELL')), BUY: Array.from({ length: 24 }, (_, i) => inv(i, 'BUY')) };
const jobs = {}; let failMsg = '', badSign = 0;
const fake = createServer((req, res) => {
  let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
    const u = new URL(req.url, 'http://x'), p = u.pathname.replace('/HomeTax/Taxinvoice', '').replace(/^\//, ''), q = u.searchParams, h = req.headers;
    const out = (d, s = 200) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
    if (u.pathname.endsWith('/Token')) {
      const t = `POST\n${createHash('sha256').update(body).digest('base64')}\n${h['x-lh-date']}\n*\n2.0\n${u.pathname}`;
      if (h.authorization !== 'LINKHUB E2ELINK ' + createHmac('sha256', Buffer.from(SECRET, 'base64')).update(t).digest('base64')) { badSign++; return out({ code: -99010001, message: '인증 실패' }, 400); }
      return out({ session_token: 'tok', expiration: '2099-01-01T00:00:00.000Z' });
    }
    if (u.pathname === '/Join') return out({ code: 1, message: 'ok' });
    if (h.authorization !== 'Bearer tok') return out({ code: -1, message: '토큰 없음' }, 401);
    if (p === 'SELL' || p === 'BUY') { const j = String(Object.keys(jobs).length + 1).padStart(18, '0'); jobs[j] = { kind: p, a: q.get('SDate'), b: q.get('EDate') }; return out({ jobID: j }); }
    if (p.endsWith('/State')) return out(failMsg ? { jobState: 3, errorCode: -11000001, errorReason: failMsg } : { jobState: 3, errorCode: 1 });
    if (jobs[p]) { const j = jobs[p]; return out({ pageCount: 1, list: DB[j.kind].filter(r => r.sendDate >= j.a && r.sendDate <= j.b) }); }
    if (p === 'DeptUser/Check') return out({ code: 1, message: '로그인 성공' });
    if (p.length === 24) { const r = [...DB.SELL, ...DB.BUY].find(x => x.ntsconfirmNum === p); return out({ ...r, invoicerAddr: '서울시 중구 세종대로 1', invoicerBizType: '서비스', invoicerBizClass: '소프트웨어', remark1: '11월분', modifyCode: r.modifyYN ? 2 : null,
      detailList: [{ purchaseDT: r.writeDate, itemName: r.itemName, spec: '월', qty: '1', unitCost: r.supplyCostTotal, supplyCost: r.supplyCostTotal, tax: r.taxTotal }] }); }
    out({ code: -1, message: '모르는 요청 ' + p }, 400);
  });
}).listen(9460);

const click = async (x, w = 700) => { await ev(`document.querySelector(${JSON.stringify(x)}).click()`); await sleep(w); };
const setv = (x, v, n = 'input') => ev(`(()=>{const e=document.querySelector(${JSON.stringify(x)}); e.focus(); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('${n}',{bubbles:true}))})()`);
const text = x => ev(`(document.querySelector(${JSON.stringify(x)})?.innerText || '').replace(/\\s+/g, ' ')`);
const size = async (w, h, m) => { await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: m }); await sleep(500); };
const login = async uid => { await ev('localStorage.clear(); sessionStorage.clear()'); await send('Page.navigate', { url: URL_ }); const b = `document.querySelector('[data-act="login"][data-uid="${uid}"]')`; await until('!!' + b); await ev(b + '.click()'); await until(`!!document.querySelector('#nav [data-id="set"]')`); await sleep(1000); };
const openConf = async () => { await click('#nav [data-id="set"]', 1200); await click('[data-act="set-sub"][data-id="mcp"]', 1000); };
const openDash = async () => { await click('#nav [data-id="dash"]', 1200); if (await ev(`!!document.querySelector('[data-act="dash-tab"][data-id="tax"]')`)) await click('[data-act="dash-tab"][data-id="tax"]', 1000); };
const fits = () => ev(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.tx,.tx-list,.tx-view,.tx-body')].every(e => e.scrollWidth <= e.clientWidth + 1) && [...document.querySelectorAll('.tx .kpi-v')].every(e => e.scrollWidth <= e.clientWidth + 1)`);

try {
  await send('Runtime.enable'); await send('Page.enable'); await size(1400, 950, false);
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await login('u_me');
  ok(!await ev(`!!document.querySelector('#nav [data-id="dash"]')`), '일반 직원: 대시보드 탭 없음');
  await openConf(); ok(!await ev(`!!document.querySelector('[data-act="conn-tab"][data-id="tax"]')`), '일반 직원: 홈택스 설정 없음');
  await login('u_fm'); await openConf(); ok(!await ev(`!!document.querySelector('[data-act="conn-tab"][data-id="tax"]')`), '전사 관리자: 연결 설정은 없음(조회만)');
  await openDash(); ok(/아직 연결되지 않았습니다/.test(await text('.tx')) && /요청하세요/.test(await text('.tx')), '연결 전에는 가짜 숫자 대신 안내');

  await login('u_owner'); await openConf(); await click('[data-act="conn-tab"][data-id="tax"]', 1000);
  await setv('#tx-pick', 'u_me', 'change'); await click('[data-act="tx-mgr"][data-on="1"]', 1000);
  ok(await ev(`!!document.querySelector('[data-act="tx-mgr"][data-id="u_me"][data-on="0"]')`), '소유자: 담당자 지정'); await shot('conf-empty');

  await login('u_me'); await openConf(); await click('[data-act="conn-tab"][data-id="tax"]', 1000);
  ok(await ev(`!!document.getElementById('tx-link_id') && !document.getElementById('tx-pick')`), '담당자: 연결 설정 가능, 담당자 지정은 불가');
  await setv('#tx-link_id', 'E2ELINK'); await setv('#tx-secret', SECRET); await setv('#tx-corp', '123-45-67890'); await click('[data-act="tx-save"]', 1000);
  const saved = await ev('document.body.innerHTML'); ok(!saved.includes(SECRET) && saved.includes(SECRET.slice(-4)) && saved.includes('123-45-67890'), '저장 뒤 비밀키는 끝 4자리만');
  await click('[data-act="tx-test"]', 1500); ok(await ev(`document.querySelectorAll('#conn-body .chip.ok').length`) >= 4 && !badSign, '연결 확인 3단계 정상(서명 일치)');
  await click('[data-act="tx-sync"]', 500); ok(await until(`document.getElementById('conn-body').innerText.includes('84건')`), '지금 가져오기: 84건 저장'); await shot('conf');

  await click('#nav [data-id="dash"]', 1500);
  ok(await ev(`document.querySelectorAll('[data-act="dash-tab"]').length`) === 1, '담당자: 대시보드는 매입/매출 탭만');
  const want = DB.SELL.reduce((a, r) => a + +r.supplyCostTotal, 0).toLocaleString('ko-KR') + '원';
  ok(await ev(`document.querySelector('.tx .kpi-v').title`) === want, '연 매출 합계 = 원본 합계 ' + want);
  ok(await ev(`document.querySelectorAll('.tx-row').length`) === 50 && await fits(), '목록 50건씩, 넘침 없음'); await shot('dash');
  await click('[data-act="tx-page"][data-k="1"]'); ok(await ev(`document.querySelectorAll('.tx-row').length`) === 34, '다음 쪽');
  await click('.tx-m:nth-child(3)'); const mar = await ev(`document.querySelectorAll('.tx-row').length`); ok(mar === [...DB.SELL, ...DB.BUY].filter(r => r.writeDate.startsWith('202603')).length, '막대를 누르면 그 달만 ' + mar);
  await click('[data-act="tx-kind"][data-k="BUY"]'); ok(await ev(`[...document.querySelectorAll('.tx-row')].every(e => e.innerText.includes('매입'))`), '매입만');
  await click('[data-act="tx-kind"][data-k=""]'); await setv('#tx-month', '0', 'change'); await sleep(600); await setv('#tx-q', '대성건설', 'change'); await sleep(800);
  ok(await ev(`(()=>{const r=[...document.querySelectorAll('.tx-row')]; return r.length>5 && r.every(e => e.innerText.includes('대성건설'))})()`), '거래처 검색');
  await setv('#tx-q', 'S007000', 'change'); await sleep(800); await click('.tx-row', 1200);
  const v = await text('.tx-view'); ok(/승인번호 S007/.test(v) && /시스템 유지보수 용역/.test(v) && /수정 세금계산서 공급가액 변동/.test(v) && /서울시 중구/.test(v), '세금계산서 상세: 양쪽 사업자·금액·품목·수정 사유'); ok(await fits(), '상세: 넘침 없음'); await shot('detail');
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(500); ok(!await ev(`!!document.querySelector('.tx-view')`), 'Esc 로 닫힘');
  await setv('#tx-q', '', 'change'); await sleep(600); await click('[data-act="tx-table"]'); ok(await ev(`document.querySelectorAll('.tx tbody tr').length`) === 12, '월별 표로 보기'); await click('[data-act="tx-table"]');

  failMsg = '홈택스 로그인 실패'; await click('[data-act="tx-sync"]', 2000);
  ok(/마지막 갱신 실패.*홈택스 로그인 실패/.test(await text('.tx')) && await ev(`document.querySelectorAll('.tx-row').length`) === 50, '실패하면 이유를 보이고 기존 자료는 유지'); failMsg = '';
  DB.SELL.push(inv(65, 'SELL')); DB.SELL.at(-1).sendDate = '20261126'; await click('[data-act="tx-sync"]', 2500); ok(/61건/.test(await text('.tx .kpis')) && !/갱신 실패/.test(await text('.tx')), '다시 가져오면 새 건만 더해짐');

  for (const w of [360, 820]) { await size(w, 780, true); ok(await fits(), `${w}px: 넘침 없음`); await shot('m' + w); }
  await size(360, 780, true); await ev(`document.querySelector('.tx-list').scrollIntoView()`); await sleep(300); await shot('m-list'); await click('.tx-row', 1000); ok(await fits(), '휴대폰 상세: 넘침 없음'); await shot('m-detail'); await click('#tx-x');
  await size(1400, 950, false); await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }); await sleep(300); await shot('dark'); await send('Emulation.setEmulatedMedia', { features: [] });
  await login('u_fm'); await openDash(); ok(await ev(`document.querySelectorAll('.tx-row').length`) === 50 && !await ev(`!!document.querySelector('[data-act="tx-sync"]')`), '전사 관리자: 조회만 가능');
  for (const t of ['att', 'sales', 'pjt', 'stock']) { await click(`[data-act="dash-tab"][data-id="${t}"]`); }
  ok(!errors.length, '화면 오류 없음 ' + errors.slice(0, 3).join(' / '));
} catch (e) { ok(false, '중단: ' + e.message); await shot('fail'); }
console.log(`${n}개 확인`);
fake.close(); ws.close(); proc.kill(); process.exit(process.exitCode || 0);
