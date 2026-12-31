import { describe, expect, it } from 'vitest';
import { namesSubject, placeFor } from '../src/compile/write/carried.ts';

describe('a line added to a page on one subject', () => {
  it('names the subject by its name, another name of it, or a word of a name of several words', () => {
    expect(namesSubject('Wang testified that he took a $1 million loan.[@seg_a]', ['Gary Wang'])).toBe(true);
    expect(namesSubject('- The exchange FTX froze withdrawals on Nov. 8.[@seg_a]', ['FTX', 'FTX Trading'])).toBe(true);
    expect(
      namesSubject('질병보건통합관리시스템의 웹신고는 권한 신청 뒤에 쓸 수 있다.[@seg_a]', ['질병보건통합관리시스템']),
    ).toBe(true);
  });

  it('does not when it is about another matter its source told beside the subject', () => {
    expect(
      namesSubject('- Yedidia said Bankman-Fried persuaded him to join Alameda after leaving Jane Street.[@seg_a]', [
        'Gary Wang',
      ]),
    ).toBe(false);
    expect(
      namesSubject('- Matt Huang testified that Paradigm invested $278 million in the exchange.[@seg_a]', [
        'Gary Wang',
        'Wang Gary',
      ]),
    ).toBe(false);
    // A short or lower-case word of a name is no name: "the" of "The Verge", "sam" of a sentence.
    expect(namesSubject('The judge asked the witness to slow down.[@seg_a]', ['The Verge'])).toBe(false);
  });
});

describe('the section an addition is for', () => {
  const page = () => [
    { heading: '', text: '자전거를 빌린다.' },
    { heading: '신청', text: '창구에 낸다.' },
  ];

  it('is the one of that name, or a new one', () => {
    const secs = page();
    expect(placeFor(secs, '## 신청').text).toBe('창구에 낸다.');
    placeFor(secs, '반납').text = '이레 안에 돌려준다.';
    expect(secs[2]).toEqual({ heading: '반납', text: '이레 안에 돌려준다.' });
  });

  it('is the text before the first heading where the reply names that, and never a heading called so', () => {
    const secs = page();
    expect(placeFor(secs, '(머리말)')).toBe(secs[0]);
    const none = page().slice(1);
    expect(placeFor(none, '(머리말)').heading).toBe('그 밖의 사항');
    expect(placeFor(none, '').heading).toBe('그 밖의 사항');
    expect(none).toHaveLength(2);
  });
});
