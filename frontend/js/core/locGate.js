/**
 * 정확한 위치(GPS) 권한 요청 — 설치한 휴대폰 앱(PWA)에서 실행할 때마다 확인한다(v4.88).
 * - 설치 때 미리 허용받을 수는 없다(웹 앱은 권한을 미리 줄 수 없음). 그래서 앱을 열 때 상태를 보고, 아직 허용 전이면 묻는다.
 * - 브라우저가 '허용 안 함'을 기억하고 있으면 다시 묻지 못하므로, 그때는 휴대폰 설정에서 켜는 방법을 안내한다.
 * - '앱 사용 중에만 허용'도 허용으로 본다(앱을 쓰는 동안 위치를 쓴다). 정확도가 너무 낮으면(대략적 위치) '정확한 위치'를 켜 달라고 한다.
 * - 휴대폰이 아니거나 설치한 앱이 아니면 아무것도 묻지 않는다(GPS 출퇴근은 그 조건에서만 한다).
 */
import { S } from './state.js';
import { confirmDialog } from './dialog.js';
import { COARSE_M, isPhone, isStandalone } from './positions.js';

/** 'granted' | 'prompt' | 'denied' | 'unknown' */
export async function locState() {
  try { return (await navigator.permissions?.query({ name: 'geolocation' }))?.state || 'unknown'; } catch { return 'unknown'; }
}

/** 권한 요청 창을 띄운다(정확한 위치 요청). 결과: 'granted' | 'coarse' | 'denied' | 'error' */
export function askPrecise() {
  return new Promise(res => {
    if (!navigator.geolocation) return res('error');
    navigator.geolocation.getCurrentPosition(
      p => res(p.coords.accuracy > COARSE_M ? 'coarse' : 'granted'),
      e => res(e.code === 1 ? 'denied' : 'error'),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  });
}

const HOW = '휴대폰 설정 › 앱 › 워크 허브 › 권한 › 위치에서 "정확한 위치"(또는 "앱 사용 중 허용")를 켜 주세요.';

/** 설치한 휴대폰 앱을 열 때 한 번 확인한다. 허용 상태가 아니면 묻는다. */
export async function ensureLocation() {
  if (!S.user || !isPhone() || !isStandalone()) return;
  const st = await locState();
  if (st === 'granted') {
    // '허용'이어도 '대략적 위치'만 허용됐을 수 있다(안드로이드). 조용히 한 번 재서 흐리면 정확한 위치를 켜라고 안내한다.
    if ((await askPrecise()) === 'coarse') await confirmDialog(`위치가 대략적으로만 잡히고 있습니다. 정확한 출퇴근 기록을 위해 ${HOW}`, { ok: '확인', cancel: '나중에' });
    return;
  }
  if (st === 'denied') {
    await confirmDialog(`위치 권한이 꺼져 있어 GPS 출퇴근을 기록할 수 없습니다. ${HOW}`, { ok: '확인', cancel: '나중에' });
    return;
  }
  const yes = await confirmDialog('출퇴근을 GPS로 기록하려면 정확한 위치 권한이 필요합니다. 지금 허용하시겠습니까? (앱을 쓰는 동안만 허용해도 됩니다)', { ok: '허용', cancel: '나중에' });
  if (!yes) return;
  const r = await askPrecise();
  if (r === 'denied') await confirmDialog(`위치 권한이 허용되지 않았습니다. ${HOW}`, { ok: '확인', cancel: '나중에' });
  else if (r === 'coarse') await confirmDialog(`위치가 대략적으로만 잡힙니다. 정확한 출퇴근 기록을 위해 ${HOW}`, { ok: '확인', cancel: '나중에' });
}
