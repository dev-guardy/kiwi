import type { login as en } from '../en/login';

export const login: Record<keyof typeof en, string> = {
  'login.sso.state': '로그인 시간이 지났거나 다른 창에서 시작한 로그인. 다시 시도',
  'login.sso.denied': '사내 계정 로그인 취소됨',
  'login.sso.token': '사내 계정 서버의 응답을 확인하지 못함. 관리자에게 문의',
  'login.sso.provider': '사내 계정 서버에 연결하지 못함. 잠시 후 다시 시도',
  'login.sso.identity': '사내 계정에서 사용자 정보를 받지 못함. 관리자에게 문의',
  'login.sso.login_taken': '같은 아이디의 계정이 이미 있어 연결하지 못함. 관리자에게 문의',
  'login.sso.disabled': '사용이 중지된 계정. 관리자에게 문의',

  'login.failed': '로그인하지 못함',
  'login.lead': '자료를 올리면 글이 되고, 글은 검색됨',
  'login.lead.guest': '로그인하면 열람 권한이 있는 자료와 글까지 검색',
  'login.sso': '사내 계정으로 로그인',
  'login.or': '또는',
  'login.adminAccount': '관리자 계정',
  'login.username': '아이디',
  'login.showPassword': '비밀번호 표시',
  'login.hidePassword': '비밀번호 숨기기',
  'login.password': '비밀번호',
  'login.submit': '로그인',
  'login.submitting': '확인 중…',
  'login.local': '관리자 계정으로 로그인',
  'login.continue': '로그인 없이 계속 보기',

  // The first person to open a new installation makes its administrator (pages/FirstAdmin.tsx).
  'setup.lead': '새로 설치한 위키. 관리자 계정을 만들면 시작',
  'setup.login': '아이디',
  'setup.password.hint': '{min}자 이상',
  'setup.submit': '관리자 만들기',
  'setup.submitting': '만드는 중…',
};
