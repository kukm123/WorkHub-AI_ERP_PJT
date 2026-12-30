/**
 * my AI 의 PJT. 조회는 서버 프로젝트 현황을 안내하고,
 * 신규 등록은 PJT등록, 연결은 PJT수행 화면으로 잇는다.
 */
import { get } from '../core/api.js';
import { mmText, won } from '../modal/approval-doc.js';
import * as M from './messages.js';

const TASK = { todo: '할일', doing: '진행중', done: '완료' };

export function openReg() {
  M.card({
    type: 'pjtgo',
    title: 'PJT 신규 등록',
    lead: 'PJT 등록은 채팅에서 하지 않습니다(이 대화로는 저장되지 않아요). 아래 버튼으로 PJT등록 화면에 가서 예산 결의로 시작해 주세요. 정보·인력·매입·외주·기타비용을 넣으면 총액이 계산되고, 결재가 끝나면 프로젝트 방이 열립니다.',
    links: [{ page: 'reg', label: 'PJT등록으로 이동', primary: true }],
  });
}

export async function openRun(list, lead = '') {
  let rows = list;
  if (!rows) {
    try { rows = await get('/projects'); } catch { rows = []; }
    if (!Array.isArray(rows)) rows = [];
  }
  const links = [{ page: 'pjt', label: 'PJT수행 열기', primary: true }];
  for (const p of rows.filter(x => !x.closed).slice(0, 8)) {
    links.push({ page: 'pjt', pid: p.id, label: `${p.name} 방 열기` });
  }
  M.card({
    type: 'pjtgo',
    title: 'PJT수행 연결',
    lead: lead || '수행(할일·발주·단계·예산)은 PJT수행의 프로젝트 방에서 처리합니다. 아래 링크로 들어가거나, 방에서 말로 이어서 하면 됩니다.',
    links,
  });
}

function lineOf(p, d) {
  const period = p.period ? `${p.period.start} ~ ${p.period.end}` : '';
  const head = `${p.closed ? '완료' : '진행'} · ${p.name} (${p.code || p.id})`;
  const bits = [
    p.client ? `고객사 ${p.client}` : '',
    p.kind ? `구분 ${p.kind}` : '',
    period,
    p.my_role ? `내 역할 ${p.my_role}` : '역할 없음',
    p.phase ? `단계 ${p.phase}` : '',
    `예산 소진 ${p.pct || 0}%`,
  ].filter(Boolean);
  if (!d) return `${head}\n${bits.join(' · ')}`;
  const alloc = d.total?.alloc || 0, spent = d.total?.spent || 0;
  const tasks = d.tasks || [];
  const openTasks = tasks.filter(t => t.status !== 'done');
  const taskTxt = tasks.length
    ? `할일 ${tasks.length}건(할일 ${tasks.filter(t => t.status === 'todo').length} · 진행 ${tasks.filter(t => t.status === 'doing').length} · 완료 ${tasks.filter(t => t.status === 'done').length})`
    : '할일 없음';
  const titles = openTasks.slice(0, 5).map(t => `${t.title}${t.status && TASK[t.status] ? `(${TASK[t.status]})` : ''}`).join(', ');
  const orders = d.orders || [];
  const ordBits = ['요청', '승인완료', '입고완료', '반려'].filter(s => orders.some(o => o.status === s))
    .map(s => `${s} ${orders.filter(o => o.status === s).length}`);
  const ord = orders.length ? `발주 ${orders.length}건${ordBits.length ? ' · ' + ordBits.join(' · ') : ''}` : '발주 없음';
  const roster = d.roster || [];
  const c = d.cost;
  const cost = c ? `총비용 ${won(c.total)}(내부 인건비 ${won(c.labor)} 포함) · 실제 집행 비용 ${won(c.cash)}(제경비 포함) 중 ${won(c.cash_spent)} 집행` : '';
  const items = (d.budget || []).map(b => `${b.name} ${won(b.spent)} / ${won(b.alloc)}`).join(' · ');
  const ppl = roster.map(r => `${r.name}(${r.role} ${Math.round(r.rate * 100)}% · ${mmText(r.mm)} M/M)`).join(', ');
  const phases = (d.project?.phases || []).map(x => `${x.name}${x.status === '진행' ? '(진행)' : x.status === '완료' ? '(완료)' : ''}`).join(' → ');
  const docs = (d.docs || []).map(x => `${x.no} ${x.kind === 'reg' ? '예산 결의' : '완료 보고'} · ${x.status}`).join(', ');
  return [
    head,
    bits.join(' · '),
    cost,
    `예산 ${won(alloc)} 중 ${won(spent)} 사용${items ? ' — ' + items : ''}`,
    `투입 ${roster.length}명 · 총 ${mmText(d.mm)} M/M${ppl ? ' — ' + ppl : ''}`,
    phases && d.stage_type !== 'quant' ? `단계 ${phases}` : '',
    docs ? `결재 문서 ${docs}` : '',
    taskTxt + (titles ? ` — ${titles}` : ''),
    ord,
    d.closing ? '완료 보고가 결재 중입니다.' : '',
    d.project?.closed ? '방이 닫혀 있습니다.' : '',
  ].filter(Boolean).join('\n');
}

