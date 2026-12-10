/**
 * 설정 > AI·MCP 연결 > AI 연결 (소유자 전용).
 * - 연결: Claude·GPT·Grok·Kimi·DeepSeek·Gemini·사내(OpenAI 호환) 중 골라 모델과 API 키를 넣는다. 키는 서버에서 암호화 저장, 화면엔 끝 4자리만.
 * - 작업 배정: 작업마다 연결을 1개 이상 고른다(위에서부터 시도, 실패하면 다음 연결 = 하이브리드). 비우면 '자동'(GPT-6 Luna → Claude Haiku → 나머지 표 순서, 서버 hub.auto_rank).
 * - 사내 데이터를 보내는 작업(데이터 분석·문서 요약·1:1 대화 요약)은 사내 연결이나 '사내 데이터 전송 허용'을 켠 외부 연결만 고를 수 있다.
 * 구현 시점: v4.32 (AI 연결 설정)
 */
import { del, get, patch, post, put } from '../../core/api.js';
import { toast } from '../../core/toast.js';
import { chip, esc, skel } from '../../core/util.js';

let D = null;         // GET /admin/ai
let form = null;      // 추가·수정 중인 연결 { id?, preset, name, base_url, model, api_key, caps, external, company_data }
let lastTest = {};    // 연결 id → 방금 한 연결 테스트 결과

export async function load() { D = await get('/admin/ai'); }
export function reset() { form = null; }

const conn = id => D.connections.find(c => c.id === id);
const fmt = n => (+n || 0).toLocaleString('ko-KR');

function blank(preset = 'anthropic') {
  const p = D.presets[preset];
  return { preset, name: p.name, base_url: p.base_url, model: p.models[0] || '', api_key: '', caps: { ...p.caps }, external: p.external, company_data: false };
}

function keyCell(c) {
  if (c.env) return `${chip('환경변수', 'ok')} <span class="small muted tabular">••••${esc(c.key_tail)}</span>`;
  if (c.key_state === 'bad') return chip('키 다시 입력 필요', 'bad');
  if (c.key_state === 'none') return '<span class="small muted">키 없음</span>';
  return `<span class="small tabular">••••${esc(c.key_tail)}</span>`;
}

function testCell(c) {
  const t = lastTest[c.id] || c.tested;
  if (!t) return '<span class="small muted">미확인</span>';
  return `${t.ok ? chip('정상', 'ok') : chip('실패', 'bad')} <span class="small muted tabular">${t.ms}ms</span>${t.ok ? '' : `<div class="small muted" style="max-width:16rem">${esc(t.message)}</div>`}`;
}

