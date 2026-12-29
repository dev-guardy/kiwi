// A lead that says a thing once (compile/lead-once.ts), and a sentence of the body that comes again without its "but".
import { describe, expect, it } from 'vitest';
import { leadOnce } from '../src/compile/lead-once.ts';
import { withoutRepeatedLines } from '../src/compile/shape.ts';

describe('a lead', () => {
  it('names who holds a post as of the later month alone', () => {
    expect(
      leadOnce(
        '등대장은 등대를 맡아 지키는 사람이다[@seg_a]. 2026년 11월 기준 제12대 등대장은 한도윤이다. [@seg_b] 2026년 12월 기준 제12대 등대장은 한도윤이다. [@seg_c]',
      ),
    ).toBe('등대장은 등대를 맡아 지키는 사람이다[@seg_a]. 2026년 12월 기준 제12대 등대장은 한도윤이다. [@seg_c]');
    expect(
      leadOnce(
        'As of December 2026, the twelfth keeper is Ada Finch.[@seg_c] As of November 2026, the twelfth keeper is Ada Finch.[@seg_b]',
      ),
    ).toBe('As of December 2026, the twelfth keeper is Ada Finch.[@seg_c]');
  });

  it('keeps two months in which it was not the same', () => {
    const lead = '2026년 11월 기준 등대장은 한도윤이다.[@seg_b] 2026년 12월 기준 등대장은 오태경이다.[@seg_c]';
    expect(leadOnce(lead)).toBe(lead);
  });

  it('does not say a proviso again as a sentence of its own', () => {
    expect(
      leadOnce(
        '심의회는 이의를 다루려고 본부에 두는 기구이다. 다만, 관장이 처분한 경우와 제6조에 따라 관장에게 이의한 경우에는 재단에 둔다. [@seg_a] 관장이 처분한 경우와 운영규칙 제6조에 따라 관장에게 이의한 경우에는 재단에 둔다. 위원은 다섯 명으로 한다[@seg_a].',
      ),
    ).toBe(
      '심의회는 이의를 다루려고 본부에 두는 기구이다. 다만, 관장이 처분한 경우와 제6조에 따라 관장에게 이의한 경우에는 재단에 둔다. [@seg_a] 위원은 다섯 명으로 한다[@seg_a].',
    );
  });

  it('keeps sentences that say the same of another thing, or the opposite', () => {
    for (const lead of [
      '지각의 기본 처분은 정직에서 감봉, 무거우면 파면에서 강등, 가벼우면 감봉에서 견책이다.[@seg_a] 결근의 기본 처분은 정직에서 감봉, 무거우면 파면에서 강등, 가벼우면 감봉에서 견책이다.[@seg_a]',
      'The north lamp is lit at dusk and put out at dawn every day.[@seg_a] The south lamp is lit at dusk and put out at dawn every day.[@seg_a]',
      '야간 개관 신청서는 전날까지 총무과에 내야 한다.[@seg_a] 야간 개관 신청서는 전날까지 총무과에 내지 않아도 된다.[@seg_a]',
      '이용료는 1시간에 2,000원으로 한다.[@seg_a] 이용료는 1시간에 3,000원으로 한다.[@seg_b]',
    ])
      expect(leadOnce(lead)).toBe(lead);
  });
});

describe('a sentence of the body', () => {
  it('stands once where it comes again without the word that tied it', () => {
    const once = withoutRepeatedLines(
      '## 근무\n\n근무기간은 임용된 날부터 센다. 이 경우 교사와 조교로 일한 근무기간은 서로 더하지 않는다. [@seg_a] 교사와 조교로 일한 근무기간은 서로 더하지 않는다. [@seg_a]',
    );
    expect(once.body).toBe(
      '## 근무\n\n근무기간은 임용된 날부터 센다. 이 경우 교사와 조교로 일한 근무기간은 서로 더하지 않는다. [@seg_a]',
    );
  });
});
