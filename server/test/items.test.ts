/** What the items of a numbered text stand under (util/items.ts), and where it goes with them. */
import { describe, expect, it } from 'vitest';
import { itemAsked } from '../src/search/asked-item.ts';
import { bestLines, unitsOf } from '../src/search/lines.ts';
import { partsOf, twoParts } from '../src/search/parts.ts';
import { segmentFile } from '../src/segment/segmenter.ts';
import { joinedPieces, overLine, saidAgain, saidBefore } from '../src/util/items.ts';

const over = (lines: string[], line: string) => overLine(lines, lines.indexOf(line)).map((k) => lines[k]);

const DUTIES = [
  '제4조(업무분장)',
  '① 등대과의 업무는 다음 각 호와 같다.',
  '1. 등대지기의 교육 계획 확인',
  '2. 순찰 결과 확인',
  '② 항만본부의 업무는 다음 각 호와 같다.',
  '1. 순찰대 운영 총괄',
  '2. 순찰 임무 수행',
  '가. 새벽 순찰',
  '나. 저녁 순찰',
  '3. 순찰 결과의 종합과 보고',
];

describe('the lines an item stands under', () => {
  it('are the paragraph its list hangs from, and the item over a list within it', () => {
    expect(over(DUTIES, '3. 순찰 결과의 종합과 보고')).toEqual(['② 항만본부의 업무는 다음 각 호와 같다.']);
    expect(over(DUTIES, '나. 저녁 순찰')).toEqual(['② 항만본부의 업무는 다음 각 호와 같다.', '2. 순찰 임무 수행']);
    // The title alone is given with every passage of the article.
    expect(over(DUTIES, '② 항만본부의 업무는 다음 각 호와 같다.')).toEqual([]);
  });

  it('are the line that announces the list, where that is no item', () => {
    const lines = ['등대에 두는 것은 다음과 같다.', '1. 등', '2. 기름', '등대는 밤에 켠다.', '3. 심지'];
    expect(over(lines, '2. 기름')).toEqual(['등대에 두는 것은 다음과 같다.']);
    expect(over(lines, '3. 심지')).toEqual(['등대에 두는 것은 다음과 같다.']);
    // A sentence that has ended says something of its own.
    expect(over(['등대는 밤에 켠다.', '1. 등', '2. 기름'], '2. 기름')).toEqual([]);
    const english = ['A keeper shall:', '(a) light the lamp;', '(b) keep a log of', '(i) ships;', '(ii) weather.'];
    expect(over(english, '(ii) weather.')).toEqual(['A keeper shall:', '(b) keep a log of']);
  });

  it('are no bullets that a number follows, nor a note', () => {
    expect(over(['- 등대', '- 부두', '1. 등', '2. 기름'], '2. 기름')).toEqual([]);
    const noted = ['1. 등', '※ 예비 등을 하나 더 둔다', '가. 큰 등', '2. 기름'];
    expect(over(noted, '가. 큰 등')).toEqual(['1. 등']);
    expect(over(noted, '2. 기름')).toEqual([]);
  });

  it('are no paragraph before it, though the first stands on the line of the title', () => {
    const lines = [
      '제49조(특례) ① 다음 각 호와 같이 적용한다.',
      '1. 큰 배',
      '2. 작은 배',
      '② 항만본부는 달리 정할 수 있다.',
      '1. 안개가 낀 날',
    ];
    expect(over(lines, '2. 작은 배')).toEqual(['제49조(특례) ① 다음 각 호와 같이 적용한다.']);
    expect(over(lines, '② 항만본부는 달리 정할 수 있다.')).toEqual([]);
    expect(over(lines, '1. 안개가 낀 날')).toEqual(['② 항만본부는 달리 정할 수 있다.']);
    expect(over(['1. 큰 배', '2. 작은 배', '④ 그 밖의 일은 따로 정한다.'], '④ 그 밖의 일은 따로 정한다.')).toEqual([]);
  });

  it('a long one is said again by how it opens and how it ends', () => {
    const long = `② 항만본부는 ${'바람과 물때와 안개를 살펴 '.repeat(20)}다음 각 호의 조치를 한다.`;
    expect(saidAgain(long).length).toBeLessThan(260);
    expect(saidAgain(long)).toMatch(/^② 항만본부는 .* … .*다음 각 호의 조치를 한다\.$/);
  });
});

