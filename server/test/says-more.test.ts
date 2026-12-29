import { describe, expect, it } from 'vitest';
import { saysMore } from '../../web/src/says-more.ts';

describe('what a case is about, beside its title', () => {
  it('is left out where it is the title over again', () => {
    expect(saysMore('야간에 등대를 개방하는 것이 가능한지 여부', '야간에 등대를 개방하는 것이 가능한지')).toBe(false);
    expect(
      saysMore('Whether leave can be carried over to the next year', 'Leave can be carried over to the next year'),
    ).toBe(false);
    expect(saysMore('부표 색상', '부표 색상')).toBe(false);
  });

  it('is shown where it tells more', () => {
    expect(
      saysMore(
        '1. 임기 2년에 대리 근무한 기간이 들어가는지, 2. 임기 중에 자리를 옮길 수 있는지',
        '관리소장의 임기 관련',
      ),
    ).toBe(true);
    expect(saysMore('The lift stopped between floors twice in a week.', 'Lift')).toBe(true);
  });
});
