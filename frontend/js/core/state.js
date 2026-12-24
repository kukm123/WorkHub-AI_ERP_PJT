/**
 * 화면 상태: 로그인 사용자, 현재 페이지. 서버 데이터는 각 페이지 모듈이 보관한다.
 * 구현 시점: Phase 0
 */
export const S = { user: null, page: 'my', ready: false, cfg: null };   // cfg = /auth/config (로그인 방식·개발 모드·위치 동의 필요 여부)
export const ROLE_NAME = { owner: '소유자', admin: '전사 관리자', org_admin: '조직 관리자', member: '직원' };
export const ST_NAME = { pending: '승인 대기', active: '활성', rejected: '반려', suspended: '정지' };
export const isAdmin = u => !!u && u.status === 'active' && (u.role === 'admin' || u.role === 'owner' || u.role === 'org_admin');   // 전사·조직 관리자 모두 관리 화면 사용
export const isGlobalAdmin = u => !!u && u.status === 'active' && (u.role === 'admin' || u.role === 'owner');                       // 전사 관리(가입 승인·설정·감사 등)
export const canTax = u => isGlobalAdmin(u) || (!!u && u.status === 'active' && !!u.tax_manager);      // 매입·매출 보기(소유자·전사 관리자·담당자)
export const canTaxConf = u => isOwner(u) || (!!u && u.status === 'active' && !!u.tax_manager);          // 홈택스 연결 설정
export const isOwner = u => !!u && u.status === 'active' && u.role === 'owner';
