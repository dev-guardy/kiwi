import type { edit as en } from '../en/edit.ts';

export const edit: Record<keyof typeof en, string> = {
  'edit.signIn': '편집하려면 로그인 필요',
  'edit.adminsOnly': '이 위키는 관리자만 글을 편집할 수 있음',
  'edit.empty': '본문이 비어 있음',
  'edit.tooLong': '{label:이/가} 너무 김 (최대 {max}자)',
  'edit.rawCitation': '출처는 [3]처럼 출처 목록의 번호로 적어야 함',
  'edit.unknownCitation': '출처 목록에 없는 번호: {numbers}. 숫자를 글자 그대로 쓰려면 \\[{first}]처럼 적어야 함',
  'edit.unknownMark': '알 수 없는 개정 표시({{개정:…}})가 있음. 원래 있던 표시만 옮기거나 지울 수 있음',
  'edit.badLink': 'http, https, mailto 주소만 연결 가능',
  'edit.unchanged': '바뀐 내용 없음',
  'edit.conflict': '편집하는 동안 글이 바뀜',
  'edit.otherSources': '그 판은 지금 글과 다른 자료로 쓰여 되돌릴 수 없음',
  'edit.sameText': '그 판과 지금 글의 내용이 같음',
  'edit.noSection': '지금 글에 그 구간이 없거나 같은 제목의 구간이 둘 이상',
  'edit.noRevision': '그 판을 찾을 수 없음',
};
