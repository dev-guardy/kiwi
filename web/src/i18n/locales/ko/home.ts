import type { home as en } from '../en/home';

export const home: Record<keyof typeof en, string> = {
  'home.tabTitle': 'KiWi: 자료를 글로 엮고 찾는 위키',
  'home.popular.title': '많이 읽은 글',
  'home.recent.title': '최근 변경',
  'home.scope.label': '검색 범위',
  'home.scope.all': '모든 자료',
  'home.scope.hint': '검색을 시작할 자료 묶음',
  'home.empty.title': '아직 올린 자료 없음',
  'home.empty.body': '자료를 올리면 AI가 읽고, 문장마다 출처를 단 위키 글로 엮음. 원문이 바뀌면 글도 고쳐 씀',
  'home.empty.upload': '자료 올리기',
  'home.empty.ask': '첫 자료는 자료를 올릴 수 있는 사람이 올림',
  'home.failed': '첫 화면 목록을 불러오지 못함',
};
