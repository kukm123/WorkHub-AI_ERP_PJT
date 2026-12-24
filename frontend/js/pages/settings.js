/**
 * 설정 탭: 내 계정 / AI·MCP 연결(AI 연결 = 소유자 전용, MCP 연결(예정) + RAG 자료 업로드) / 관리(관리자·소유자 전용: 직원·근태·회사 기준·로그 묶음).
 * 관리 화면은 admin/index.js 를 그대로 포함한다(이전의 별도 '관리' 탭).
 * 구현 시점: Phase 1
 */
import { ROLE_NAME, S, ST_NAME, canTaxConf, isAdmin, isOwner } from '../core/state.js';
import { chip, esc } from '../core/util.js';
import * as admin from './admin/index.js';
import * as rag from './rag.js';
import * as aiConn from './admin/ai.js';
import * as taxConn from './admin/tax.js';
import * as pwa from '../core/pwa.js';
import { toast } from '../core/toast.js';
import { post } from '../core/api.js';

let sub = null;
let conn = null;      // AI·MCP 연결 안의 화면: 'ai'(소유자) | 'mcp'
export function reset() { sub = null; conn = null; admin.reset(); rag.reset(); aiConn.reset(); taxConn.reset(); }
const conns = () => [...(isOwner(S.user) ? [['ai', 'AI 연결']] : []), ['mcp', 'MCP 연결·RAG'], ...(canTaxConf(S.user) ? [['tax', '홈택스 매입·매출']] : [])];
const curConn = () => { const ok = conns().map(x => x[0]); if (!ok.includes(conn)) conn = ok[0]; return conn; };
const connMod = () => ({ ai: aiConn, tax: taxConn }[curConn()] || rag);
const subs = () => [['account', '내 계정'], ['mcp', 'AI·MCP 연결'], ...(isAdmin(S.user) ? [['admin', '관리']] : [])];
const cur = () => { const ok = subs().map(x => x[0]); if (!ok.includes(sub)) sub = isAdmin(S.user) ? 'admin' : 'account'; return sub; };

export async function load() {
  if (cur() === 'admin') await admin.load();
  else if (cur() === 'mcp') await connMod().load();
  else if (isAdmin(S.user)) await admin.refreshBadges().catch(() => { });
}

const MCP = [['hr-mcp', '근태·업무기록·경비'], ['calendar-mcp', '캘린더(기존 시스템 연동)'], ['todo-mcp', '투두(기존 시스템 연동)'], ['pjt-mcp', '프로젝트·할일'],
  ['budget-mcp', '예산·발주'], ['docs-mcp', '문서·결정'], ['approval-mcp', '전자결재']];

function account() {
  const u = S.user, h = u.hr || {};
  return `<section class="pane" style="max-width:34rem"><div class="bold mb">내 계정</div><table class="dtbl"><tbody>
    <tr><th>이름</th><td>${esc(u.name)}</td></tr><tr><th>이메일</th><td>${esc(u.email)}</td></tr>
    <tr><th>권한</th><td>${chip(ROLE_NAME[u.role], u.role === 'member' ? '' : 'ok')} ${chip(ST_NAME[u.status], 'ok')}</td></tr>
    <tr><th>소속 조직</th><td>${esc(u.org_path || '-')}</td></tr><tr><th>사번·직급</th><td>${esc(h.empNo || '-')} · ${esc(h.dept || '-')} ${esc(h.rank || '')}</td></tr></tbody></table>
    <div class="row mt"><div class="small muted grow">${S.cfg?.auth === 'firebase' ? 'Google 계정으로 로그인했습니다.' : '로그인은 개발용입니다(운영은 Google 로그인).'}</div><button class="btn" data-act="logout">로그아웃</button></div></section>
    ${sharePane()}${pwaPane()}`;
}
/** v4.82 my AI 서버 조회 허용(개인 설정) */
function sharePane() {
  const on = !!S.user.ai_share;
  return `<section class="pane mt" style="max-width:34rem" aria-labelledby="share-h"><div class="row mb"><div class="bold grow" id="share-h">my AI 서버 조회 허용</div>${on ? chip('허용함', 'ok') : chip('허용 안 함')}</div>
    <label class="row" style="gap:.5rem;align-items:flex-start;cursor:pointer"><input type="checkbox" id="ai-share" ${on ? 'checked' : ''} style="margin-top:.2rem">
      <span class="small">my AI 가 내 <b>서버 기록</b>(출퇴근·근무시간·휴가·연장·일정·투두)을 조회해 외부 AI 로 답하는 것을 허용합니다.
      <br>켜면 지난달·다음 달 일정도 물어볼 수 있고, <b>같은 팀원과 대표·수퍼관리자</b>도 자기 my AI 로 나를 조회할 수 있습니다(그 사람도 허용한 경우만, 조회 기록은 감사 로그).
      <br>끄면 캘린더근태 탭에 지금 불러와 있는 자료만 보고 답하고, 다른 사람의 조회도 막힙니다. 위치 좌표·경비는 다른 사람에게 보이지 않습니다.</span></label>
    ${on ? `<div class="small muted mt">허용한 시각 ${esc(String(S.user.ai_share).slice(0, 16).replace('T', ' '))}</div>` : ''}</section>`;
}
/** PWA 모바일 설치 및 업데이트: 미설치 → 설치, 설치한 앱 → 새 버전 강제 업데이트 */
function pwaPane() {
  const st = pwa.installState(), installed = st === 'installed';
  const ver = S.cfg?.app_version || '-', had = pwa.currentVersion();
  const stale = installed && had && S.cfg?.app_version && had !== S.cfg.app_version;
  const state = installed ? chip('설치한 앱으로 실행 중', 'ok') : chip('미설치(브라우저)', 'warn');
  const btn = installed
    ? `<button class="btn btn-p" data-act="pwa-update">지금 업데이트</button>`
    : `<button class="btn btn-p" data-act="pwa-install">앱 설치</button>`;
  const help = installed
    ? '새 버전이 배포되면 앱을 열거나 다시 화면에 띄울 때 자동으로 업데이트됩니다. [지금 업데이트]는 캐시를 비우고 최신 코드를 바로 다시 받습니다.'
    : st === 'prompt' ? '[앱 설치]를 누르면 설치 창이 열립니다. 설치 후 홈 화면의 워크 허브 앱으로 여세요.'
      : esc(pwa.INSTALL_HELP[st]);
  return `<section class="pane mt" style="max-width:34rem" aria-labelledby="pwa-h"><div class="row mb"><div class="bold grow" id="pwa-h">PWA 모바일 설치 및 업데이트</div>${state}</div>
    <table class="dtbl"><tbody><tr><th>서버 최신 버전</th><td><code>${esc(ver)}</code></td></tr>
    <tr><th>이 기기 버전</th><td><code>${esc(had || '-')}</code>${stale ? ' ' + chip('업데이트 필요', 'warn') : ''}</td></tr></tbody></table>
    <div class="row mt">${btn}</div>
    <div class="small muted mt">${help}<br>GPS 출퇴근은 <b>휴대폰에 설치한 앱</b>에서만 됩니다(PC·태블릿·브라우저는 시간만 기록).</div></section>`;
}
function mcp() {
  return `<section class="pane"><div class="row mb"><div class="bold">MCP 연결</div>${chip('예정', 'warn')}</div>
    <p class="muted small mb">외부 시스템 연동은 모두 자체 MCP 서버로 통일됩니다. 서버별 연결 상태·연결 테스트·켜기/끄기, PJT별 에이전트 권한(역할×서버), 처리 로그가 이 화면에 들어옵니다.</p>
    <div class="scroll"><table class="dtbl"><thead><tr><th>서버</th><th>역할</th><th>상태</th></tr></thead><tbody>${MCP.map(([n, d]) => `<tr><td><b>${n}</b></td><td>${esc(d)}</td><td>${chip('예정')}</td></tr>`).join('')}</tbody></table></div></section>`;
}

