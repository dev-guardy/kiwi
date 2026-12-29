import { describe, expect, it } from 'vitest';
import type { Line, ParsedFile } from '../src/parse/types.ts';
import { annexHead, annexKeys, onlyNamed, speaksOfAnnex, titlesListed, titleUnder } from '../src/segment/annex.ts';
import { segmentFile } from '../src/segment/segmenter.ts';

describe('the appendices of a regulation', () => {
  it('tells a sentence that amends an appendix from the title of one', () => {
    for (const line of [
      '[별표 1]의 견인료란을 다음과 같이 한다.',
      '[별표]중 차고란을 다음과 같이 한다.',
      '별표 6을 삭제한다.',
      '별표 1 제3호사목 중 “주차장”을 “차고지”로 한다.',
      '별지 제1호서식부터 별지 제4호서식까지를 각각 삭제한다.',
      '별표 2와 같다.',
    ])
      expect(speaksOfAnnex(line), line).toBe(true);
    for (const line of [
      '[별표 1] 의료기관의 시설 기준(제3조 관련)',
      '별표 1',
      '별표 2 중요시설의 범위',
      '[별지 제3호서식] 견인 확인서',
      '【별지 제5호 서식】 (제5조제2항 관련)',
      '[별표 6] 삭제 <2016. 6. 28.>',
    ])
      expect(speaksOfAnnex(line), line).toBe(false);
  });

  it('tells an appendix its file only names from one with its text, and from a deleted one', () => {
    expect(onlyNamed('[별표 5] 견인 대상 차량의 범위(제44조제5항 관련)')).toBe(true);
    expect(onlyNamed('[별표 5] 견인 대상 차량의 범위(제44조제5항 관련)\n1. 화물차\n2. 승합차')).toBe(false);
    expect(onlyNamed('[별표 6] 삭제 <2016. 6. 28.>')).toBe(false);
    expect(onlyNamed('별표 6을 삭제한다.')).toBe(false);
    expect(onlyNamed('별표 / 서식')).toBe(false);
    expect(onlyNamed('제5조(견인료) 견인료는 별표 1과 같다.')).toBe(false);
  });

  it('gives the appendix in force the number an old amendment had taken', () => {
    const passages = [
      { ordinal: 1, key: '제1조', text: '제1조(목적) 이 영은 견인에 관한 사항을 정한다.' },
      { ordinal: 2, key: '별표 1', text: '[별표 1]의 견인료란을 다음과 같이 한다.' },
      { ordinal: 3, key: '별표 1 (2)', text: '별표 1 제3호 중 “대”를 “차”로 한다.' },
      { ordinal: 4, key: '별표 1 (3)#1', text: '[별표 1] 견인료(제3조 관련)\n| 차종 | 요금 |' },
      { ordinal: 5, key: '별표 1 (3)#2', text: '별표 1 (계속)\n| 화물 | 4만 원 |' },
      { ordinal: 6, key: '별표 2', text: '[별표 2] 보관료(제4조 관련)' },
    ];
    expect([...annexKeys(passages)]).toEqual([
      [2, '부칙 별표 1'],
      [3, '부칙 별표 1 (2)'],
      [4, '별표 1#1'],
      [5, '별표 1#2'],
    ]);
    const once = passages.map((p) => ({ ...p, key: annexKeys(passages).get(p.ordinal) ?? p.key }));
    expect(annexKeys(once).size).toBe(0);
  });
});