function connTable() {
  const rows = D.connections.map(c => {
    const caps = Object.entries(D.caps).filter(([k]) => c.caps[k]).map(([, n]) => n).join(' · ') || '-';
    const u = c.usage || {};
    const scope = `${c.external ? chip('외부') : chip('사내', 'ok')}${c.external && c.company_data ? ' ' + chip('사내 데이터 허용', 'warn') : ''}`;
    const tools = c.env ? `<button class="btn" data-act="ai-test" data-id="${c.id}">테스트</button> <span class="small muted">서버 환경변수로만 변경</span>`
      : `<button class="btn" data-act="ai-test" data-id="${c.id}">테스트</button> <button class="btn" data-act="ai-edit" data-id="${c.id}">수정</button>
         <button class="btn" data-act="ai-onoff" data-id="${c.id}" data-on="${c.on ? 0 : 1}">${c.on ? '끄기' : '켜기'}</button>
         <button class="btn btn-d" data-act="ai-del" data-id="${c.id}" data-confirm="AI 연결 '${esc(c.name)}'을(를) 삭제할까요? 저장된 키도 지워지고 작업 배정에서 빠집니다.">삭제</button>`;
    return `<tr class="${c.on ? '' : 'muted'}"><td><b>${esc(c.name)}</b>${c.on ? '' : ' ' + chip('꺼짐')}<div class="small muted">${esc(D.presets[c.preset]?.name || c.preset)} · <span class="tabular">${esc(c.model)}</span></div></td>
      <td>${keyCell(c)}</td><td>${scope}</td><td class="small">${esc(caps)}</td>
      <td class="small tabular nw">${fmt(u.n)}회 · ${fmt((u.in || 0) + (u.out || 0))}토큰${u.err ? `<div class="bad-t">오류 ${fmt(u.err)}</div>` : ''}</td>
      <td>${testCell(c)}</td><td class="nw">${tools}</td></tr>`;
  }).join('') || '<tr><td colspan="7" class="muted">등록된 AI 연결이 없습니다. [+ 연결 추가]로 Claude·GPT·Grok·Kimi 등을 연결하세요. 연결이 없으면 my AI 는 일반 챗봇(규칙 기반)으로만 답합니다.</td></tr>';
  return `<table class="dtbl"><thead><tr><th>연결</th><th>API 키</th><th>구분</th><th>기능</th><th>오늘 사용</th><th>연결 테스트</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
}

function formPane() {
  if (!form) return '';
  const p = D.presets[form.preset], editing = !!form.id, cur = editing ? conn(form.id) : null;
  const opts = Object.entries(D.presets).map(([k, x]) => `<option value="${k}" ${form.preset === k ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  const caps = Object.entries(D.caps).map(([k, n]) => {
    const lock = k === 'web' && p.kind !== 'anthropic' && !p.web_api;
    return `<label class="small" style="margin-right:.8rem"><input type="checkbox" data-aic="${k}" ${form.caps[k] && !lock ? 'checked' : ''} ${lock ? 'disabled' : ''}> ${n}${lock ? ' (Claude·OpenAI 만)' : ''}</label>`;
  }).join('');
  const keyPh = editing ? (cur?.key_state === 'set' ? `바꿀 때만 입력 (현재 ••••${cur.key_tail})` : '키를 입력하세요') : (p.key_optional ? '(사내 서버에 키가 없으면 비워 두세요)' : 'API 키');
  return `<section class="pane mt"><div class="bold mb">${editing ? 'AI 연결 수정' : 'AI 연결 추가'}</div>
   <div class="grid2">
    <div><label class="lbl" for="ai-preset">제공사</label><select id="ai-preset" class="sel" data-aipreset ${editing ? 'disabled' : ''}>${opts}</select></div>
    <div><label class="lbl" for="ai-name">연결 이름</label><input id="ai-name" class="fld" data-aif="name" value="${esc(form.name)}" maxlength="40"></div>
    <div><label class="lbl" for="ai-model">모델</label><input id="ai-model" class="fld" data-aif="model" list="ai-models" value="${esc(form.model)}" placeholder="${esc(p.models[0] || 'llama3.1')}" autocomplete="off">
      <datalist id="ai-models">${p.models.map(m => `<option value="${esc(m)}">`).join('')}</datalist></div>
    <div><label class="lbl" for="ai-url">API 주소(Base URL)</label><input id="ai-url" class="fld" data-aif="base_url" value="${esc(form.base_url)}" autocomplete="off"></div>
    <div style="grid-column:1/-1"><label class="lbl" for="ai-key">API 키</label><input id="ai-key" class="fld" type="password" data-aif="api_key" value="${esc(form.api_key)}" placeholder="${esc(keyPh)}" autocomplete="new-password" spellcheck="false"></div>
   </div>
   <div class="lbl mt">기능 <span class="small muted">(모델마다 다릅니다. 지원하지 않는 기능을 켜면 그 작업에서 오류 → 다음 연결로 넘어갑니다)</span></div><div class="mb">${caps}</div>
   <div class="mb"><label class="small"><input type="checkbox" data-aib="external" ${form.external ? 'checked' : ''}> 외부 서비스(회사 밖 서버로 전송)</label>
    <span class="small muted"> · 끄면 사내 서버로 취급해 사내 데이터 작업에도 쓸 수 있습니다(Ollama·vLLM 등).</span></div>
   ${form.external ? `<div class="mb"><label class="small"><input type="checkbox" data-aib="company_data" ${form.company_data ? 'checked' : ''}> <b>사내 데이터 전송 허용</b></label>
    <div class="small muted">켜면 사내 데이터 분석(집계값)·문서 요약·1:1 대화 요약에 이 외부 서비스를 배정할 수 있습니다. 제공사의 데이터 보관·학습 정책을 확인한 뒤 켜세요.</div></div>` : ''}
   <div class="row"><button class="btn btn-p" data-act="ai-save">${editing ? '저장' : '추가'}</button><button class="btn" data-act="ai-cancel">취소</button>
    <span class="small muted">키는 서버에서 암호화해 저장하고 화면·로그에는 끝 4자리만 남습니다.</span></div></section>`;
}

function routeRows() {
  return D.tasks.map(t => {
    const ids = D.routing[t.id] || [], auto = !ids.length;
    const order = auto ? t.active : ids;
    const chain = order.map((id, i) => {
      const c = conn(id); if (!c) return '';
      const bad = t.blocked[id];
      const ctl = auto ? '' : `<button class="btn btn-xs" data-act="ai-rt-up" data-task="${t.id}" data-i="${i}" ${i ? '' : 'disabled'} aria-label="위로">↑</button><button class="btn btn-xs" data-act="ai-rt-del" data-task="${t.id}" data-i="${i}" aria-label="빼기">✕</button>`;
      return `<span class="ai-step">${i + 1}. ${esc(c.name)} <span class="small muted tabular">${esc(c.model)}</span>${bad ? ' ' + chip(bad, 'bad') : ''}${ctl}</span>`;
    }).join('<span class="muted"> → </span>') || `<span class="bad-t small">쓸 수 있는 연결 없음 — ${t.id === 'chat' ? 'my AI 는 일반 챗봇으로 답합니다' : '이 작업은 처리하지 않습니다'}</span>`;
    const addable = D.connections.filter(c => !ids.includes(c.id));     // 자동일 때는 모든 연결을 고를 수 있음(고르면 직접 지정 시작)
    const sel = `<select class="sel" data-airt="${t.id}" aria-label="${esc(t.name)}에 연결 추가"><option value="">+ 연결 추가</option>${addable.map(c => `<option value="${c.id}" ${t.blocked[c.id] ? 'disabled' : ''}>${esc(c.name)}${t.blocked[c.id] ? ' — ' + esc(t.blocked[c.id]) : ''}</option>`).join('')}</select>`;
    return `<tr><td><b>${esc(t.name)}</b>${t.company ? ' ' + chip('사내 데이터', 'warn') : ''}<div class="small muted">${esc(t.desc)}</div><div class="small muted">보내는 내용: ${esc(t.sends)}</div></td>
      <td>${auto ? chip('자동') + ' ' : ''}${chain}</td><td class="nw">${sel}${auto ? '' : ` <button class="btn" data-act="ai-rt-auto" data-task="${t.id}">자동으로</button>`}</td></tr>`;
  }).join('');
}

export function html() {
  if (!D) return `<section class="pane">${skel(6, 'table')}</section>`;
  return `<section class="pane scroll"><div class="row mb"><div class="bold grow">AI 연결 ${chip('소유자 전용')}</div>${form ? '' : '<button class="btn btn-p" data-act="ai-add">+ 연결 추가</button>'}</div>
   <div class="small muted mb">my AI·문서 요약에 쓸 AI 를 연결합니다. 제공사(Claude·GPT·Grok·Kimi·DeepSeek·Gemini) 또는 사내 서버(OpenAI 호환)를 고르고 API 키를 넣은 뒤 [테스트]로 확인하세요.
    하루 한도는 사람당 입력·출력 토큰 합산(둘 중 하나라도 채우면 그 사람은 다음 호출부터 일반 챗봇)이며, 연결별 오늘 사용량은 아래 표에 나옵니다. 웹 검색은 Claude·OpenAI GPT 연결이 지원합니다(연결의 '웹 검색' 체크, 그 밖의 연결은 일반 지식으로 답함).</div>
   ${connTable()}${formPane()}</section>
   <section class="pane scroll mt"><div class="bold mb">작업별 배정 (하이브리드)</div>
   <div class="small muted mb">작업마다 연결을 1개 이상 고르면 위에서부터 시도하고, 실패(키 오류·한도·장애·기능 미지원)하면 다음 연결로 넘어갑니다. 배정하지 않으면 '자동' — 기본 우선순위 <b>1. GPT-6 Luna → 2. Claude Haiku</b> → 나머지는 위 표 순서(쓸 수 없는 연결은 건너뜀).
    <b>사내 데이터</b> 작업은 사내 연결이나 '사내 데이터 전송 허용'을 켠 외부 연결만 배정됩니다. 답한 연결 이름은 사용자 화면의 처리 안내에 표시됩니다.</div>
   <table class="dtbl"><thead><tr><th style="width:34%">작업</th><th>사용 순서</th><th></th></tr></thead><tbody>${routeRows()}</tbody></table></section>`;
}

export function input(el) {
  if (form && el.dataset.aif) form[el.dataset.aif] = el.value;
}

export async function change(el) {
  const d = el.dataset;
  if (d.aipreset !== undefined) { form = { ...blank(el.value) }; return 'rerender'; }
  if (d.aic && form) { form.caps[d.aic] = el.checked; return; }
  if (d.aib && form) { form[d.aib] = el.checked; return 'rerender'; }
  if (d.airt && el.value) {
    const ids = [...(D.routing[d.airt] || []), el.value];      // 자동이던 작업은 고른 연결부터 직접 지정이 시작된다
    await saveRoute(d.airt, ids);
    return 'reload';
  }
}

async function saveRoute(task, ids) {
  D.routing = await put('/admin/ai/routing', { tasks: { [task]: ids } });
  toast('작업 배정을 저장했습니다.');
}

export async function act(a, el) {
  const id = el.dataset.id, task = el.dataset.task, i = +el.dataset.i;
  if (a === 'ai-add') { form = blank(); return false; }
  if (a === 'ai-cancel') { form = null; return false; }
  if (a === 'ai-edit') {
    const c = conn(id);
    form = { id, preset: c.preset, name: c.name, base_url: c.base_url, model: c.model, api_key: '', caps: { ...c.caps }, external: c.external, company_data: c.company_data };
    return false;
  }
  if (a === 'ai-save') {
    const body = { ...form }; delete body.id;
    if (form.id) { delete body.preset; if (!body.api_key) delete body.api_key; }
    if (!body.external) body.company_data = false;
    const c = form.id ? await patch('/admin/ai/connections/' + form.id, body) : await post('/admin/ai/connections', body);
    form = null; toast(`AI 연결 '${c.name}'을(를) 저장했습니다. [테스트]로 확인하세요.`);
    return;
  }
  if (a === 'ai-onoff') { await patch('/admin/ai/connections/' + id, { on: el.dataset.on === '1' }); return; }
  if (a === 'ai-del') { await del('/admin/ai/connections/' + id); toast('삭제했습니다.'); return; }
  if (a === 'ai-test') {
    const r = await post(`/admin/ai/connections/${id}/test`);
    lastTest[id] = r;
    toast(r.ok ? `연결 정상 (${r.ms}ms)` : `연결 실패: ${r.message}`);
    return;
  }
  if (a === 'ai-rt-up' || a === 'ai-rt-del') {
    const ids = [...D.routing[task]];
    if (a === 'ai-rt-up') [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; else ids.splice(i, 1);
    await saveRoute(task, ids); return;
  }
  if (a === 'ai-rt-auto') { await saveRoute(task, []); return; }
  return false;
}
