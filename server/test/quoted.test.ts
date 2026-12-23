import { describe, expect, it } from 'vitest';
import { copiedWords, says } from '../src/search/quoted.ts';

describe('a sentence copied out of a source', () => {
  it('is told from a name, a place and a few words', () => {
    expect(copiedWords('가람시 주차관리 규정')).toBeUndefined();
    expect(copiedWords('견인 유예 시간')).toBeUndefined();
    expect(copiedWords('towing grace period today')).toBeUndefined();
    expect(copiedWords('견인 유예시간은 35분으로 하되 우천 시에는')).toBeDefined();
    expect(copiedWords('The towing grace period is 35 minutes in rain')).toBeDefined();
  });

  it('is found whatever its spacing, punctuation and line breaks', () => {
    const words = copiedWords('견인 유예시간은 35분으로 하되, 우천 시에는 50분으로 한다')!;
    expect(says('제7조(견인) ① 견인 유예시간은 35분으로\n하되 우천시에는 50분으로 한다. ② 삭제', words)).toBe(true);
    expect(says('제7조(견인) ① 견인 유예시간은 45분으로 하되 우천 시에는 50분으로 한다.', words)).toBe(false);
  });
});