export async function lookup() {
  let list = [];
  try { list = await get('/projects'); } catch (e) { return M.bot('프로젝트 목록을 불러오지 못했습니다. ' + (e.message || '')); }
  if (!Array.isArray(list) || !list.length) {
    M.bot('참여 중인 프로젝트가 없습니다. 새 프로젝트는 PJT등록에서 예산 결의로 시작합니다.');
    return openReg();
  }
  const open = list.filter(p => !p.closed);
  const details = await Promise.all(open.slice(0, 8).map(p => get('/projects/' + encodeURIComponent(p.id)).catch(() => null)));
  const byId = new Map(open.slice(0, 8).map((p, i) => [p.id, details[i]]));
  const body = list.map(p => lineOf(p, byId.get(p.id))).join('\n\n');
  M.bot(`현재 PJT ${list.length}건입니다. 진행 ${open.length}건, 완료 ${list.length - open.length}건.\n\n${body}`);
  openRun(open);
}

const DOC_RE = /(?<![A-Za-z0-9])((?:BR|CR)-\d{4}-\d{3,5})(?!\d)/i;
const CODE_RE = /(?<![A-Za-z0-9])(PJT-\d{4}-\d{3})(?!\d)/i;
const ASK_RE = /현황|상황|상태|조회|보여|알려|얼마|몇|어때|뭐|예산|비용|인력|투입|인원|단계|할일|태스크|발주|문서|결재|소진|진척|\?/;
const keyOf = s => String(s || '').toLowerCase().replace(/[\s[\]()【】<>「」'"·.,]/g, '');

/** v5.6d AI 가 없을 때: 문서번호·PJT 코드·프로젝트 이름이 든 조회면 그 한 건만 답한다. 처리했으면 true. */
async function lookupOne(raw) {
  const s = String(raw || '');
  const doc = s.match(DOC_RE)?.[1]?.toUpperCase(), code = s.match(CODE_RE)?.[1]?.toUpperCase();
  const k = keyOf(s);
  if (!doc && !code && !ASK_RE.test(k)) return false;
  if (/등록해|만들어|신규/.test(k) && !doc && !code) return false;
  let list;
  try { list = await get('/projects'); } catch { return false; }
  if (!Array.isArray(list) || !list.length) return false;
  const detail = p => get('/projects/' + encodeURIComponent(p.id)).catch(() => null);
  let hit = null, d = null;
  if (doc) {
    for (const p of list.slice(0, 30)) {
      const x = await detail(p);
      if ((x?.docs || []).some(y => String(y.no).toUpperCase() === doc)) { hit = p; d = x; break; }
    }
    if (!hit) { M.bot(`문서번호 ${doc} 인 결재 문서를 내 프로젝트에서 찾지 못했습니다. 번호를 다시 확인해 주세요.`); return true; }
  } else if (code) {
    hit = list.find(p => String(p.code || '').toUpperCase() === code);
    if (!hit) { M.bot(`${code} 프로젝트를 찾지 못했습니다. 참여 중인 프로젝트가 아니거나 코드가 다를 수 있어요.`); return true; }
  } else {
    // 이름: 공백·괄호를 뺀 이름이 문장에 들어 있으면 그 프로젝트. 여럿이면 가장 긴 이름
    const names = list.map(p => {
      const full = keyOf(p.name), bare = keyOf(String(p.name || '').replace(/^\s*[[(【][^\])】]*[\])】]\s*/, ''));
      const m = [full, bare].filter(x => x.length >= 3 && k.includes(x)).sort((a, b) => b.length - a.length)[0];
      return m ? { p, n: m.length } : null;
    }).filter(Boolean).sort((a, b) => b.n - a.n);
    if (!names.length) return false;
    hit = names[0].p;
  }
  if (!d) d = await detail(hit);
  M.bot(lineOf(hit, d));
  openRun([hit]);
  return true;
}

