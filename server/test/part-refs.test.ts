/** What a passage refers to by the numbers English gives the parts of a document (segment/part-refs.ts). All made up. */
import { describe, expect, it } from 'vitest';
import { type Headed, partAmong, partNaming, partRefs, sourceNames } from '../src/segment/part-refs.ts';

const naming = partNaming(
  new Set(sourceNames('Harbour Lamps Handbook')),
  [
    '[BELLS] Pier, A., "Ringing of Bells after RFC 99001", RFC 99112, June 2022.\n[LAMPS]',
    'Quay, B., "Lamp Oil", ISO/IEC 99001:2022.',
    'Regulation (EU) 2099/679 on the lighting of harbours (the "HLR") applies.',
  ],
  new Set(['sgdpr']),
);
/** Each part read, the words that name it, and whose it is. */
const read = (text: string) => partRefs(text, naming).map((r) => [r.place, r.said, r.of?.printed ?? 'own']);

describe('the parts a passage names', () => {
  it('are its own source’s where nothing else is said', () => {
    expect(read('Trim the wick (see Section 5.6.4) as Appendix B shows.')).toEqual([
      ['Section 5.6.4', 'Section 5.6.4', 'own'],
      ['Appendix B', 'Appendix B', 'own'],
    ]);
    expect(read('Section 9 of this Handbook and § 7.2(a)(1) hold.').map((r) => [r[0], r[2]])).toEqual([
      ['Section 9', 'own'],
      ['Section 7.2', 'own'],
    ]);
  });

  it('are each of several, and those a range leaves out', () => {
    expect(read('Sections 3.1, 3.2 and 4 apply.').map((r) => r[0])).toEqual([
      'Section 3.1',
      'Section 3.2',
      'Section 4',
    ]);
    expect(read('under Articles 15 to 18').map((r) => r[0])).toEqual([
      'Article 15',
      'Article 16',
      'Article 17',
      'Article 18',
    ]);
    // An amount after the "and" is no part.
    expect(read('Sections 3 and 4 days later').map((r) => r[0])).toEqual(['Section 3']);
  });

  it('are another’s, by its number, by its name, by a tag of the list of references', () => {
    expect(read('as Section 7.1 of [BELLS] has it, and [LAMPS], Section 4.1')).toEqual([
      ['Section 7.1', 'Section 7.1 of [BELLS]', 'RFC 99112'],
      ['Section 4.1', '[LAMPS], Section 4.1', 'ISO/IEC 99001:2022'],
    ]);
    expect(read('Article 6(1) of the HLR; section 12 of the Pier Lighting Act 1998')).toEqual([
      ['Article 6', 'Article 6(1) of the HLR', 'Regulation (EU) 2099/679'],
      ['Section 12', 'section 12 of the Pier Lighting Act 1998', 'Pier Lighting Act 1998'],
    ]);
    expect(read('Art. 6 HLR').map((r) => [r[0], r[2]])).toEqual([['Article 6', 'Regulation (EU) 2099/679']]);
    // The same source by another edition's year is the same source.
    expect(partRefs('ISO/IEC 99001:2013, Section 3', naming)[0]!.of!.name).toBe(
      partRefs('Section 3 of ISO/IEC 99001', naming)[0]!.of!.name,
    );
  });

  it('are nobody’s where it cannot be told whose they are', () => {
    expect(read('section 12 of the Act')).toEqual([]);
    expect(read('Section 4 of that Regulation')).toEqual([]);
    expect(read('Having regard to the Pier Treaty, and Article 16 thereof,')).toEqual([]);
    expect(read('as Article 263 PTFU allows')).toEqual([]);
  });

  it('are read in Korean as well', () => {
    expect(read('심지는 3.2절과 부록 A를 따른다.')).toEqual([
      ['3.2', '3.2절', 'own'],
      ['Appendix A', '부록 A', 'own'],
    ]);
    expect(read('「등대관리법」 제5장과 등대관리법 시행령 제2장, ISO/IEC 99001의 5.2절에 따른다.')).toEqual([
      ['제5장', '「등대관리법」 제5장', '등대관리법'],
      ['제2장', '등대관리법 시행령 제2장', '등대관리법 시행령'],
      ['5.2', 'ISO/IEC 99001의 5.2절', 'ISO/IEC 99001'],
    ]);
    // A chapter with nothing said of whose it is: a rule's own, and in any other text of whatever rule is spoken of.
    const own = (text: string, rule: boolean) => partRefs(text, naming, { rule }).map((r) => [r.inside, r.place]);
    expect(own('제3장 제2절에 따른 점검', true)).toEqual([['제3장', '제2절']]);
    expect(own('제3장에서 별도로 규정한다', false)).toEqual([]);
    expect(own('자세한 것은 제3장을 참고한다', false)).toEqual([[undefined, '제3장']]);
    expect(own('같은 법 제3장에 따른 점검', true)).toEqual([]);
    // Each of several is of the rule named before the first, and those between two are meant.
    expect(own('제3장부터 제5장까지를 적용하지 아니한다', true).map((r) => r[1])).toEqual(['제3장', '제4장', '제5장']);
    expect(read('「등대관리법」 제3장부터 제5장까지, 이 편람 제2장 및 제4장').map((r) => [r[0], r[2]])).toEqual([
      ['제3장', '등대관리법'],
      ['제4장', '등대관리법'],
      ['제5장', '등대관리법'],
      ['제2장', 'own'],
      ['제4장', 'own'],
    ]);
    expect(own('같은 법 제3장 및 제5장에 따른 점검', true)).toEqual([]);
    // Sheets of paper and versions are no chapters.
    expect(own('사진 3장과 도면 2장, 3.2 버전', true)).toEqual([]);
  });

  it('say which wider part they stand in', () => {
    expect(partRefs('Clause 4 of Schedule 1 lists the oils.', naming)[0]).toMatchObject({
      place: 'Clause 4',
      inside: 'Schedule 1',
    });
  });
});