export function html() {
  const t = cur();
  return `<div class="wrap"><div class="mb2"><div class="small muted">설정</div><h1>설정</h1></div>
    <div class="tabs-l1" role="tablist" aria-label="설정 메뉴">${subs().map(([k, n]) => `<button class="tab ${t === k ? 'on' : ''}" role="tab" aria-selected="${t === k}" data-act="set-sub" data-id="${k}" data-skel="#set-body" data-skel-kind="table">${n}${k === 'admin' && admin.badgeCount() ? `<span class="badge">${admin.badgeCount()}</span>` : ''}</button>`).join('')}</div>
    <nav class="crumb" aria-label="현재 위치">${['설정', subs().find(x => x[0] === t)[1], ...(t === 'admin' ? admin.crumb() : t === 'mcp' ? [conns().find(x => x[0] === curConn())[1]] : [])].map((x, i, a) => i === a.length - 1 ? `<b>${esc(x)}</b>` : `<span>${esc(x)}</span>`).join('<span class="sep">›</span>')}</nav>
    <div id="set-body">${t === 'admin' ? admin.html() : t === 'mcp' ? connHtml() : account()}</div></div>`;
}

function connHtml() {
  const c = curConn();
  const tabs = conns().map(([k, n]) => `<button class="tab ${c === k ? 'on' : ''}" role="tab" aria-selected="${c === k}" data-act="conn-tab" data-id="${k}" data-skel="#conn-body" data-skel-kind="table">${n}</button>`).join('');
  return `<div class="l2"><div class="tabs-l2" role="tablist" aria-label="연결 메뉴">${tabs}</div><div class="l2-body" id="conn-body">${c === 'mcp' ? mcp() + rag.html() : connMod().html()}</div></div>`;
}

export async function act(a, el) {
  if (a === 'set-sub') { sub = el.dataset.id; return; }
  if (a === 'conn-tab') { conn = el.dataset.id; aiConn.reset(); taxConn.reset(); return; }
  if (a === 'pwa-install') { toast(await pwa.install()); return; }
  if (a === 'pwa-update') { toast('최신 버전을 받는 중입니다…'); await pwa.forceUpdate(); return false; }
  return cur() === 'admin' ? admin.act(a, el) : cur() === 'mcp' ? connMod().act(a, el) : false;
}
export const input = el => (cur() === 'admin' ? admin.input(el) : cur() === 'mcp' ? connMod().input(el) : undefined);
async function share(el) {
  const r = await post('/me/ai-share', { on: el.checked });
  S.user = { ...S.user, ai_share: r.ai_share };
  toast(r.ai_share ? 'my AI 서버 조회를 허용했습니다.' : 'my AI 서버 조회 허용을 해제했습니다.');
  return 'rerender';
}
export const change = el => el.id === 'ai-share' ? share(el) : (cur() === 'admin' ? admin.change(el) : cur() === 'mcp' ? connMod().change(el) : undefined);
export const badgeCount = () => (isAdmin(S.user) ? admin.badgeCount() : 0);
