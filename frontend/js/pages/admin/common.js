/**
 * 관리 화면 공통: 설정 캐시(조직·사업장·근로제도), 인사정보 폼, 소유자 전용 판정.
 * 구현 시점: Phase 1
 */
import { get } from '../../core/api.js';
import { esc } from '../../core/util.js';

export const SET = { data: null };
export async function loadSettings() { SET.data = await get('/admin/settings'); return SET.data; }

export const PARENT_KINDS = { 본부: [], 팀: ['본부'], 파트: ['본부', '팀'] };
export const orgLevel = (orgs, id) => orgs.find(o => o.id === id)?.depth ?? 0;

export const HR_LABEL = { empNo: '사번', rank: '직급', hire: '입사일', org: '소속 조직', site: '근무지' };
export const hrMissing = f => Object.keys(HR_LABEL).filter(k => !String(f[k] ?? '').trim());

/** 인사정보 입력 폼. 입력값은 form 객체에 data-hr 로 바인딩(main 의 input 이벤트 → 각 탭 input()). */
export function hrForm(f) {
  const s = SET.data;
  const inp = (k, lb, t = 'text') => `<div><label class="lbl" for="hr-${k}">${lb}</label><input id="hr-${k}" class="fld" type="${t}" data-hr="${k}" value="${esc(f[k] ?? '')}"></div>`;
  const sel = (k, lb, opts) => `<div><label class="lbl" for="hr-${k}">${lb}</label><select id="hr-${k}" class="sel" style="width:100%" data-hr="${k}">${opts.map(([a, b]) => `<option value="${esc(a)}" ${String(f[k] ?? '') === String(a) ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select></div>`;
  // 운영 첫 기동 직후엔 조직·사업장이 없어 필수 항목을 고를 수 없다 → 어디서 먼저 만들지 안내
  const ranks = s.ranks || [];
  const curRank = String(f.rank ?? '');
  const rankOpts = [['', '선택']].concat(ranks.map(r => [r, r]));
  if (curRank && !ranks.includes(curRank)) rankOpts.push([curRank, curRank + ' (목록에 없음)']);
  const need = [!s.orgs.length && ['org', '조직·근로제도', '소속 조직'], !s.sites.length && ['place', '사업장·거래처', '근무지(사업장)'], !ranks.length && ['ranks', '직급', '직급']].filter(Boolean);
  const what = need.map(n => n[2]).join(' · ');
  const pre = need.length ? `<div class="warn-box mb" role="note"><b>먼저 만들어야 합니다: ${what}</b>
    아직 하나도 등록되지 않아 아래에서 고를 수 없습니다(필수 항목).
    <div class="row mt">${need.map(([k, n]) => `<button class="btn" data-act="adm-tab" data-id="${k}">${n} 탭으로 이동</button>`).join('')}</div></div>` : '';
  return `${pre}<div class="grid2">
    ${inp('empNo', '사번')}${sel('rank', '직급', rankOpts)}${inp('hire', '입사일', 'date')}
    ${sel('org', '소속 조직 (본부 › 팀 › 파트 / 본부 › 팀 / 본부 › 파트 / 본부)', [['', '선택']].concat(s.orgs.map(o => [o.id, o.path + '  (' + o.kind + ')'])))}
    ${sel('regime', '근로제도', [['', '조직 설정 따름']].concat(s.regimes.map(r => [r.id, '개별: ' + r.name])))}
    ${inp('wage', '시급(원, 비우면 최저시급)', 'number')}
    ${sel('type', '고용형태', ['정규직', '계약직', '파견', '인턴'].map(x => [x, x]))}
    ${sel('site', '근무지(GPS)', [['', '선택']].concat(s.sites.map(x => [x.id, x.name])))}
    ${inp('rankSince', '현 직급 발령일(비우면 입사일, 직급을 바꾸면 오늘로 자동 기록)', 'date')}
    ${inp('leave', '기초 이월 연차(일) · 시스템 도입 시 잔여', 'number')}</div>`;
}

export function defaultHr(base = {}) {
  return { type: '정규직', leave: 0, wage: '', regime: '', org: '', site: SET.data.sites[0]?.id || '', ...base };
}
