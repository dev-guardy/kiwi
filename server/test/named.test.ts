/** The pages a page names without linking to them (compile/named.ts). */
import { describe, expect, it } from 'vitest';
import { namesIn, tellableName, withNames } from '../src/compile/named.ts';

const pages = (names: Record<string, string>) =>
  new Map(
    Object.entries(names).map(([name, id]) => [
      name
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]/gu, ''),
      { name, id },
    ]),
  );

describe('a name in running text', () => {
  it('is told from the words around it by its length and its letters', () => {
    expect(
      ['GRX', 'GRX4E', '항만본부', '처리과', '별빛도서관 이용 규정', 'harbour master', 'Helios'].filter(tellableName),
    ).toHaveLength(7);
    expect(['등대', '요양', '000660', 'AI', 'Fog'].filter(tellableName)).toEqual([]);
  });

  it('may run on into a particle, not into another word', () => {
    expect(namesIn('항만본부는 등대를 살핀다.', ['항만본부'])).toEqual(new Set(['항만본부']));
    expect(namesIn('항만본부장이 등대를 살핀다. 옛항만본부 자리이다.', ['항만본부'])).toEqual(new Set());
    expect(namesIn('GRX5를 낸다. GRX-LT도 낸다.', ['GRX'])).toEqual(new Set());
    expect(namesIn('올해 GRX시장은 커진다.', ['GRX'])).toEqual(new Set(['grx']));
  });

  it('is the longest that stands there', () => {
    expect(namesIn('GRX4E는 내년에 나온다.', ['GRX', 'GRX4', 'GRX4E'])).toEqual(new Set(['grx4e']));
  });

  it('is a whole title where titles have their brackets, and not the rule a decree carries out', () => {
    expect(namesIn('「도서관 이용 규정」에 따른다.', ['도서관 이용 규정'])).toHaveProperty('size', 1);
    expect(namesIn('「도서관 이용 규정 해설」을 본다.', ['도서관 이용 규정'])).toHaveProperty('size', 0);
    expect(namesIn('도서관법 시행령에 따른다.', ['도서관법'])).toHaveProperty('size', 0);
  });

  it('is a capitalised word within a sentence, not the one it opens with, nor the noun', () => {
    expect(namesIn('Harbours are lit. We use Harbours for it.', ['Harbours'])).toHaveProperty('size', 1);
    expect(namesIn('Harbours are lit. The harbours are old.', ['Harbours'])).toHaveProperty('size', 0);
  });
});

describe('a text with the pages it names linked', () => {
  const known = pages({ GRX: 'a', 항만본부: 'b', '항만 본부 운영과': 'c', 지알엑스: 'a' });

  it('links the first mention of each page, by whichever of its names comes first, and nothing twice', () => {
    expect(withNames('지알엑스(GRX)는 항만본부가 만든다.[@seg_1]\n항만본부는 GRX를 판다.', known, new Set())).toBe(
      '[[지알엑스]](GRX)는 [[항만본부]]가 만든다.[@seg_1]\n항만본부는 GRX를 판다.',
    );
  });

  it('leaves headings, links, citations and passages shown whole as they are, and pages linked already', () => {
    const body = '## 항만본부\n자세히: [[등대/항만본부 소개|항만본부 소개]]\n{{원문:seg_1}}\nGRX를 산다.';
    expect(withNames(body, known, new Set(['a']))).toBe(body);
    expect(withNames(body, known, new Set())).toBe(body.replace('\nGRX', '\n[[GRX]]'));
  });

  it('links a name in a cell of a table', () => {
    expect(withNames('| 부서 | 일 |\n| --- | --- |\n| 항만본부 | 등대 |', known, new Set())).toContain(
      '| [[항만본부]] | 등대 |',
    );
  });
});
