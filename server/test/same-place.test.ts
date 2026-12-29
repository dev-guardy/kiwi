import { describe, expect, it } from 'vitest';
import { SAME_PLACE, samePlaces, withSamePlaces } from '../src/segment/same-place.ts';

const marks = (text: string, page = false) => samePlaces(text, page).map((x) => `${x.said} → ${x.place}`);

describe('the place "the same" points at', () => {
  it('is the last one said of its kind, and is written beside the words', () => {
    expect(
      withSamePlaces(
        '③ 제8조제3항 또는 제4항에 따라 같은 조 제1항에 따른 기한보다 앞당겨진 기한으로 반납하는 사람의 연체료에 관하여는 같은 항에 따른 기한을 적용하여 정한다.',
      ),
    ).toBe(
      '③ 제8조제3항 또는 제4항에 따라 같은 조 제1항[→제8조제1항]에 따른 기한보다 앞당겨진 기한으로 반납하는 사람의 연체료에 관하여는 같은 항[→제8조제1항]에 따른 기한을 적용하여 정한다.',
    );
  });

  it('keeps the rule the article is of, by its name or by the word it goes by', () => {
    expect(
      marks(
        '「도서관법 시행령」 제12조제1항제1호에 따른 대출(이하 “대출”이라 한다), 같은 조 제2항에 따른 열람 또는 같은 조 제3항에 따른 복사',
      ),
    ).toEqual(['같은 조 제2항 → 「도서관법 시행령」 제12조제2항', '같은 조 제3항 → 「도서관법 시행령」 제12조제3항']);
    expect(marks('법 제34조제1항 각 호 외의 부분 단서에 따라 같은 항 각 호의 사항을 알려야 한다.')).toEqual([
      '같은 항 → 법 제34조제1항',
    ]);
    expect(marks('시행령 제14조의2제2항에 따라 이용하는 경우 같은 조 제1항 각 호의 사항')).toEqual([
      '같은 조 제1항 → 시행령 제14조의2제1항',
    ]);
  });

  it('reads the older words for it, and not the words that only begin so', () => {
    expect(marks('「도서관법」제15조 제1항은 나이를 정하고 있으나, 동조 제3항은 달리 정한다.')).toEqual([
      '동조 제3항 → 「도서관법」 제15조제3항',
    ]);
    expect(marks('제3조제1항에 따른 동호회와 이에 동조하는 사람, 위와 같은 조치와 같은 호실')).toEqual([]);
  });

  it('is nothing where several were said at once and it could be either', () => {
    expect(marks('제1항 및 제2항에 따른 신청을 받은 관장은 같은 항에 따라 처리한다.')).toEqual([]);
    expect(marks('제5조 및 제6조에 따른 회원은 같은 조 제2항의 서류를 낸다.')).toEqual([]);
    // Several paragraphs of one article: the article is known.
    expect(marks('제5조제1항 및 제2항에 따른 회원은 같은 조 제3항의 서류를 낸다.')).toEqual([
      '같은 조 제3항 → 제5조제3항',
    ]);
  });

  it('is nothing where the sentence tells of one article and names another on the way', () => {
    expect(
      marks('시행령 제14조는 법 제13조에 따라 신청하는 절차를 정하고 있는데, 동조 제1항은 관장에게 신청하도록 한다.'),
    ).toEqual([]);
    expect(marks('법 제13조는 회원의 자격을 정하고 있고, 같은 조 제2항은 예외를 둔다.')).toEqual([
      '같은 조 제2항 → 법 제13조제2항',
    ]);
  });

  it('is not carried over from another paragraph, a quotation or, in a page, another line', () => {
    expect(marks('① 제5조에 따른다.\n② 같은 조 제2항은 적용하지 아니한다.')).toEqual([]);
    expect(marks('제3조는 “제7조제1항에 따른 회원”이라 하고 있고, 같은 조 제2항은 다르다.')).toEqual([
      '같은 조 제2항 → 제3조제2항',
    ]);
    expect(marks('다음의 경우에는 제5조에 따른다.\n1. 같은 조 제2항의 서류를 낸 사람')).toEqual([
      '같은 조 제2항 → 제5조제2항',
    ]);
    expect(marks('- 제5조에 따른 회원\n- 같은 조 제2항의 서류', true)).toEqual([]);
  });

  it('leaves an amendment as it stands, which moves from place to place', () => {
    const amends = '제10조제2항 전단 중 “자료”를 “도서”로 하고, 같은 항 후단 중 “자료”를 “도서”로 한다.';
    expect(withSamePlaces(amends)).toBe(amends);
  });

  it('is told from the brackets of a source', () => {
    expect(SAME_PLACE.test(withSamePlaces('제5조제1항에 따라 같은 조 제2항의 서류'))).toBe(true);
    expect(SAME_PLACE.test(withSamePlaces('「도서관법」 제5조제1항에 따라 같은 조 제2항의 서류'))).toBe(true);
    expect(SAME_PLACE.test('[전문개정 2011. 5. 24.] [S1] [종전 제5조는 제6조로 이동]')).toBe(false);
  });
});