describe('the passage a part begins with', () => {
  const at = (label: string, path: string[] = []): Headed => ({ key: [...path, label].join(' > '), label, path });
  const passages = [
    at('1. Oil'),
    at('2. Wicks'),
    at('5.6.4. Quoted lamps', ['5. Lamps']),
    at('5.6.40. Other lamps', ['5. Lamps']),
    at('15.3.7. 206 lamps', ['15. Counts']),
    at('1. Buoys', ['Schedule 1']),
    at('2. Bells', ['Schedule 1']),
  ];
  const label = (place: string, from?: Headed, inside?: string) =>
    partAmong({ place, ...(inside ? { inside } : {}) }, passages, from)?.label;

  it('is under the heading of its number, however that is printed', () => {
    expect(label('Section 5.6.4')).toBe('5.6.4. Quoted lamps');
    expect(label('Section 15.3.7')).toBe('15.3.7. 206 lamps');
    expect(label('Section 9')).toBeUndefined();
  });

  it('is the nearest of several of one number, or the one in the part named', () => {
    expect(label('Section 1', passages[1])).toBe('1. Oil');
    expect(label('Section 1', passages[6])).toBe('1. Buoys');
    expect(label('Clause 2', passages[0], 'Schedule 1')).toBe('2. Bells');
  });

  it('is of the text, not a line left of the contents before it', () => {
    const book = [
      at('제2절 기름', ['제3장 등불']),
      at('제1조(목적)', ['제1장 총칙']),
      at('제9조(심지)', ['제3장 등불', '제1절 심지']),
      at('제10조(기름)', ['제3장 등불', '제2절 기름']),
      at('제11조(장부)', ['제4장 장부']),
    ];
    expect(partAmong({ place: '제3장' }, book, book[4])?.label).toBe('제9조(심지)');
    expect(partAmong({ place: '제4장' }, book, book[0])?.label).toBe('제11조(장부)');
  });
});

describe('the names a source goes by', () => {
  it('are its title, the number it gives or its file has, and its short name', () => {
    expect(sourceNames('Lamp Signals', 'rfc99110.html')).toEqual(['lampsignals', 'rfc99110']);
    expect(sourceNames('RFC 99112: Bells')).toContain('rfc99112');
    expect(sourceNames('Oil', 'NIST.SP.999-63b.pdf')).toContain('sp99963b');
    expect(sourceNames('Harbour Lighting Regulation (HLR)')).toContain('hlr');
  });

  it('are not those of what it is about', () => {
    expect(sourceNames('A survey of RFC 99110 in harbours')).toEqual(['asurveyofrfc99110inharbours']);
    expect(sourceNames('Port handbook', 'EN 2024 handbook.pdf')).toEqual(['porthandbook']);
  });
});
