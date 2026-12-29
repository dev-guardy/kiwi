import type { shell as en } from '../en/shell';

export const shell: Record<keyof typeof en, string> = {
  'shell.home': 'KiWi 첫 화면',
  'shell.skip': '본문으로 건너뛰기',
  'shell.nav': '주 메뉴',
  'shell.sections': '바로 가기',
  'shell.working_one': '에이전트 {n}명 작업 중',
  'shell.working_other': '에이전트 {n}명 작업 중',
  'shell.queued_one': '처리 중인 작업 {n}개',
  'shell.queued_other': '처리 중인 작업 {n}개',
  'shell.signIn': '로그인',
  'shell.signInHint': '로그인하면 열람 권한이 있는 자료와 글까지 검색',

  'nav.documents': '자료',
  'nav.recent': '최근 변경',
  'nav.office': '작업실',
  'nav.files': '파일',

  'spaces.title': '공간',
  'space.switch': '공간 바꾸기',
  'space.all': '공간 전체',
  'space.out': '위키로 나가기',
  'space.nowhere': '들어갈 수 없는 공간',
  'space.nowhere.body': '없어졌거나 멤버가 아닌 공간. 공간을 만든 사람이 멤버로 추가하면 열림',

  'theme.title': '화면 밝기',
  'theme.toLight': '밝은 화면으로',
  'theme.toDark': '어두운 화면으로',

  'user.account': '{name} 계정',
  'user.loginAdmin': '{login} · 관리자',
  'user.admin': '관리',
  'user.upload': '자료 올리기',
  'user.export': '글 내보내기 (ZIP)',
  'user.export.hint': '읽을 수 있는 모든 글을 마크다운 파일로 ZIP 하나에 담아 내려받기',
  'user.signOut': '로그아웃',

  'gate.signIn.title': '로그인이 필요한 화면',
  'gate.signIn.body': '자료를 올리고 처리 상황을 보려면 로그인 필요. 검색과 글 읽기는 로그인 없이 가능',
  'gate.adminsOnly.title': '자료는 관리자가 올림',
  'gate.adminsOnly.body': '자료 올리기는 관리자만 할 수 있음. 올릴 자료가 있으면 관리자에게 전달',

  'gate.admin.title': '관리자만 볼 수 있는 페이지',
  'gate.admin.body': '바꿀 것이 있으면 관리자에게 문의',
  'gate.admin.guest': '관리자 계정으로 로그인하면 열 수 있음',
  'gate.files.title': '자료 보관함은 관리자 전용',
  'gate.files.body': '자료는 검색에서 원본 파일로 열어 볼 수 있음. 찾은 쪽에서 바로 열림',

  'notFound.title': '이 주소에 페이지 없음',
  'notFound.body': '<b>{path}</b>: 잘못 입력한 주소이거나, 페이지가 옮겨졌거나 삭제되었을 수 있음',
  'notFound.search': '대신 검색해 보기',
  'notFound.links': '갈 수 있는 곳',
  'notFound.docs': '자료 전체',
  'notFound.recent': '최근 변경',
  'notFound.home': '첫 화면',

  'shell.down.title': '서버 응답 없음',
  'shell.down.body': '서버가 다시 시작하는 중이거나 연결이 끊겼을 수 있음. 몇 초마다 자동으로 다시 시도',
  'shell.pageFailed.title': '이 화면을 표시하지 못함',
  'shell.pageFailed.body': '화면을 그리다 문제가 생김. 다시 시도해도 안 되면 새로 고침',
  'shell.pageFailed.missing':
    '이 화면의 파일을 받지 못함. 연결이 잠시 끊겼거나 새 버전이 설치되었을 수 있으며, 새로 고침하면 다시 받음',
  'shell.pageFailed.offline': '인터넷 연결 끊김. 다시 연결되면 저절로 다시 불러옴',
  'shell.pageFailed.reload': '새로 고침',
  'shell.toTop': '맨 위로',

  'searchbox.placeholder.short': '검색',
  'searchbox.placeholder': '글, 파일, 사람, 일정 검색',
  'searchbox.placeholder.space': '이 공간에서 찾거나 묻기',
  'searchbox.label': '검색',
  'searchbox.clear': '지우기',
};
