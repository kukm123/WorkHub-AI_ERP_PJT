// my AI 의 AI 요약 E2E: 파일 끌어다 놓기 업로드(서버 안 md 변환 → 300자 요약 · 스캔·깨진 PDF 는 '텍스트 없음', AI OCR 없음 v4.48) · 범위 지정 요약.
// 사용: 새 데이터 + 키 없음으로 서버를 띄운 뒤 node frontend/tests/e2e_mydocs.mjs http://localhost:8000/
//   node frontend/tests/e2e_pjt.mjs http://localhost:8000/ [스크린샷폴더]   (브라우저 경로 EDGE_PATH)
// 서버 데이터를 바꾸므로(결의 승인·완료 처리) 끝나면 데이터를 초기화한다.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9343', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9343/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pend = {}; const errors = []; const dialogs = [];
ws.addEventListener('message', m => {
  const d = JSON.parse(m.data);
  if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; }
  if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  if (d.method === 'Page.javascriptDialogOpening') { dialogs.push(d.params.message); send('Page.handleJavaScriptDialog', { accept: true }); }
});
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
const text = () => ev('document.body.innerText');
const click = async sel => { const ok = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`); if (!ok) throw new Error('없음: ' + sel); await sleep(800); };
const setv = async (sel, v, evn = 'input') => { await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); e.focus(); if(e.type==='checkbox') e.checked=${JSON.stringify(v)}; else e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event(${JSON.stringify(evn)},{bubbles:true}));})()`); await sleep(350); };
const say = async v => { await setv('#pjt-inp', v); await ev(`document.getElementById('pjt-inp').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`); await sleep(1000); };
const toastT = () => ev(`document.getElementById('toast').textContent`);
const login = async uid => { if (await ev(`!!document.querySelector('[data-act="logout"]')`)) await click('[data-act="logout"]'); await click(`[data-act="login"][data-uid="${uid}"]`); };
async function shot(name, w = 1400) {
  if (!SHOTS) return;
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: w < 600 });
  await sleep(300);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOTS, `${name}-${w}.png`), Buffer.from(r.result.data, 'base64'));
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
}
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };

await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: URL_ }); await sleep(1500);
await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
await login('u_me');
const drop = async (name, body, type) => {
  const mk = `const dt=new DataTransfer(); dt.items.add(new File([${JSON.stringify(body)}], ${JSON.stringify(name)}, {type:${JSON.stringify(type)}}));`;
  await ev(`(()=>{${mk} document.querySelector('.m-center').dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:dt}));})()`); await sleep(300);
  const shown = await ev(`!!document.querySelector('.doc-drop')`);
  await ev(`(()=>{${mk} document.querySelector('.m-center').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));})()`); await sleep(500);
  return shown;
};
ok(await drop('메모.txt', '주간 회의 결과 재고 모듈 이관은 12월 15일까지, 비용은 1,200만원 이내.', 'text/plain'), 'my AI: 파일을 끌어오면 "여기에 놓으면 내 문서로 올립니다"');
let t = await text();
ok(t.includes('내 문서 업로드') && t.includes('메모.txt') && t.includes('외부 처리 안내') && await ev(`document.activeElement?.id`) === 'fd-title', '놓으면 업로드 창(제목 입력칸 포커스·외부 처리 안내)');
await setv('#fd-title', '회의 메모');
await ev(`document.getElementById('fd-title').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`); await sleep(4500);
t = await text();
ok(t.includes('내 문서 · 김서연') && t.includes('회의 메모') && t.includes('저장됨') && t.includes('AI가 연결되지 않아'), '업로드 → 대화에 내 문서 카드(txt: md 생성, 키 없음이라 요약 없음)');
const openLast = async () => { await ev(`[...document.querySelectorAll('.doc-card [data-act="fd-md"]')].pop().click()`); await sleep(900); };
await openLast();
ok(await ev(`(()=>{const v=document.querySelector('.doc-view'); if(!v) return false; const o=v.querySelector('.doc-p-orig'), m=v.querySelector('.doc-p-md');
  const ro=o.getBoundingClientRect(), rm=m.getBoundingClientRect(); return ro.width>200 && rm.width>200 && ro.right<=rm.left+2 && Math.abs(ro.top-rm.top)<2
  && o.textContent.includes('재고 모듈 이관은 12월 15일까지') && m.textContent.includes('재고 모듈 이관은 12월 15일까지');})()`), '[원본·md 보기] → 한 모달에 왼쪽 업로드 문서 · 오른쪽 마크다운');