/** 채팅 문장이 PJT 조회·등록·연결이면 처리하고 true. */
export async function fromText(raw) {
  const t = String(raw || '').replace(/\s+/g, '');
  if (!t || t.length > 80) return false;
  if (/스레드|쓰레드|대화방|답글/.test(t)) return false;        // v5.7b 대화 스레드 조회·글 올리기는 서버(my AI)가 — 할 일·PJT 현황으로 대신 답하지 않는다
  if (await lookupOne(raw)) return true;
  if (/^(PJT|프로젝트)(현황|조회|보여|알려|뭐)/i.test(t) || /내(PJT|프로젝트)/i.test(t) || /(진행|참여|참가|투입)중(인)?(PJT|프로젝트)/i.test(t)
      || (/(PJT|프로젝트)(들)?(의)?(상태|현황|상황)/i.test(t) && !/등록|신규|만들/.test(t))) {   // v5.0 AI 가 없을 때도 "참여 중인 프로젝트 상태 알려줘"
    await lookup();
    return true;
  }
  if (/PJT|프로젝트/i.test(t)) {
    // 'PJT에 할일 등록해줘'는 새 프로젝트가 아니라 방에서 하는 수행이다
    const kind = /신규/.test(t) ? '' : /발주(?!처)/.test(t) ? 'order' : /할일|태스크|작업/.test(t) ? 'task' : '';
    if (kind && /등록|추가|만들|올려|요청해|넣어/.test(t)) {
      await openRun(null, (kind === 'order'
        ? '발주는 프로젝트 방에서 올립니다. 방을 열고 이렇게 적어 주세요: @에이전트 개발 서버 2대 6500000원 발주 올려줘'
        : '할일은 프로젝트 방에서 등록합니다. 방을 열고 이렇게 적어 주세요: @에이전트 로그 정리 할일 등록해줘 ~12/10') + ' — 제안 카드가 뜨고 PM이 승인하면 등록됩니다.');
      return true;
    }
    if (/예산|소진|할일|태스크|발주|단계|진척|진행/.test(t) && /현황|상황|소진|조회|보여|알려|얼마|몇|뭐|어때|\?|(예산|할일|발주|단계|진척)$/.test(t)) { await lookup(); return true; }
  }
  if (/(PJT|프로젝트).*(등록|신규)|신규(PJT|프로젝트)|PJT등록|프로젝트등록/.test(t)) { openReg(); return true; }
  if (/(PJT|프로젝트).*(수행|연결)|PJT수행|프로젝트방|프로젝트연결/.test(t)) { await openRun(); return true; }
  return false;
}