describe('a text cut inside a list', () => {
  const items = Array.from({ length: 40 }, (_, i) => `${i + 1}. ${i + 1}번 부두의 등을 닦고 기름을 채우며 심지를 간다`);
  const fine = '④ 다음 각 호의 어느 하나에 해당하는 자에게는 1천만원 이하의 과태료를 부과한다.';
  const text = ['제75조(과태료)', '③ 배를 대지 않은 자는 벌하지 않는다.', fine, ...items].join('\n');

  it('opens each part with the line its items stand under', () => {
    const parts = partsOf(text, 600);
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts.slice(1)) expect(p.text.split('\n')[0]).toBe(fine);
    // Two that follow one another are read as one text, which says it once.
    const both = twoParts(parts[1]!, parts[2]!, parts.length).text;
    expect(both.split(fine)).toHaveLength(2);
  });

  it('is stored so as well, and joined again without what was said twice', () => {
    const rule = [
      '제74조(벌금) 등을 끈 자는 벌금에 처한다.',
      text,
      '제76조(시행) 이 규정은 물때에 맞춰 시행한다.',
    ].join('\n');
    const lines = rule.split('\n').map((t) => ({ text: t }));
    const { segments } = segmentFile({ format: 'docx', lines, warnings: [] }, { maxTokens: 400 });
    const pieces = segments.filter((s) => s.label.startsWith('제75조'));
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces[1]!.text.split('\n').slice(0, 2)).toEqual(['제75조(과태료) (계속)', fine]);
    expect(pieces.map((p) => p.text).reduce(joinedPieces)).toBe(text);
  });

  it('takes nothing off a piece that begins with words of its own', () => {
    expect(saidBefore(['5. 등', '6. 기름'], ['4. 심지'])).toBe(0);
    expect(joinedPieces('① 등대', '② 부두')).toBe('① 등대\n② 부두');
  });

  it('gives the lines of a passage that answer with whose they are', () => {
    const units = unitsOf([...DUTIES, ...items].join('\n'));
    const at = units.indexOf('3. 순찰 결과의 종합과 보고');
    const given = bestLines(
      units,
      units.map((_, i) => (i === at ? 1 : 0)),
      40,
    );
    expect(given).toContain('② 항만본부의 업무는 다음 각 호와 같다.\n…\n');
  });
});

describe('the item of a list a question describes (search/asked-item.ts)', () => {
  const rule = [
    '제71조(근무 의무의 면제)',
    '① 등대지기의 근무 의무는 36세부터 면제된다. 다만, 다음 각 호의 어느 하나에 해당하는 사람은 38세부터 면제된다. <개정 2026. 3. 1.>',
    '1. 정당한 까닭 없이 등대를 비운 사실이 있는 사람',
    '2. 제65조제2항에 따라 보조 등대지기로 옮겨지거나 파견이 해제된 사람',
    '② 항만본부는 다음 각 호의 서류를 받는다.',
    '1. 신청서',
  ].join('\n');

  it('is told with the sentence it stands under, not with the rule that sentence is the exception to', () => {
    expect(itemAsked(rule, '보조 등대지기로 옮겨지거나 파견이 해제된 사람은 몇 세부터 근무가 면제되나?')).toEqual({
      item: '2. 제65조제2항에 따라 보조 등대지기로 옮겨지거나 파견이 해제된 사람',
      under: '다만, 다음 각 호의 어느 하나에 해당하는 사람은 38세부터 면제된다.',
    });
  });

  it('is none where the question describes none, or the text has one list and says nothing else', () => {
    expect(itemAsked(rule, '등대지기의 근무는 몇 세부터 면제되나?')).toBeUndefined();
    const one = ['다음 각 호의 사람은 배를 탈 수 없다.', '1. 뱃멀미가 심하여 치료를 받고 있는 사람'].join('\n');
    expect(itemAsked(one, '뱃멀미가 심하여 치료를 받고 있는 사람은 배를 탈 수 있나?')).toBeUndefined();
  });
});
