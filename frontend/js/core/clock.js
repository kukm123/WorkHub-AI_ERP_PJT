/**
 * 서버 시각 추정: 마지막으로 받은 서버 시각과 브라우저 경과 시간으로 '지금 서버 시각'을 추정한다(표시 전용).
 * 서버의 가상 시각(개발 도구)을 쓰는 동안에도 화면의 시각이 서버와 같은 기준으로 보이게 한다.
 * (+9시간 이동한 epoch 에 toISOString 을 쓰는 것은 의도된 계산이며, 로컬 시간대와 무관하다)
 * 구현 시점: Phase 2
 */
let offset = 0;
export function sync(serverIso) { offset = Date.parse(serverIso) - Date.now(); }
export function nowIso() {
  return new Date(Date.now() + offset + 9 * 3600e3).toISOString().slice(0, 19) + '+09:00';
}
