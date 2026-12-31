// v5.7d 상주·비상주 프로젝트 인원 모집(실제 Edge, 새 데이터 로컬 서버): PJT수행 정보 영역 근무 형태·필요 인원(접기), 인원 모집 창(근무 형태·필요 인원 저장,
// 사내 후보 번호 목록·남은 투입율, 확인 카드 → 취소 / 투입 확정), 모집 건·외부 후보·참고 링크, 권한(PL·조직 관리자), PJT등록 근무 형태, 휴대폰 전체 화면.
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
const PORT = 9405;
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
const toastT = () => txt('#toast');
const pjt = async pid => {
  await click('[data-act="page"][data-id="pjt"]', 1500); await click(`[data-act="pjt-open"][data-id="${pid}"]`, 1800);
  await ev(`(()=>{const b=document.querySelector('[data-act="pd-close"][data-esc]'); if(b) b.click();})()`); await sleep(500);
};
const P2 = '/projects/p_demo2';
try {
  await send('Runtime.enable'); await send('Page.enable');
  await size(1400, 900, false);
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await login('u_jh');                                                     // p_demo2 PM
  await pjt('p_demo2');
  const r0 = (await api(P2)).roster;
  // 1) 기존 프로젝트: 미지정, 투입 인력 그대로
  ok((await txt('.m-right, aside[aria-label*="정보"], #pjt-right')).includes('근무 형태 미지정') || (await ev(`document.body.innerText.includes('근무 형태 미지정')`)), '프로젝트 정보: 근무 형태 미지정');
  ok(await ev(`document.body.innerText.includes('필요 인원이 없습니다')`), '정보 영역 근무 형태 · 필요 인원: 필요 인원 없음');
  await click('[data-act="pjt-staff-fold"]', 500);
  ok(!await has('#pjt-staff-body') && await ev(`document.querySelector('[data-act="pjt-staff-fold"]').getAttribute('aria-expanded')==='false'`), '접기 → 내용 숨김(aria-expanded=false)');
  await click('[data-act="pjt-staff-fold"]', 500);
  ok(await has('#pjt-staff-body [data-act="pjt-staff"]'), '펼치기 → [인원 모집 열기]');
  // 2) 근무 형태 상주 + 근무지
  await click('[data-act="pjt-staff"]', 1200);
  ok(await has('.st-modal') && (await txt('.st-modal')).includes('근무 형태 미지정'), '인원 모집 창 열림 · 미지정');
  await click('.st-modal [data-st="work-edit"]', 400);
  await click('.st-modal input[name="st-mode"][value="상주"]', 400);
  ok(await has('#st-site'), '상주 고르면 근무지 칸');
  await click('.st-modal input[name="st-mode"][value="비상주"]', 400);
  ok(await has('#st-remote') && !await has('#st-site'), '비상주 고르면 원격 가능 체크');
  await click('.st-modal input[name="st-mode"][value="상주"]', 400);
  await click('.st-modal [data-st="work-save"]', 900);
  ok((await toastT()).includes('근무지') && (await api(P2)).work?.mode !== '상주', '근무지 없이 상주 저장 → 안내, 저장 안 됨');
  await setv('#st-site', '대성건설 본사');
  await click('.st-modal [data-st="work-save"]', 1000);
  ok((await txt('.st-modal')).includes('상주 · 근무지 대성건설 본사') && (await api(P2)).project.kind === '구축', '상주 · 근무지 저장, 프로젝트 구분 그대로');
  // 3) 필요 인원
  await click('.st-modal [data-st="needs-edit"]', 400);
  await click('.st-modal [data-st="needs-add"]', 400);
  await setv('#st-nr-0', '백엔드 개발'); await setv('#st-nc-0', '2'); await setv('#st-nf-0', '2026-12-01'); await setv('#st-np-0', '50');
  await click('.st-modal [data-st="needs-add"]', 400);
  ok((await ev(`document.querySelector('#st-nr-0').value`)) === '백엔드 개발', '줄 추가해도 앞 줄 입력 유지');
  await setv('#st-nr-1', 'UX 디자인'); await setv('#st-nc-1', '1'); await setv('#st-np-1', '100');
  await click('.st-modal [data-st="needs-save"]', 1200);
  const t3 = await txt('.st-modal');
  ok(t3.includes('백엔드 개발 2명') && t3.includes('부족 2명') && t3.includes('UX 디자인 1명') && t3.includes('충족'), '역할별 부족 인원: 백엔드 부족 2 · UX 충족(이한솔)');
  ok(JSON.stringify((await api(P2)).roster) === JSON.stringify(r0), '필요 인원 저장해도 투입 인력 그대로');
  ok(t3.includes('상주 · 근무지 대성건설 본사'), '필요 인원 카드에 근무지');
  await shot('staff-main');
  // 4) 사내 후보 → 확인 카드
  await click('.st-modal [data-st="cands"][data-id="n1"]', 1200);
  const rows = await ev(`[...document.querySelectorAll('.st-modal .st-row')].map(e=>e.innerText.replace(/\\s+/g,' '))`);
  ok(rows.length === 2 && rows[0].startsWith('1.') && rows[0].includes('한대표') && rows[0].includes('남은 투입율 100%') && rows[1].includes('오지원') && rows[1].includes('남은 투입율 80%'), '사내 후보 번호 목록: 1. 한대표 100% · 2. 오지원 80%');
  ok((await txt('.st-modal')).includes('역할·기술로는 거르지 않음'), '판단 기준 표시(역할·기술로 거르지 않음)');
  await click('.st-modal [data-st="pick"][data-uid="u_fm"]', 1000);
  const card = await txt('.st-confirm');
  ok(card.includes('아직 투입되지 않았습니다') && card.includes('오지원') && card.includes('백엔드 개발') && /예상 인건비 [\d,]+원/.test(card), '후보 고르기 → 확인 카드(값·예상 인건비 쉼표)');
  ok((await api(P2)).roster.length === r0.length, '확인 카드만으로는 투입 안 됨');
  await click('.st-modal [data-st="pick-cancel"]', 600);
  ok(!await has('.st-confirm') && (await api(P2)).roster.length === r0.length, '[취소] → 넣지 않음');
  await click('.st-modal [data-st="pick"][data-uid="u_fm"]', 1000);
  await click('.st-modal [data-st="pick-ok"]', 1300);
  const fm = (await api(P2)).roster.find(r => r.uid === 'u_fm');
  ok(fm && fm.role === '백엔드 개발' && fm.rate === 0.5 && fm.from === '2026-12-01' && fm.cost > 0, '[투입 확정] → 기존과 같은 투입 인력(역할·투입율·시작, 인건비 기존 방식)');
  ok(!(await ev(`[...document.querySelectorAll('.st-modal .st-row')].some(e=>e.innerText.includes('오지원'))`)), '투입한 사람은 후보에서 빠짐');
  // 5) 모집 건
  await click('.st-modal [data-st="back"]', 600);
  ok((await txt('.st-modal')).includes('부족 1명'), '투입 뒤 부족 1명');
  await click('.st-modal [data-st="rec-new"][data-id="n1"]', 1200);
  ok((await txt('.st-modal')).includes('모집 건 · 백엔드 개발 1명') && (await txt('.st-modal')).includes('상주 · 근무지 대성건설 본사'), '모집 건: 역할·부족 인원·근무지');
  const users0 = (await api('/projects/people')).length;
  await setv('#st-cn', '외부 A'); await setv('#st-cm', '단가 협의 필요');
  await click('.st-modal input[name="st-on"][value="y"]', 200);
  await click('.st-modal [data-st="cand-add"]', 1200);
  const t5 = await txt('.st-modal');
  ok(t5.includes('외부 A') && t5.includes('단가 협의 필요') && t5.includes('상주 가능') && t5.includes('후보 검토'), '외부 후보 등록 → 후보 검토');
  const p5 = await api(P2);
  ok((await api('/projects/people')).length === users0 && !p5.roster.some(r => r.name === '외부 A') && !Object.values(p5.names).includes('외부 A'), '외부 후보: 계정·투입 인력 없음');
  await setv('#st-lu', 'javascript:alert(1)');
  await click('.st-modal [data-st="link-add"]', 900);
  ok(!await has('.st-modal a[href^="javascript"]') && (await toastT()).includes('http'), 'http(s)가 아닌 링크는 거절');
  await setv('#st-lu', 'https://jobs.example.com/p/1'); await setv('#st-ls', '예시 공고');
  await click('.st-modal [data-st="link-add"]', 1000);
  ok(await ev(`(()=>{const a=document.querySelector('.st-modal a[href="https://jobs.example.com/p/1"]'); return !!a && a.target==='_blank' && a.rel.includes('noopener');})()`), '참고 링크(새 창, noopener) · 자동 수집 없음');
  await shot('staff-rec');
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(1500);
  ok(!await has('.st-modal'), 'Esc 로 닫힘');
  ok(await ev(`document.body.innerText.includes('진행 중인 모집 건 1건') && document.body.innerText.includes('근무 형태 상주 · 근무지 대성건설 본사')`), '닫으면 정보 영역 갱신(모집 1건·근무 형태)');
  ok(await has('[data-act="pjt-recruits"]'), 'PM: 왼쪽 [모집 중인 건 보기]');
  await click('[data-act="pjt-recruits"]', 1200);
  ok((await txt('.st-modal')).includes('PJT-2026-022') && (await txt('.st-modal')).includes('후보 검토'), '모집 중인 건 모아 보기');
  await click('.st-modal [data-st="close"]', 600);
  // 6) PL(김서연): 고치기·투입 확정 없음, 외부 후보 이름·메모·남은 투입율 안 보임
  await login('u_me');
  await pjt('p_demo2');
  await click('[data-act="pjt-staff"]', 1200);
  ok(!await has('.st-modal [data-st="work-edit"]') && !await has('.st-modal [data-st="needs-edit"]') && !await has('.st-modal [data-st="rec-new"]'), 'PL: 근무 형태·필요 인원 수정, 모집 올리기 없음');
  await click('.st-modal [data-st="cands"][data-id="n1"]', 1200);
  ok(!(await txt('.st-modal')).includes('남은 투입율 1') && !await has('.st-modal [data-st="pick"]') && (await txt('.st-modal')).includes('PM이 확인 카드에서'), 'PL: 후보는 보되 남은 투입율·고르기 없음');
  await click('.st-modal [data-st="back"]', 500);
  await click('.st-modal [data-st="rec-open"]', 600);
  const t6 = await txt('.st-modal');
  ok(!t6.includes('외부 A') && !t6.includes('단가') && t6.includes('PM과 소유자·전사 관리자만'), 'PL: 외부 후보 이름·메모 안 보임(수만)');
  await click('.st-modal [data-st="close"]', 500);
  await login('u_tl');
  await click('[data-act="page"][data-id="pjt"]', 1500);
  ok(!await has('[data-act="pjt-recruits"]'), '조직 관리자(PM 아님): 모집 중인 건 목록 없음');
  // 7) PJT등록 근무 형태
  await login('u_me');
  await click('[data-act="page"][data-id="reg"]', 1500);
  ok(await has('input[data-regw="mode"][value="미지정"]:checked'), 'PJT등록: 근무 형태 기본 미지정');
  await click('input[data-regw="mode"][value="상주"]', 300);
  await ev(`(()=>{const e=document.querySelector('input[data-regw="mode"][value="상주"]'); e.checked=true; e.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(500);
  ok(await has('#rg-site') && (await txt('#reg-prev')).includes('상주 · 근무지 (미입력)'), '상주 → 근무지 칸 · 결의서 미리보기 근무 형태');
  await ev(`(()=>{const e=document.querySelector('input[data-regw="mode"][value="비상주"]'); e.checked=true; e.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(500);
  ok(await has('#rg-remote') && !await has('#rg-site') && (await txt('#reg-prev')).includes('비상주'), '비상주 → 원격 가능 체크');
  const kinds = await api('/projects/kinds');
  ok(!kinds.includes('상주') && !kinds.includes('비상주'), '프로젝트 구분 목록은 그대로(상주·비상주 없음)');
  // 8) 휴대폰: 창 전체 화면 · 카드형
  await login('u_jh');
  await size(390, 844, true); await sleep(600);
  await pjt('p_demo2');
  await click('[data-act="pjt-staff"]', 1200);
  ok(await ev(`(()=>{const m=document.querySelector('.st-modal').getBoundingClientRect(); return m.width>=388 && m.height>=840;})()`), '휴대폰: 인원 모집 창 전체 화면');
  ok(await ev(`document.documentElement.scrollWidth <= 392`), '휴대폰: 가로 넘침 없음');
  await shot('staff-mobile');
  await click('.st-modal [data-st="close"]', 500);
  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(n + '개 점검');
} finally {
  ws.close(); proc.kill();
}
