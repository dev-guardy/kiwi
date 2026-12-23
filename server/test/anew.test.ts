/** When a page is written anew instead of amended (compile/write/anew.ts): what its passages say that was never read for it. No model, no database. */
import { describe, expect, it } from 'vitest';
import { unreadShare } from '../src/compile/write/anew.ts';

const article =
  '제3조(이용의 정지) ① 자리를 두 번 비운 사람은 이용을 정지할 수 있다.\n② 정지하는 기간은 시행령으로 정한다.';

describe('unreadShare', () => {
  it('is nearly all of an article read before as its heading alone', () => {
    expect(unreadShare([article], ['제3조(이용의 정지)'])).toBe(1);
  });

  it('is nothing where the same lines are cut into other passages', () => {
    const [first, second] = article.split('\n');
    expect(unreadShare([article], [second!, first!])).toBe(0);
    expect(unreadShare([first!, second!], [article])).toBe(0);
  });

  it('is the lines that are new, whatever breaks and spaces they are printed with', () => {
    const share = unreadShare([`${article}\n③ 정지된 사람은 이의를 신청할 수 있다.`], [article.replace(/ /g, '')]);
    expect(share).toBeGreaterThan(0.2);
    expect(share).toBeLessThan(0.4);
  });

  it('is nothing where there is nothing to read', () => {
    expect(unreadShare([], ['무엇이든'])).toBe(0);
  });
});
