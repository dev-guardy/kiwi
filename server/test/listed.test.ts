import { describe, expect, it } from 'vitest';
import { listItems } from '../src/segment/listed.ts';
import { segmentFile } from '../src/segment/segmenter.ts';

const listed = (...text: string[]) => [...listItems(text.map((t) => ({ text: t })))].map((p) => p.text);

describe('items of a list in a text whose sections are numbered with decimals (segment/listed.ts)', () => {
  it('are no headings: they follow one another', () => {
    expect(
      listed(
        '2.3 등대를 켜는 때',
        '등대는 다음 각 때에 켠다.',
        '1. 해가 진 뒤 30분',
        '2. 안개가 낀 날',
        '3. 배가 부르는 때',
        '2.4 등대를 끄는 때',
      ),
    ).toEqual(['1. 해가 진 뒤 30분', '2. 안개가 낀 날', '3. 배가 부르는 때']);
    // The end of a list whose first items were told another way.
    expect(listed('2.3 등대를 켜는 때', '등대지기는 살핀다.', '9. 기름이 떨어졌는지', '2.4 등대를 끄는 때')).toEqual([
      '9. 기름이 떨어졌는지',
    ]);
  });

  it('are none where a sentence announces them, with what is listed inside', () => {
    expect(
      listed(
        '제4조 등대는 다음 각 호의 어느 하나에 해당하는 때에 켠다.',
        '1. 해가 진 때',
        '가. 여름에는 여덟 시',
        '2. 안개가 낀 날',
        '등대지기는 장부를 쓴다.',
      ),
    ).toEqual(['1. 해가 진 때', '2. 안개가 낀 날']);
    // Three in a row are a list, whether or not anything says so.
    expect(listed('등대 점검', '1. 일시', '2. 장소', '3. 준비물', '등대지기는 걸레를 가져온다.')).toHaveLength(3);
  });

  it('parts of a section with text under each are its headings', () => {
    expect(
      listed(
        '1.3 배를 대는 법',
        '1. 부두에 대기',
        '부두에는 뱃머리부터 댄다.',
        '2. 모래톱에 대기',
        '모래톱에는 물이 빠질 때 댄다.',
        '3. 배끼리 대기',
        '큰 배에 작은 배를 댄다.',
      ),
    ).toEqual([]);
  });

  it('a sentence that goes on in the next line is no heading', () => {
    expect(listed('2.3 Lamps', '1. On quays used, or meant to be used, by', 'ships of more than ten tons.')).toEqual([
      '1. On quays used, or meant to be used, by',
    ]);
  });

  it('the next chapter is one, and so is the first of the next part of a book', () => {
    expect(listed('1. 머리말', '1.1 까닭', '까닭을 적는다.', '2. 맺음말', '맺는다.')).toEqual([]);
    expect(
      listed('3.4 닻', '닻은 무겁다.', '1. 별 보는 법', '1.1 북극성', '북극성은 북쪽에 있다.', '1. 겨울', '2. 여름'),
    ).toEqual(['1. 겨울', '2. 여름']);
  });

  it('knows a list by its lines standing in a row, whatever numbers the sections have', () => {
    expect(listed('1. 일시', '2. 장소', '3. 준비물')).toEqual(['1. 일시', '2. 장소', '3. 준비물']);
    expect(listed('1. 목적', '등대를 밝힌다.', '2. 방침', '날마다 닦는다.', '3. 계획')).toEqual([]);
  });

  it('leaves the passages after a list under the section they are in', () => {
    const long = '등대지기는 날마다 등대를 닦고 기름을 채우며 바다를 살핀다. '.repeat(30);
    const lines = [
      '2.3 등대를 켜는 때',
      '등대는 다음 각 때에 켜고 등대지기가 곁에서 지킨다.',
      '1. 해가 진 뒤 30분',
      '2. 안개가 낀 날',
      long,
      long,
      '2.3.1 켜는 차례',
      long,
    ].map((text) => ({ text }));
    const { segments } = segmentFile({ format: 'docx', lines, warnings: [] });
    expect(new Set(segments.map((s) => s.label))).toEqual(new Set(['2.3 등대를 켜는 때', '2.3.1 켜는 차례']));
    expect(segments.at(-1)!.path).toEqual(['2.3 등대를 켜는 때']);
  });
});

describe('a heading numbered with decimals', () => {
  const text = '등대지기는 날마다 등대를 닦고 기름을 채우며 바다를 살핀다.';
  const headed = (...heads: string[]) => {
    const lines = heads.flatMap((head) => [{ text: head }, { text }, { text }]);
    return segmentFile({ format: 'docx', lines, warnings: [] }).segments.map((s) => [...s.path, s.label].join(' > '));
  };

  it('lies under the chapter it is numbered in', () => {
    expect(headed('3. 닻', '3.1 닻의 무게', '3.2 닻줄')).toEqual([
      '3. 닻',
      '3. 닻 > 3.1 닻의 무게',
      '3. 닻 > 3.2 닻줄',
    ]);
  });

  it('is no part of another chapter, whose own heading was read as none', () => {
    expect(headed('12. 등대에 이름 붙이기', '15.1 등대를 고치는 때', '15.2 고치는 차례')).toEqual([
      '12. 등대에 이름 붙이기',
      '15.1 등대를 고치는 때',
      '15.2 고치는 차례',
    ]);
    expect(headed('2. 등대', '2.4 등대의 빛', '3.2.1 닻의 무게').at(-1)).toBe('3.2.1 닻의 무게');
  });

  it('goes by its name, without the mark it is set off by', () => {
    const lines = [
      { text: '□ 등대를 켜는 때', heading: 1 },
      { text },
      { text: '■ 등대를 끄는 때', heading: 1 },
      { text },
    ];
    expect(segmentFile({ format: 'docx', lines, warnings: [] }).segments.map((s) => s.label)).toEqual([
      '등대를 켜는 때',
      '등대를 끄는 때',
    ]);
  });

  it('is no title of the file, though it is the largest thing printed', () => {
    const lines = [
      { text: 'Ⅰ 추진 근거', printed: 1, scale: 1.8 },
      { text: '등대 점검 계획', scale: 1.8 },
      { text },
      { text },
    ];
    expect(segmentFile({ format: 'hwp', lines, warnings: [] }).header.title).toBe('등대 점검 계획');
  });
});
