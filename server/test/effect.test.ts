/** When an edition of a rule takes effect: from the addendum that came with it, not from the list of its amendments. */
import { describe, expect, it } from 'vitest';
import type { StoredProfile } from '../src/ingest/profile-check.ts';
import { datesOfRule } from '../src/ingest/profile-check.ts';
import { effectOf, effectOfEdition, gone, issuedIn, settleEffect } from '../src/segment/effect.ts';
import { segmentFile } from '../src/segment/segmenter.ts';

const file = (lines: string[]) => segmentFile({ format: 'hwpx', lines: lines.map((text) => ({ text })) } as never);

const RULE = [
  '제정 가람시 훈령 제12호(2020. 3. 2.)',
  '개정 가람시 훈령 제31호(2023. 7. 10.)',
  '개정 가람시 훈령 제45호(2026. 2. 4.)',
  '별빛도서관 운영 훈령',
  '제1조(목적) 이 훈령은 별빛도서관의 운영에 필요한 사항을 정한다.',
  '제2조(개관) 도서관은 오전 9시에 문을 연다.',
  '부칙 <제12호, 2020. 3. 2.>',
  '이 훈령은 발령한 날부터 시행한다.',
  '부칙 <제31호, 2023. 7. 10.>',
  '이 훈령은 2023. 7. 1.부터 소급하여 시행한다.',
];

describe('the day an addendum says', () => {
  it('reads a date, "the day it is issued" and a period gone by', () => {
    expect(effectOf('부칙\n이 규칙은 2026년 1월 8일부터 시행한다.')).toBe('2026-01-08');
    expect(effectOf("부 칙\n제1조(시행일) 이 훈령은 '10. 12. 7.부터 시행한다.")).toBe('2010-12-07');
    expect(effectOf('부칙\n이 훈령은 발령한 날로 부터 시행한다.', '2026-02-04')).toBe('2026-02-04');
    expect(effectOf('부칙\n이 규칙은 공포한 날로 시행한다.', '2022-02-15')).toBe('2022-02-15');
    expect(effectOf('부칙\n제1조(시행일) 이 법은 공포 후 6개월이 경과한 날부터 시행한다.', '2026-02-04')).toBe(
      '2026-08-05',
    );
    expect(effectOf('부칙\n①(시행일) 이 법은 공포후 3월이 경과한 날부터 시행한다.', '2000-12-26')).toBe('2001-03-27');
  });

  it('takes the rule and not its exception', () => {
    const text = '이 영은 공포한 날부터 시행한다. 다만, 제3조의 개정규정은 2027년 1월 1일부터 시행한다.';
    expect(effectOf(text, '2026-12-10')).toBe('2026-12-10');
  });

  it('says nothing of a day the words do not fix', () => {
    expect(
      effectOf('부칙\n이 영은 「가람시와 한빛시 간의 협정」이 발효하는 날부터 시행한다.', '2026-02-04'),
    ).toBeUndefined();
    expect(effectOf('부칙\n이 법은 공포 후 6개월이 경과한 날부터 시행한다.')).toBeUndefined();
    expect(effectOf('부칙\n이 훈령은 2026. 13. 40.부터 시행한다.')).toBeUndefined();
  });

  it('counts a period from the day after, to the end of a shorter month', () => {
    expect(gone('2026-08-31', 6, '개월')).toBe('2027-03-01');
    expect(gone('2026-01-30', 1, '월')).toBe('2026-03-01');
    expect(gone('2024-02-29', 1, '년')).toBe('2025-03-01');
    expect(gone('2026-02-04', 30, '일')).toBe('2026-03-07');
  });

  it('reads the day an addendum was issued from its mark', () => {
    expect(issuedIn('부칙 <제3211호, 2026. 9. 17.>')).toBe('2026-09-17');
    expect(issuedIn('부칙 <제2026-00호, 2026. 0. 00.>')).toBeUndefined();
  });
});

describe('the present edition of a rule', () => {
  it('takes effect as its own addendum says, not on the day the rule was first made', () => {
    const { header } = file([...RULE, '부칙 <제45호, 2026. 2. 4.>', '이 훈령은 2026. 3. 1.부터 시행한다.']);
    expect(header.issued_date).toBe('2026-02-04');
    expect(header.effective_date).toBe('2026-03-01');
  });

  it('has no day of effect where its addendum did not come along', () => {
    expect(file(RULE).header.effective_date).toBeUndefined();
  });

  it('is read from the first part of an addendum cut in two', () => {
    const header = { rule_no: '제45호', issued_date: '2026-02-04' };
    const part = (text: string) => ({ kind: 'addendum', label: '부칙 <제45호, 2026. 2. 4.>', text });
    expect(
      effectOfEdition(header, [
        part('부칙 <제45호, 2026. 2. 4.>\n이 훈령은 발령한 날부터 시행한다.'),
        part('부칙 <제45호, 2026. 2. 4.> (계속)\n| 구분 | 기관 |'),
      ]),
    ).toBe('2026-02-04');
  });

  it('is put right where an earlier reading took the first date of the list', () => {
    const { header, segments } = file([...RULE, '부칙 <제45호, 2026. 2. 4.>', '이 훈령은 발령한 날부터 시행한다.']);
    expect(settleEffect({ ...header, effective_date: '2020-03-02' }, segments).effective_date).toBe('2026-02-04');
    // A date before the issue that is no entry of the list is what the rule says of itself (it holds from then on).
    expect(settleEffect({ ...header, effective_date: '2026-01-01' }, segments).effective_date).toBe('2026-01-01');
    expect(settleEffect({ ...header, effective_date: '2020-03-02' }, []).effective_date).toBeUndefined();
  });

  it('goes over what a model read of the list', () => {
    const at = (value: string) => ({ value, segments: [0], confidence: 0.9 });
    const profile = { dates: { issued: at('2020-03-02'), effective: at('2020-03-02') } } as unknown as StoredProfile;
    const rule = { rule_no: '제45호', issued_date: '2026-02-04' };
    expect(datesOfRule(profile, { ...rule, effective_date: '2026-03-01' }).dates).toMatchObject({
      issued: { value: '2026-02-04' },
      effective: { value: '2026-03-01' },
    });
    expect(datesOfRule(profile, rule).dates.effective).toBeUndefined();
    expect(datesOfRule(profile, {})).toBe(profile);
  });
});

describe('an addendum of its own', () => {
  it('is one whatever the length of the law it is named after', () => {
    const long =
      '부칙(공고 방식 다양화를 위한 별빛도서관 운영 훈령 등 서른아홉 개 훈령의 일부개정에 관한 가람시 훈령) <제46호, 2026. 11. 10.>';
    const { segments } = file([...RULE, long, '이 훈령은 발령한 날부터 시행한다.']);
    const addenda = segments.filter((s) => s.kind === 'addendum');
    expect(addenda).toHaveLength(3);
    expect(addenda[2]!.label).toContain('제46호');
  });

  it('is not the word that stands over all of them', () => {
    const { segments } = file([
      ...RULE.slice(3, 6),
      '부칙',
      '부칙 <제12호, 2020. 3. 2.>',
      '이 훈령은 발령한 날부터 시행한다.',
    ]);
    const addenda = segments.filter((s) => s.kind === 'addendum');
    expect(addenda.map((s) => s.text)).toEqual(['부칙 <제12호, 2020. 3. 2.>\n이 훈령은 발령한 날부터 시행한다.']);
  });
});
