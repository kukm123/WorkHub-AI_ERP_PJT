/**
 * 자동 출퇴근 A안(개발 계획서 4.9) — my AI 쪽 동작.
 * - /자동출퇴근            : 내 설정·오늘 확인 구간·이 기기 알림 상태 카드(자연어 예시를 누르면 입력창에 채워진다)
 * - /자동출퇴근 <인자>      : 설정 바꾸기(PUT). 보통은 자연어 → my AI 제안 카드(전 → 후) → [실행] 으로 온다.
 * - autoRun(kind)          : 알림을 눌러 열렸거나(?auto=in|out), 앱이 화면에 있을 때 확인 간격마다 위치를 재서 서버에 자동 기록을 요청.
 *                            사업장 → 출근·퇴근, 등록 거래처 → 직출근·직퇴근, 그 밖 → 기록 없이 '직접 기록하세요' 카드.
 * - 자동 기록은 본인이 [취소]할 때까지 유지(취소해도 기록은 '취소'로 남고 산정에서 빠진다).
 * 구현 시점: v4.43 (Phase 10)
 */
import { get, post, put } from '../core/api.js';
import { canPunch, getSamples, sel } from '../core/positions.js';
import * as push from '../core/push.js';
import { S } from '../core/state.js';
import * as M from './messages.js';

const NAME = { in: '출근', out: '퇴근' };
let cache = null, cacheAt = 0;
const tried = {};            // 'YYYY-MM-DD:in' → 마지막 시도 시각(ms) · 안내를 한 번만 하기 위한 표시

export async function info(force = false) {
  if (force || !cache || Date.now() - cacheAt > 5 * 60_000) { cache = await get('/attendance/auto'); cacheAt = Date.now(); }
  return cache;
}

/** 설정 카드 */
export async function show(extra = {}) {
  const v = await info(true);
  M.card({ type: 'auto', lines: v.lines, today: v.today, examples: v.examples, devices: v.devices, is_admin: v.is_admin,
    push: await push.state().catch(() => 'unsupported'), ...extra });
}

/** /자동출퇴근 인자 → 저장 */
export async function apply(args) {
  try {
    const r = await put('/attendance/auto', { args });
    cache = null;
    if (!r.saved) return show();
    await show({ before: r.before, after: r.after, scope: r.scope });
  } catch (e) { if (e.status === 401) throw e; M.bot('⚠ ' + e.message); }
}

/** 설정 카드의 [이 기기 알림 켜기/끄기] */
export async function togglePush(mid, on) {
  const m = M.find(mid);
  const msg = on ? await push.enable().catch(e => '⚠ ' + e.message) : await push.disable().catch(e => '⚠ ' + e.message);
  if (m) { m.card.push = await push.state().catch(() => 'unsupported'); M.save(); }
  M.sys(msg);
}

const told = new Set();      // 화면 자동 확인에서 '위치 밖' 안내를 한 구간에 한 번만

/** 자동 기록 시도. silent: 화면 자동 확인(구간 밖·대상 아님은 조용히 넘어가고, 위치 밖 안내는 구간마다 한 번). */
export async function run(kind, silent = false, key = '') {
  if (kind !== 'in' && kind !== 'out') return;
  if (!canPunch()) {
    if (!silent) M.bot(`자동 ${NAME[kind]}은 위치 확인이 필요해서 휴대폰에 설치한 워크 허브 앱에서만 됩니다. 여기서는 /${NAME[kind]} 으로 직접 기록해 주세요.`);
    return;
  }
  if (S.cfg?.geo_consent && !S.user?.geo_consent?.at) {
    if (!silent) M.bot(`자동 ${NAME[kind]} 전에 위치정보 수집·이용 동의가 필요합니다. /${NAME[kind]} 을 한 번 눌러 동의해 주세요.`);
    return;
  }
  try {
    const r = await post('/attendance/auto-punch', { kind, samples: await getSamples(sel.pos) });
    cache = null;
    M.card({ type: 'autodone', r, kind, state: '' });
  } catch (e) {
    if (e.status === 401) throw e;
    const code = e.code || '';
    if (silent && (code !== 'auto_outside' || told.has(key))) return;
    if (silent) told.add(key);
    M.card({ type: 'autofail', kind, code, text: e.message });
  }
}

/** 자동 기록 [취소] (대화 카드 또는 정보 패널) */
export async function cancel(pid, mid) {
  try {
    await post(`/attendance/punches/${encodeURIComponent(pid)}/cancel-auto`);
    cache = null;
    const m = mid && M.find(mid);
    if (m) { m.card.state = 'cancel'; M.save(); }
    M.bot('자동 기록을 취소했습니다. 기록은 \'취소\'로 남고 근무 산정에서 빠집니다. 필요하면 직접 다시 기록하세요.');
  } catch (e) {
    if (e.status === 401) throw e;
    M.bot('⚠ ' + e.message);
  }
}

const toMin = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };

/** 앱이 화면에 있을 때 1분마다 부른다: 확인 구간 안이고 간격이 지났고 아직 기록 전이면 조용히 자동 기록을 시도한다. */
export async function tick() {
  if (!canPunch() || document.hidden) return null;
  let v;
  try { v = await info(); } catch { return null; }
  const t = v.today;
  if (!t?.ok || !v.effective?.record) return null;
  const now = toMin(t.now);
  for (const kind of ['in', 'out']) {
    if ((t.skip || []).includes(kind)) continue;
    if (kind === 'in' && (t.punched_in || t.open)) continue;
    if (kind === 'out' && !t.open) continue;
    const w = t[kind], a = toMin(w.from), b = toMin(w.to);
    if (now < a || now > b) continue;
    const key = `${t.day}:${kind}`;
    if (Date.now() - (tried[key] || 0) < w.every * 60_000) continue;
    tried[key] = Date.now();
    cache = null;
    await run(kind, true, key);
    return kind;
  }
  return null;
}
