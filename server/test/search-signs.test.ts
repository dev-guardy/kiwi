/**
 * Signs that stand for letters and figures, read as those by the index and by a question alike (search/schema.ts), and
 * the letters of an equation kept as the plain ones they are (util/text.ts). Pure.
 */
import { describe, expect, it } from 'vitest';
import { holds } from '../src/search/rare.ts';
import { BARE_LETTERS, PLAIN_SIGNS } from '../src/search/schema.ts';
import { syllableKey } from '../src/util/hangul.ts';
import { cleanText, unmarked } from '../src/util/text.ts';

/** The rules as the search engine reads them. */
const rules = new Map(
  [...PLAIN_SIGNS, ...BARE_LETTERS].map((rule) => {
    const [from, to] = rule.split(' => ').map((s) => JSON.parse(`"${s}"`) as string);
    return [from!, to!] as const;
  }),
);
const read = (s: string) => Array.from(s, (ch) => rules.get(ch) ?? ch).join('');

describe('a sign that stands for letters or figures', () => {
  it('is read as what a person types for it', () => {
    expect(read('면적 45㎡, 무게 3㎏, 25℃')).toBe('면적 45m2, 무게 3kg, 25°C');
    expect(read('제Ⅱ장 ㈜가람 ½')).toBe('제II장 (주)가람 1/2');
    expect(read('ＲＦＰ－１２ m²')).toBe('RFP－12 m2');
  });

  it('is left alone where it numbers a clause, and so is every plain letter', () => {
    expect(read('제1항① ㉠ 가. a) 3·1절')).toBe('제1항① ㉠ 가. a) 3·1절');
    for (const [from] of rules) expect(from).not.toMatch(/^[\x20-\x7e가-힣]$/);
  });
});

describe('a letter with a mark', () => {
  it('is read as the bare one, which is what a keyboard without it types', () => {
    const typed = 'Muller Kobenhavn Strasse cafe Da Nang Lodz Istanbul Αθηνα Елка';
    expect(read('Müller København Straße café Đà Nẵng Łódź İstanbul Αθήνα Ёлка')).toBe(typed);
    expect(unmarked('Müller København Straße café Đà Nẵng Łódź İstanbul Αθήνα Ёлка')).toBe(typed);
  });

  it('is so in the names suggested, and where a word is looked for in a passage', () => {
    expect(syllableKey('Zürich Öl')).toBe(syllableKey('zurich ol'));
    expect(holds('Muller', ['Lampen von Müller & Söhne'])).toBe(true);
  });

  it('is left alone in scripts whose marks make another letter', () => {
    for (const s of ['가나다', 'がぎぐ', 'йога', 'हिन्दी', '灯台']) expect([unmarked(s), read(s)]).toEqual([s, s]);
  });
});

describe('the letters of an equation', () => {
  it('are the plain letters, whatever typeface the editor set them in', () => {
    expect(cleanText('\u{1d446}\u{1d461} = \u210e + \u{1d7cf}')).toBe('St = h + 1');
    expect(cleanText('ℝ ① Ⅱ ㎡')).toBe('ℝ ① Ⅱ ㎡');
  });
});
