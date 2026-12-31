// v5.7c 비용 구조 생키·연결 워터폴(실제 Edge, 새 데이터 로컬 서버, 읽기만): 관리자 대시보드 PJT 탭의 연간 항목·부서·사람 생키와 이어지는 워터폴,
// PJT수행 [흐름 보기] 창(총예산 → 항목 → 집행/잔여, 항목 → 배정·원장 사용·잔여). 권한·휴대폰 폭·원 단위 쉼표를 본다. 저장하는 버튼은 누르지 않는다.
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터, DEV_CLOCK=2026-11-27T09:00:00+09:00) → node frontend/tests/e2e_costflow.mjs http://localhost:8000/ [스크린샷 폴더]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9401;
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
try {
  await send('Runtime.enable'); await send('Page.enable');
  await size(1400, 900, false);
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await login('u_owner');
  await click('#nav [data-id="dash"]', 1800); await click('[data-act="dash-tab"][data-id="pjt"]', 1000);
  const cf = await api('/admin/dashboard/cost-flow?year=2026');
  const allocSum = cf.projects.reduce((a, p) => a + p.alloc, 0);

  // 1·2) 연간 생키: 항목 합계 = 그해 착수 프로젝트 배정액 합계, 기준 표시, 해를 넘기는 프로젝트는 착수 연도에만
  ok(await ev(`document.querySelectorAll('.cf .flow-svg').length === 3`), '비용 구조: 생키 3개(연간 항목·부서·부서→사람)');
  const t = await txt('.cf');
  ok(t.includes('배정액 기준 · 착수일 연도 기준') && t.includes('2026년 프로젝트 비용'), '"착수일 연도 기준" 표시');
  ok(cf.total === allocSum && cf.items.reduce((a, i) => a + i.alloc, 0) === allocSum, `항목 합계 = 착수 프로젝트 배정액 합계(${allocSum.toLocaleString('ko-KR')}원)`);
  ok(t.includes(allocSum.toLocaleString('ko-KR') + '원') && !/만원|억/.test(t), '합계가 원 단위 쉼표(만원·억 줄임 없음)');
  ok(cf.projects.some(p => p.code === 'PJT-2026-014' && p.end.startsWith('2027')), '해를 넘기는 통합 ERP 고도화가 2026(착수 연도)에 들어감');
  ok(!cf.items.some(i => i.k === 'etc') && !t.includes('기타비용'), '예전 4항목 프로젝트뿐 → 기타비용 노드 없음');
  ok(!/매출|수주|이익/.test(t.replace('프로젝트 매출이 없어 이익은 계산하지 않습니다. 매출/수주 더미·홈택스 매출은 쓰지 않습니다.', '')), '매출·수주·이익 값은 쓰지 않음');
  await shot('dash-cf');
  await click('[data-act="cf-year"][data-id="2027"]', 1200);
  ok((await txt('.cf')).includes('2027년에 착수한 프로젝트가 없습니다'), '2027년(다음 해): 그해 착수 프로젝트 없음 — 통합 ERP 고도화는 들어가지 않음');
  await click('[data-act="cf-year"][data-id="2026"]', 1200);
  // 3) 항목 노드 → 프로젝트별 구성 → 프로젝트 → 예산 흐름 창
  await click('.cf g.fl-node[data-act="cf-item"][data-id="i:labor"]', 900);
  ok(await ev(`!!document.querySelector('.cf g.fl-node.sel[data-id="i:labor"]')`), '누른 노드에 선택 표시');
  const wf = await txt('.cf .fl-sub');
  const lab = cf.items.find(i => i.k === 'labor');
  ok(wf.includes('인건비 · 프로젝트별 배정액') && lab.projects.every(p => wf.includes(p.code)) && wf.includes('합계') && wf.includes(lab.alloc.toLocaleString('ko-KR') + '원'), '인건비 → 프로젝트별 구성 막대 + 합계');
  await click('.cf .fl-sub .wf-row[data-act="cf-pjt"][data-id="p_demo1"]', 1800);
  ok(await ev(`!!document.querySelector('.fl-modal .flow-svg')`) && (await txt('.fl-modal')).includes('총예산') && (await txt('.fl-modal')).includes('집행'), '프로젝트 막대 → 그 프로젝트 예산 흐름 생키(총예산 → 항목 → 집행/잔여)');
  await click('.fl-modal g.fl-node[data-fl="item"][data-id="labor"]', 600);
  let m = await txt('.fl-modal .fl-sub');
  ok(m.includes('배정') && m.includes('기존 집행(이관)') && m.includes('잔여') && m.includes('46,000,000원'), '항목 → 배정 → 원장 사용(기존 집행(이관)) → 잔여 워터폴');
  await click('.fl-modal [data-fl="view"][data-id="month"]', 400);
  ok((await txt('.fl-modal .fl-sub')).includes('2026년 9월 사용'), '월별 보기(원장 사용 줄이 있을 때)');
  await shot('pjt-flow');
  await click('.fl-modal [data-fl="close"]', 400);
  ok(!await ev(`!!document.querySelector('.fl-modal')`), '닫기');
  // 7) 완료 프로젝트: 잔여(완료 정산 반납), 사용액은 기존 화면과 같음
  await click('.cf tr[data-act="cf-pjt"][data-id="p_demo0"]', 1800);
  await click('.fl-modal g.fl-node[data-fl="item"][data-id="labor"]', 600);
  m = await txt('.fl-modal');
  const d0 = await api('/projects/p_demo0');
  ok(m.includes('잔여(완료 정산 반납)') && m.includes('반납'), '완료 프로젝트: 잔여(완료 정산 반납)');
  ok(m.includes(d0.budget.find(b => b.k === 'labor').spent.toLocaleString('ko-KR') + '원'), '사용액은 프로젝트 상세(budget.spent)와 같음');
  await click('.fl-modal [data-fl="close"]', 400);
  // 4·5) 부서별 인건비: 합계, 부서 → 사람 → 프로젝트
  const people = cf.people.reduce((a, p) => a + p.cost, 0);
  ok(cf.labor_total === people && cf.depts.reduce((a, d) => a + d.cost, 0) === people && (await txt('.cf')).includes(people.toLocaleString('ko-KR') + '원'), '부서별 인건비 합계 = 투입 인력 계획 인건비 합계');
  const dept = cf.depts[0];
  await click(`.cf g.fl-node[data-act="cf-dept"][data-id="d:${dept.name}"]`, 900);
  let sub = await ev(`[...document.querySelectorAll('.cf .fl-sub')].map(x=>x.innerText).join('|')`);
  ok(sub.includes(`${dept.name} · 사람별 인건비`) && cf.people.filter(p => p.dept === dept.name).every(p => sub.includes(p.name)), '부서 → 그 부서 사람 인건비');
  const pe = cf.people.find(p => p.dept === dept.name);
  await click(`.cf .wf-row[data-act="cf-person"][data-id="${pe.uid}"]`, 900);
  sub = await ev(`[...document.querySelectorAll('.cf .fl-sub')].map(x=>x.innerText).join('|')`);
  ok(sub.includes(`${pe.name} · 프로젝트별 인건비`) && pe.projects.every(p => sub.includes(p.code)), '사람 → 프로젝트별 인건비');
  await shot('dash-dept');
  // 10) 휴대폰 폭: 생키는 가로 스크롤(잘리지 않음), 흐름 창은 전체 화면
  await size(390, 860, true); await sleep(600);
  ok(await ev(`[...document.querySelectorAll('.cf .flow-scroll')].every(s => s.scrollWidth >= s.clientWidth && getComputedStyle(s).overflowX === 'auto')`) && await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), '휴대폰: 생키는 상자 안 가로 스크롤, 화면은 넘치지 않음');
  await shot('dash-mobile', 390);
  await click('.cf tr[data-act="cf-pjt"][data-id="p_demo1"]', 1800);
  ok(await ev(`Math.abs(document.querySelector('.fl-modal').getBoundingClientRect().width - innerWidth) < 2`), '휴대폰: 흐름 창 전체 화면');
  await shot('flow-mobile', 390);
  await click('.fl-modal [data-fl="close"]', 400);
  await size(1400, 900, false);
  // 9) 권한: 조직 관리자 → 새 차트 API 403·대시보드 없음
  await login('u_tl');
  ok(!await ev(`!!document.querySelector('#nav [data-id="dash"]')`) && (await ev(`fetch('/admin/dashboard/cost-flow?year=2026',{headers:{Authorization:'Bearer '+localStorage.getItem('wh_token')}}).then(r=>r.status)`)) === 403, '조직 관리자: 대시보드·비용 구조 볼 수 없음(403)');
  // 6) PJT수행 [흐름 보기]
  await login('u_me');
  await click('[data-act="page"][data-id="pjt"]', 1500); await click('[data-act="pjt-open"][data-id="p_demo1"]', 1800);
  await ev(`(()=>{const b=document.querySelector('[data-act="pd-close"][data-esc]'); if(b) b.click();})()`); await sleep(500);
  ok(await ev(`!!document.querySelector('[data-act="pjt-flow"]')`), 'PJT수행 예산 제목 옆 [흐름 보기]');
  await click('[data-act="pjt-flow"]', 1800);
  ok((await txt('.fl-modal')).includes('예산 흐름 · 통합 ERP 고도화') && await ev(`document.querySelectorAll('.fl-modal g.fl-node').length === 7`), '[흐름 보기] → 총예산·항목 4·집행·잔여 노드');
  await click('.fl-modal [data-fl="close"]', 400);

  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(n + '개 점검');
} finally {
  ws.close(); proc.kill();
}