describe('the forms of a rule', () => {
  it('reads the number of one however it is printed', () => {
    for (const [line, key, title] of [
      ['[별표 5-2] 대출 한도', '별표 5의2', '대출 한도'],
      ['【별지 제15호의2 서식】', '별지 15의2', ''],
      ['별지 1-2호 서식', '별지 1의2', ''],
      ['■ 별빛도서관 운영규정 [별지 제3호서식] <개정 2024. 3. 2.>', '별지 3', '<개정 2024. 3. 2.>'],
      ['도서관법 시행규칙 [별표 1]', '별표 1', ''],
    ] as const)
      expect([line, annexHead(line)?.key, annexHead(line)?.title]).toEqual([line, key, title]);
    expect(annexHead('별표 및 별지 목차')).toMatchObject({ key: '별표 및 별지 목차', list: true });
  });

  it('opens none at what a letter says comes with it, at a sentence about one, or where a rule is quoted', () => {
    for (const line of [
      '붙임 회의 자료 1부. 끝.',
      '별표 1과 같다.',
      '도서관법 시행규칙 [별지 제3호서식]에 따라 신청한다.',
      '대출 신청서는 별지 제1호서식과 같다.',
    ])
      expect(annexHead(line), line).toBeUndefined();
  });

  it('is called by the line or the cell under its number', () => {
    expect(titleUnder(['(앞쪽)', '회 원 가 입 신 청 서', '성명'])).toBe('회원가입신청서');
    expect(titleUnder(['| 대출 정지 통지서 | 대출 정지 통지서 |', '| 성명 |  |'])).toBe('대출 정지 통지서');
    expect(titleUnder(['(제12조제2항 관련)', '<연체료 산정 기준>'])).toBe('연체료 산정 기준');
    expect(titleUnder(['성 명 :', '주 소 :'])).toBeUndefined();
    expect(titleUnder(['1. 신청인은 다음 사항을 확인한다.'])).toBeUndefined();
    expect(titleUnder(['등록번호 자료운영과-'])).toBeUndefined();
  });

  it('is called by the list of them where its own sheet does not say', () => {
    const list = [
      '별지 목차',
      '1 회원가입신청서 제5조 12',
      '2의2 분실 신고서 제9조제1항 14 3 삭제',
      '| 4 | 답변서 | 제11조 | 16 |',
    ];
    expect([...titlesListed(list.join('\n'))]).toEqual([
      ['별지 1', '회원가입신청서'],
      ['별지 2의2', '분실 신고서'],
      ['별지 4', '답변서'],
    ]);
  });

  it('stands apart from the addenda before it, with its name, though its number is drawn in a table', () => {
    const line = (text: string): Line => ({
      text,
      ...(text.startsWith('|') ? { table: true } : {}),
      ...(text === '| 별지 제2호 서식 |' ? { begins: true } : {}),
    });
    const cut = segmentFile({
      format: 'hwp',
      warnings: [],
      lines: [
        '별빛도서관 운영규정',
        '제1조(목적) 이 규정은 도서관의 운영에 필요한 사항을 정함을 목적으로 한다.',
        '제2조(대출) 한 사람이 다섯 권까지 두 주 동안 빌릴 수 있다.',
        '제3조(서식) 대출에 쓰는 서식은 별지와 같다.',
        '부 칙',
        '이 규정은 발령한 날부터 시행한다.',
        '별지 목차',
        '1 회원가입신청서 제3조 4',
        '2 답변서 제3조 5',
        '■ 별빛도서관 운영규정 [별지 제1호서식]',
        '회 원 가 입 신 청 서',
        '| 성명 |  | 생년월일 |  |',
        '| 별지 제2호 서식 |',
        '| 접수번호 |  |',
        '붙임 신청 자료 1부. 끝.',
        '위와 같이 답변합니다.',
      ].map(line),
    } as unknown as ParsedFile).segments;
    const named = Object.fromEntries(cut.map((s) => [s.key, s.label]));
    expect(named).toMatchObject({
      '별지 목차': '별지 목차',
      '별지 1': '[별지 제1호서식] 회원가입신청서',
      '별지 2': '별지 제2호 서식 답변서',
    });
    expect(cut.find((s) => s.key === '별지 2')?.text).toContain('붙임 신청 자료 1부. 끝.');
    expect(cut.find((s) => s.key.startsWith('부칙'))?.text).not.toContain('신청서');
  });
});
