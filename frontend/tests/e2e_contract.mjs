// v5.8 계약서·급여(실제 Edge, 새 데이터 로컬 서버): 관리 › 직원 › 계약서(작성 → 확인 카드 → 저장 · 교부 · 계약서 보기·인쇄 버튼), 급여 상세(결근 확인 필요 → 반영 확인 카드),
// 관리 › 근태 › 급여 계산, 직원 업무 › 근태 › 내 계약·급여(간편 카드 · 내용 확인 카드), 조직 관리자 조회만, 휴대폰 카드·전체 화면 모달.
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터, DEV_CLOCK=2026-11-27T09:00:00+09:00) → node frontend/tests/e2e_contract.mjs http://localhost:8000/ [스크린샷 폴더]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9409;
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
const api = (path) => ev(`fetch(${JSON.stringify(path)},{headers:{Authorization:'Bearer '+localStorage.getItem('wh_token')}}).then(r=>r.json())`);
const click = async (sel, wait = 900) => { const r = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.dispatchEvent(new MouseEvent('click',{bubbles:true})); return true;})()`); if (!r) throw new Error('없음: ' + sel); await sleep(wait); };
const login = async uid => { if (await ev(`!!document.querySelector('[data-act="logout"]')`)) await click('[data-act="logout"]', 1500); await click(`[data-act="login"][data-uid="${uid}"]`, 2500); };
const txt = sel => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText || ''`);
const num = s => Number(String(s).replace(/[^0-9-]/g, '')) || 0;
const size = (w, h, mobile) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
const setv = (sel, v) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true})); return true;})()`);
const has = sel => ev(`!!document.querySelector(${JSON.stringify(sel)})`);
const change = (sel, v) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; if(e.type==='checkbox') e.checked=${JSON.stringify(v)}; else e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('change',{bubbles:true})); return true;})()`);
const admin = async (grp, tab) => {
  await click('[data-act="page"][data-id="set"]', 1200); await click('[data-act="set-sub"][data-id="admin"]', 1200);
  await click(`[data-act="adm-grp"][data-id="${grp}"]`, 1000); await click(`[data-act="adm-tab"][data-id="${tab}"]`, 1200);
};
const subTabs = () => ev(`[...document.querySelectorAll('.tabs-sub [data-act="adm-tab"]')].map(b=>b.textContent.replace(/\\d+$/,'').trim())`);
try {
  await send('Runtime.enable'); await send('Page.enable');
  await size(1400, 900, false);
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await login('u_owner');
  // 1) 탭 위치: 직원·근태 묶음 끝에 붙고 기존 순서는 그대로
  await admin('people', 'contract');
  ok(JSON.stringify(await subTabs()) === JSON.stringify(['가입 신청', '직원·인사정보', '관리자 지정', '계약서']), '직원 묶음: 기존 탭 순서 그대로 + 계약서');
  await click('[data-act="adm-grp"][data-id="att"]', 900);
  ok(JSON.stringify(await subTabs()) === JSON.stringify(['근태 확인', '근태 현황·마감', '연차 관리', '급여 계산']), '근태 묶음: 기존 탭 순서 그대로 + 급여 계산');
  await click('[data-act="adm-grp"][data-id="people"]', 900); await click('[data-act="adm-tab"][data-id="contract"]', 1000);
  ok((await txt('.ct-tbl')).includes('계약서가 없습니다'), '계약서 목록: 처음엔 없음');
  // 2) 작성: 인사정보에서 미리 채움 → 저장 전 확인 카드
  await click('[data-act="ct-new"][data-kind="labor"]', 1200);
  ok(await has('.ct-sheet'), '표준 근로계약서 작성 창');
  await change('.ct-sheet select[data-who="uid"]', 'u_fm'); await sleep(1200);
  ok(await ev(`document.querySelector('.ct-sheet [data-f="worker.name"]').value`) === '오지원' && await ev(`document.querySelector('.ct-sheet [data-f="hours.start"]').value`) === '09:00', '직원 고르면 인사정보로 성명·시업 미리 채움');
  ok((await txt('.ct-sheet')).includes('7·9·10·11 항목은 고용노동부 표준근로계약서 문구'), '7·9·10·11 고용노동부 문구 안내');
  await setv('.ct-sheet [data-f="employer.name"]', '(주)워크허브'); await setv('.ct-sheet [data-f="employer.ceo"]', '한대표');
  await change('.ct-sheet select[data-f="pay.basis"]', 'year'); await sleep(500);
  ok(await has('.ct-sheet [data-f="pay.divisor"]'), '년급 고르면 분할 수 칸');
  await change('.ct-sheet select[data-f="pay.basis"]', 'month'); await sleep(500);
  await setv('.ct-sheet [data-f="pay.amount"]', '3000000');
  await click('[data-act="ct-save"]', 1200);
  ok((await txt('.ct-sheet .st-confirm')).includes('아직 저장되지 않았습니다') && (await api('/contracts')).rows.length === 0, '[작성 중으로 저장] → 확인 카드만, 저장 안 됨');
  await click('[data-act="ct-card-ok"]', 1500);
  let rows = (await api('/contracts')).rows;
  ok(rows.length === 1 && rows[0].status === '작성 중' && rows[0].amount === 3000000, '[저장] → 작성 중 계약서');
  const fmHr = (await api('/admin/users')).find(u => u.id === 'u_fm').hr;
  ok(fmHr.wage === 18000, '인사정보 시급은 그대로');
  // 3) 교부
  await click('[data-act="ct-issue"]', 1200);
  ok((await txt('.ct-sheet .st-confirm')).includes('계약서 교부'), '[교부] → 확인 카드');
  await click('[data-act="ct-card-ok"]', 1500);
  rows = (await api('/contracts')).rows;
  ok(rows[0].status === '교부' && !(await has('.ct-sheet')) && (await txt('.ct-tbl')).includes('교부'), '교부 → 목록 상태 교부');
  await shot('contract-list');
  // 4) 계약서 보기(표준 양식 순서) · 인쇄 버튼
  await click('.ct-tbl [data-act="pv-doc"]', 1200);
  let t = await txt('.pv-modal');
  ok(t.includes('표준근로계약서') && t.indexOf('1. 근로계약기간') < t.indexOf('11. 기타') && t.includes('이 계약에 정함이 없는 사항은 근로기준법령에 의함') && t.includes('월급 : 3,000,000원'), '계약서 보기: 양식 순서·고용노동부 문구·임금');
  ok(await has('.pv-modal [data-act="pv-print"]') && t.includes('법적 전자서명이 아닙니다'), '[인쇄] 버튼 · 전자서명 아님 안내');
  await shot('contract-doc');
  await click('.pv-modal [data-act="pv-close"]', 600);
  // 5) 급여 상세: 결근 확인 필요 → [반영] 확인 카드
  await click('.ct-tbl [data-act="pv-pay"]', 1500);
  t = await txt('.pv-modal');
  ok(t.includes('3,000,000원') && t.includes('결근 확인 필요') && t.includes('계산 근거'), '급여 상세(월): 3,000,000원 · 결근 확인 필요 · 계산 근거');
  await click('.pv-modal [data-act="pv-abs"][data-day="2026-11-23"][data-dec="반영"]', 1000);
  ok((await txt('.pv-modal .pv-confirm')).includes('아직 저장되지 않았습니다'), '[반영] → 확인 카드');
  await click('.pv-modal [data-act="pv-card-ok"]', 1500);
  ok((await txt('.pv-modal')).includes('2,857,143원'), '결근 반영 → 3,000,000 × 20/21 = 2,857,143원');
  await click('.pv-modal [data-act="pv-unit"][data-unit="week"]', 1200);
  ok((await txt('.pv-modal .pv-per')).includes('2026-11-23 ~ 2026-11-29'), '주 단위 · 월~일');
  await click('.pv-modal [data-act="pv-nav"][data-n="-1"]', 1200);
  ok((await txt('.pv-modal .pv-per')).includes('2026-11-16'), '◀ 이전 주');
  ok(await ev(`(()=>{const r=[...document.querySelectorAll('.pv-tbl tbody tr')].find(x=>x.cells[0].textContent==='11-16'); return r && r.cells[2].textContent==='09:00' && r.cells[3].textContent==='18:00' && r.cells[9].textContent.includes('142,857원');})()`), '날짜 표: 11-16 출근 09:00 · 퇴근 18:00 · 142,857원');
  await shot('pay-detail');
  await click('.pv-modal [data-act="pv-close"]', 600);
  // 6) 급여 계산 탭
  await click('[data-act="adm-grp"][data-id="att"]', 900); await click('[data-act="adm-tab"][data-id="pay"]', 1500);
  t = await txt('.pay-tbl');
  ok(t.includes('오지원') && t.includes('2,857,143원') && t.includes('계약서 없음'), '급여 계산: 오지원 2,857,143원 · 다른 직원 계약서 없음');
  // 7) 프리랜서: 조항 미리 채움
  await click('[data-act="adm-grp"][data-id="people"]', 900); await click('[data-act="adm-tab"][data-id="contract"]', 1000);
  await click('[data-act="ct-new"][data-kind="free"]', 1200);
  ok((await ev(`document.querySelector('.ct-sheet [data-f="clauses"]').value`)).includes('제6조(비밀유지)') && (await txt('.ct-sheet')).includes('외부 인력 이름'), '프리랜서: 일반 참고 조항 미리 채움 · 외부 인력 이름 칸');
  await click('[data-act="ct-close"]', 500);
  // 8) 직원: 업무 › 근태 › 내 계약·급여 → [내용 확인] 확인 카드
  await login('u_fm');
  await click('[data-act="page"][data-id="att"]', 1500); await click('[data-act="att-sec"][data-id="att"]', 800);
  t = await txt('.pv-pane');
  ok(t.includes('내 계약·급여') && t.includes('오늘') && t.includes('이번 주') && t.includes('이번 달') && t.includes('올해') && t.includes('2,857,143원'), '내 계약·급여: 카드 4장 · 이번 달 2,857,143원');
  await click('.pv-pane [data-act="pv-doc"][data-ack="1"]', 1200);
  ok((await txt('.pv-modal .pv-confirm')).includes('계약서 내용 확인'), '[내용 확인] → 확인 카드');
  ok((await api('/me/contracts')).rows[0].status === '교부', '카드만으로는 기록 안 됨');
  await click('.pv-modal [data-act="pv-card-ok"]', 1500);
  ok((await api('/me/contracts')).rows[0].status === '본인 확인' && (await txt('.pv-modal')).includes('본인 확인'), '[내용 확인] → 본인 확인 기록');
  await click('.pv-modal [data-act="pv-close"]', 600);
  await shot('my-pay');
  // 9) 조직 관리자: 조회만, 담당 밖 계약 안 보임
  await login('u_tl');
  await admin('people', 'contract');
  ok(!(await has('[data-act="ct-new"]')) && (await txt('.ct-wrap')).includes('조회만') && (await txt('.ct-tbl')).includes('계약서가 없습니다'), '조직 관리자: 작성 버튼 없음 · 담당 밖(오지원) 계약 안 보임');
  await click('[data-act="adm-grp"][data-id="att"]', 900); await click('[data-act="adm-tab"][data-id="pay"]', 1500);
  ok(!(await txt('.pay-tbl')).includes('오지원') && (await txt('#adm-body')).includes('조회만'), '조직 관리자 급여 계산: 담당 직원만 · 조회만');
  // 10) 휴대폰: 간편 카드 · [자세히] 전체 화면 · 가로 넘침 없음
  await login('u_fm');
  await size(390, 844, true); await sleep(600);
  await click('[data-act="page"][data-id="att"]', 1500); await click('[data-act="att-sec"][data-id="att"]', 800);
  ok(await ev(`document.querySelector('.pv-pane').getClientRects().length>0`) && await ev(`document.documentElement.scrollWidth <= 392`), '휴대폰 근태: 내 계약·급여 보임 · 가로 넘침 없음');
  await shot('my-pay-mobile');
  await click('.pv-pane [data-act="pv-pay"]', 1500);
  ok(await ev(`(()=>{const m=document.querySelector('.pv-modal').getBoundingClientRect(); return m.width>=388 && m.height>=840;})()`), '휴대폰: [자세히] 전체 화면');
  ok(await ev(`getComputedStyle(document.querySelector('.pv-tbl thead')).display==='none'`) && await ev(`document.documentElement.scrollWidth <= 392`), '휴대폰: 날짜 표 카드형 · 가로 넘침 없음');
  await shot('pay-mobile');
  await click('.pv-modal [data-act="pv-close"]', 500);
  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(n + '개 점검');
} finally {
  ws.close(); proc.kill();
}
