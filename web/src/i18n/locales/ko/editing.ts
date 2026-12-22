import type { editing as en } from '../en/editing';

export const editing: Record<keyof typeof en, string> = {
  'locks.lock': '잠그기',
  'locks.unlock': '잠금 풀기',
  'locks.locked': '자동 편집 잠김',
  'locks.lockNamed': '‘{heading}’ 구간 자동 편집 잠그기',
  'locks.unlockNamed': '‘{heading}’ 구간 잠금 풀기',
  'locks.lockedNamed': '‘{heading}’ 구간 자동 편집 잠김',
  'locks.by': '{name} 잠금',
  'locks.lockTitle': '‘{heading}’ 구간 잠그기',
  'locks.lockBody':
    '에이전트가 이 구간을 지금 문장 그대로 두고, 근거 자료가 바뀌면 고쳐 쓰는 대신 사람이 검토할 편집 제안을 올림. 사람은 지금처럼 편집 가능',
  'locks.unlockTitle': '‘{heading}’ 구간 잠금 풀기',
  'locks.unlockBody': '다음 갱신부터 에이전트가 이 구간을 다시 고쳐 쓸 수 있음. 잠근 이유:',
  'locks.reason': '이유',
  'locks.reasonPlaceholder': '예: 법무 검토를 마친 문구',
  'locks.reasonNeeded': '다음에 볼 사람을 위해 이유 입력 필요',
  'locks.failed': '잠금을 바꾸지 못함. 다시 시도',
  'locks.panel': '자동 편집 잠금',
  'locks.count_one': '{n}개 잠김',
  'locks.count_other': '{n}개 잠김',
  'locks.none': '없음',
  'locks.panelNote': '잠긴 구간은 에이전트가 갱신해도 문장이 그대로 남고, 고칠 내용은 편집 제안으로 올라옴',
  'locks.noSections': '이 글에 잠글 수 있는 문단 제목 없음',
  'locks.lost': '지금 글에 없는 제목',
  'people.editor': '편집자',

  'history.revert_why': '되돌리는 이유',
  'history.revert_note': '메모',
  'history.revert_note_optional': '메모 (선택)',
  'history.revert_memo': '이유는 에이전트에게 전달되고, 근거 자료의 새 판이 나오기 전에는 같은 변경을 다시 하지 않음',
  'history.revert_needed': '이유 선택 또는 입력 필요',
  'history.undo.standing': 'AI는 근거 자료의 새 판이 나오기 전에는 이 변경을 다시 하지 않음',
  'history.undo.lapsed': '이후 근거 자료가 새 판이 되어 AI가 다시 검토할 수 있음',
  'history.undo.lifted':
    'r{seq}에서 {name} 님이 이 되돌리기를 취소해 변경이 다시 반영됨. AI도 같은 변경을 다시 할 수 있음',
  'history.agentThen': '당시 이름 {name}',

  'recent.run.refresh_one': '작성 지침이 바뀌어 글 {n}편을 다시 씀',
  'recent.run.refresh_other': '작성 지침이 바뀌어 글 {n}편을 다시 씀',
  'recent.run.review_one': '검증 지적을 다시 확인해 글 {n}편을 고침',
  'recent.run.review_other': '검증 지적을 다시 확인해 글 {n}편을 고침',
  'recent.run.other_one': '정기 점검으로 글 {n}편을 고침',
  'recent.run.other_other': '정기 점검으로 글 {n}편을 고침',

  'ai.reason.section_locked': '잠긴 구간에 고칠 내용이 생김',
} as const;
