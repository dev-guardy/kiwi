import type { agent as en } from '../en/agent.ts';

export const agent: Record<keyof typeof en, string> = {
  'agent.nothing': '「{query}」에 맞는 자료 없음. 다른 표현이나 원문에 쓰였을 용어로 다시 찾을 것',
  'agent.searchFailed': '검색을 처리하지 못함. 잠시 뒤 다시 시도할 것',
  'agent.noRef': '그 ref에 해당하는 자료가 없거나 볼 수 없음. search 결과에 있던 ref를 그대로 넘길 것',
  'agent.openFailed': '자료를 열지 못함. 잠시 뒤 다시 시도할 것',
};
