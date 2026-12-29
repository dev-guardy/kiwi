/** What is searched of a long question (search/asked.ts): what it asks, wherever in it that stands. Pure. */
import { describe, expect, it } from 'vitest';
import { ASKED_CHARS, askOf } from '../src/search/asked.ts';

const told = [
  '저는 별빛도서관 분관에서 대출 업무를 맡고 있습니다.',
  '지난달부터 단체 회원이 늘어 한 번에 서른 권 넘게 빌리는 일이 잦아졌습니다.',
  '어제는 어린이집 한 곳이 그림책 마흔 권을 빌리겠다고 했는데 전산에서는 스무 권까지만 처리됩니다.',
  '예전 담당자는 따로 대장에 적고 내주었다고 하지만 근거를 찾지 못했습니다.',
  '분관장도 자리를 비워 물어볼 사람이 없고 어린이집에서는 이번 주 안에 답을 달라고 합니다.',
  '다른 분관에서는 관장이 허락하면 더 빌려준다는 말도 있었지만 문서로 확인된 것은 아닙니다.',
  '전산 업체에도 물어보았지만 한도를 바꾸려면 규정의 어느 조항에 따른 것인지 적어 내라고만 합니다.',
];

describe('what is searched of a question', () => {
  it('is all of it where it is short', () => {
    expect(askOf('  단체 회원은\n몇 권까지 빌릴 수 있나요?  ')).toBe('단체 회원은 몇 권까지 빌릴 수 있나요?');
  });

  it('is what it asks where it is long, with what it is about, in the order written', () => {
    const q = [...told, '단체 회원에게 정해진 권수보다 많이 빌려줄 수 있나요?', '근거 조항도 알려 주세요.'].join(' ');
    expect(q.length).toBeGreaterThan(ASKED_CHARS);
    const s = askOf(q);
    expect(s.length).toBeLessThanOrEqual(ASKED_CHARS);
    expect(s.startsWith(told[0]!)).toBe(true);
    expect(s.endsWith('단체 회원에게 정해진 권수보다 많이 빌려줄 수 있나요? 근거 조항도 알려 주세요.')).toBe(true);
  });

  it('keeps what the asking sentence points back to, before the circumstances told ahead of it', () => {
    const q = [...told, '규정에는 단체 회원의 한도가 회원과 다르다고 되어 있습니다.', '이 경우 몇 권인가요?'].join(' ');
    expect(askOf(q)).toMatch(/규정에는 단체 회원의 한도가 회원과 다르다고 되어 있습니다\. 이 경우 몇 권인가요\?$/);
    const apart = ['단체 회원의 대출 권수를 확인하려고 합니다.', ...told, '이 경우 몇 권인가요?'].join(' ');
    expect(askOf(apart)).toMatch(/^단체 회원의 대출 권수를 확인하려고 합니다\. .*이 경우 몇 권인가요\?$/);
  });

  it('is what it asks first where the circumstances come after', () => {
    expect(askOf(`단체 회원에게 더 빌려줄 수 있나요? ${told.join(' ')}`)).toMatch(
      /^단체 회원에게 더 빌려줄 수 있나요\? /,
    );
  });

  it('is its last words where it is one long sentence', () => {
    const s = askOf(`${'자료를 정리하다가 알게 된 일인데 '.repeat(20)}단체 회원의 대출 권수를 알려 주세요`);
    expect(s.length).toBeLessThanOrEqual(ASKED_CHARS);
    expect(s.endsWith('단체 회원의 대출 권수를 알려 주세요')).toBe(true);
    expect(s).toMatch(/^(자료를|정리하다가|알게|된|일인데) /);
    expect(askOf('가'.repeat(900))).toHaveLength(ASKED_CHARS);
  });
});
