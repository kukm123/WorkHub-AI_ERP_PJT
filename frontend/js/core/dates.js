/**
 * 표시용 날짜 함수. 계산(근태·초과)은 서버가 한다.
 * 날짜는 'YYYY-MM-DD' 문자열을 UTC 기준으로만 다룬다(브라우저 시간대·toISOString 시각 변환 문제 회피).
 * 서버가 주는 시각은 +09:00 오프셋 문자열이므로 HH:MM 은 문자열 자르기로 읽는다.
 * 구현 시점: Phase 0
 */
const D = s => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const fmt = d => d.toISOString().slice(0, 10);   // UTC 날짜만 넘기므로 안전
export const DOW = ['일', '월', '화', '수', '목', '금', '토'];
export const addDays = (s, n) => { const d = D(s); d.setUTCDate(d.getUTCDate() + n); return fmt(d); };
export const dow = s => D(s).getUTCDay();
export const mondayOf = s => addDays(s, -((dow(s) + 6) % 7));
export const md = s => `${+s.slice(5, 7)}/${+s.slice(8, 10)}(${DOW[dow(s)]})`;
/** 연도 표시: base(오늘)와 해가 다르면 '2027년 1/5(화)' */
export const mdy = (s, base) => (base && s.slice(0, 4) !== base.slice(0, 4) ? `${s.slice(0, 4)}년 ` : '') + md(s);
export const hm = iso => iso.slice(11, 16);
export const dayOf = iso => iso.slice(0, 10);
export const hh = m => (m / 60).toFixed(1) + 'h';
