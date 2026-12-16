import type { review as en } from '../en/review.ts';

export const review: Record<keyof typeof en, string> = {
  'review.missing': '편집 제안을 찾을 수 없음. 근거 자료와 함께 삭제되었을 수 있음',
  'review.decided': '이미 결정된 편집 제안',
  'review.stale': '이 편집 제안이 작성된 뒤 글이 바뀜. 승인하면 그 변경이 사라지므로 지금 글을 바탕으로 다시 작성 필요',
  'review.locked':
    '이 글은 AI 편집이 잠겨 있고, 이 편집 제안은 글이 인용한 근거 구간의 변경에 답하는 것이 아님. 다시 작성하게 하려면 먼저 잠금 해제',
  'review.reasonNeeded': '거절 이유를 고르거나 직접 적어야 함. 에이전트가 다음에 이 글을 쓸 때 이 이유를 전달받음',
  'review.evidenceChanged':
    '이 편집 제안이 새로 인용한 근거 구간 가운데 작성 이후 바뀌었거나 삭제된 것이 있음. 지금 자료를 바탕으로 다시 작성 필요',
  'review.nothingTaken': '게시할 변경 하나 이상 선택 필요',
  'review.lockedRebuild': '이 글은 AI 편집이 잠겨 있음. 다시 쓰게 하려면 먼저 잠금 해제',
  'review.badMode': '자동, 검토 후 게시, 잠금, 위키 설정 따름 중에서 선택',
  'review.pauseReason': '에이전트를 멈추는 이유 입력 필요. 쉬고 있는 에이전트를 보는 모든 사람에게 이 이유가 보임',
};