await shot('doc-view-txt');
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(300);
ok(!(await ev(`!!document.querySelector('.doc-view')`)), 'Esc 로 닫기');
await drop('표.md', ['# 예산 요약', '', '| 항목 | 금액 |', '|---|---|', '| 인건비 | 1,200만원 |', '| 장비 | 300만원 |', '', '- 납기 2주 단축', '- 인력 1명 추가'].join(String.fromCharCode(10)), 'text/markdown');
await setv('#fd-title', '예산 표');
await click('[data-act="fd-up"]'); await sleep(3500);
await openLast();
ok(await ev(`(()=>{const m=document.querySelector('.doc-p-md'); return !!m && m.querySelectorAll('table th').length===2 && m.querySelectorAll('table tbody tr').length===2 && !!m.querySelector('h2.dm-h') && m.querySelectorAll('li').length===2;})()`), '마크다운 보기: 제목·표·목록을 렌더링');
await shot('doc-view-md');
await click('[data-act="fd-raw"]');
ok(await ev(`(document.querySelector('.doc-p-md .doc-pre')?.textContent||'').includes('| 항목 | 금액 |')`), '[원문(md)] 토글 → 마크다운 원문');
await click('[data-act="fd-md-close"]');
await drop('스캔.pdf', '%PDF-1.4 scan', 'application/pdf');
await setv('#fd-title', '스캔 계약서');
await click('[data-act="fd-up"]'); await sleep(4500);
t = await text();
ok(t.includes('스캔 계약서') && t.includes('텍스트 없음') && t.includes('AI OCR 을 쓰지 않아') && !t.includes('AI 요약(300자)'), '글자 없는 PDF → "텍스트 없음"(AI OCR 안 함), 요약 없음');
await openLast();
ok(await ev(`(()=>{const f=document.querySelector('.doc-p-orig .doc-pdf'); return !!f && !document.querySelector('.doc-p-orig iframe') && (document.querySelector('.doc-p-md')?.textContent||'').includes('마크다운이 없습니다');})()`), '텍스트 없는 PDF도 원본은 왼쪽(pdf.js 캔버스 영역, iframe 아님) · 오른쪽은 "마크다운이 없습니다"');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true }); await sleep(400);
ok(await ev(`(()=>{const o=document.querySelector('.doc-p-orig'), m=document.querySelector('.doc-p-md'); return getComputedStyle(o).display!=='none' && getComputedStyle(m).display==='none' && !!document.querySelector('.doc-tabs [data-tab="md"]') && getComputedStyle(document.querySelector('.doc-tabs')).display!=='none';})()`), '좁은 화면: 탭으로 하나씩(업로드 문서)');
await click('.doc-tabs [data-tab="md"]');
ok(await ev(`getComputedStyle(document.querySelector('.doc-p-orig')).display==='none' && getComputedStyle(document.querySelector('.doc-p-md')).display!=='none'`), '좁은 화면: [마크다운] 탭');
await click('[data-act="fd-md-close"]');
ok(await ev(`(()=>{const b=document.querySelector('.m-head .ai-cnt'); return !!b && getComputedStyle(b).display!=='none' && b.textContent.includes('AI 미연결');})()`), '모바일 헤더: AI 사용량 배지(키 없음 → AI 미연결)');
ok(await ev(`import('/js/chat/panel.js').then(p=>{p.state.ai={enabled:true,in_pct:70,out_pct:30,in_limit:2000000,out_limit:1000000,limited:false,model:'m'}; dispatchEvent(new Event('wh:render')); return new Promise(r=>setTimeout(r,300));}).then(()=>{const b=document.querySelector('.m-head .ai-cnt'); return !!b && b.textContent.trim()==='입력 70% · 출력 30%' && getComputedStyle(b).display!=='none';})`), '모바일 헤더: 잔여 "입력 70% · 출력 30%"');
await click('.m-head .ai-cnt');
ok(await ev(`!!document.querySelector('.m-right.open') && document.querySelector('.m-right.open').textContent.includes('my AI 사용량')`), '배지를 누르면 정보 패널(사용량 상세)');
await click('[data-act="chat-close"]');
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(300);
ok(await ev(`getComputedStyle(document.querySelector('.m-head .ai-cnt')).display==='none'`), '넓은 화면은 오른쪽 패널에 표시(헤더 배지 숨김)');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true }); await sleep(300);
await click('[data-act="fd-md"]');
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(300);
await click('[data-act="fd-md-close"]');
ok(await ev(`!!document.querySelector('[data-act="fd-re"]')`), '[다시 처리] 버튼');
// 범위 지정 요약 ① 입력창
const long = '이번 주 고객사 미팅에서 납기를 2주 앞당겨 달라는 요청이 있었고, 추가 인력 1명과 장비 비용 300만원이 필요하다는 의견이 나왔다.';
await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(long)}; e.dispatchEvent(new Event('input',{bubbles:true})); e.setSelectionRange(0, 40);
  document.dispatchEvent(new KeyboardEvent('keyup',{key:'Shift',shiftKey:true,bubbles:true}));})()`); await sleep(300);
ok(await ev(`getComputedStyle(document.getElementById('sel-sum-btn')).display`) === 'block' && (await ev(`document.getElementById('sel-sum-btn').textContent`)).includes('(40자)'), '입력창에서 범위 지정 → [✂ 선택 영역 AI 요약 (40자)]');
// ② 대화 내용
await ev(`(()=>{const b=[...document.querySelectorAll('#m-chat .bubble')].find(x=>x.textContent.length>60); const r=document.createRange(); r.selectNodeContents(b); const s=getSelection(); s.removeAllRanges(); s.addRange(r);
  document.getElementById('inp').blur(); document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));})()`); await sleep(300);
ok(await ev(`getComputedStyle(document.getElementById('sel-sum-btn')).display`) === 'block', '대화 말풍선에서 범위 지정 → 요약 버튼');
await ev(`(()=>{const s=getSelection(); const r=document.createRange(); r.setStart(document.querySelector('#m-chat .bubble').firstChild||document.querySelector('#m-chat .bubble'),0); r.collapse(true); s.removeAllRanges(); s.addRange(r); document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));})()`); await sleep(300);
ok(await ev(`getComputedStyle(document.getElementById('sel-sum-btn')).display`) === 'none', '범위를 풀면 버튼 숨김');
await ev(`(()=>{const b=[...document.querySelectorAll('#m-chat .bubble')].find(x=>x.textContent.length>60); const r=document.createRange(); r.selectNodeContents(b); const s=getSelection(); s.removeAllRanges(); s.addRange(r); document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));})()`); await sleep(300);
await click('#sel-sum-btn'); await sleep(800);
ok((await text()).includes('요약에 배정된 AI 연결이 없어 요약할 수 없습니다'), '요약 → AI 연결 없음 안내(서버 응답)');
ok(errors.length === 0, '브라우저 콘솔 예외 없음 ' + (errors.length ? JSON.stringify(errors) : ''));
console.log(`${n}개 확인`);
await send('Browser.close').catch(() => { }); proc.kill();
process.exit(process.exitCode || 0);
