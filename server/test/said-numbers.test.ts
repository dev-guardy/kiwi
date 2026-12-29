/**
 * A figure of a page and the same number as its source says it: in words, by a month's name, in the units of another
 * language, without its last zeros (compile/spelled.ts; stated.ts, writtenOtherwise), or in the passage beside the
 * one cited (numbers.ts, holderOf). A line that states one is right, and is not taken off.
 */
import { describe, expect, it } from 'vitest';
import { gateClaims } from '../src/compile/claims.ts';
import { type CitedPassage, holderOf, missingFigures } from '../src/compile/numbers.ts';
import { spelledNumbers, wordNumbers } from '../src/compile/spelled.ts';

const passage = (text: string, id = 'seg_a', document_id = 'doc_a'): CitedPassage & { label: string } => ({
  id,
  document_id,
  label: '',
  text,
});
const missing = (line: string, source: string) => missingFigures(line, [passage(source)]);

describe('numbers said in words', () => {
  it.each([
    ['Alder wants eighteen thousand four hundred, and Fennmark fifteen thousand nine hundred', [18400, 15900]],
    ['the depot said about eleven hundred', [1100]],
    ['one million, two hundred thousand and six', [1200006]],
    ['the twenty-third of March', [23]],
    ['the year Eight Hundred and Two Thousand Seven Hundred and One', [802701]],
    ['two and a half per cent, or two point five', [2.5, 2.5]],
    ['ten, twenty', [10, 20]],
    ['two dozen', [24]],
    ['published in nineteen eighty-four', [19, 84, 1984]],
    ['December 2019', [12]],
    ['삼십일 이내에 금 일천이백만원정을', [30, 1200, 12000000]],
    ['스물다섯 명', [25]],
    ['第二十三条の三十日以内', [23, 30]],
    ['一千二百万円', [1200, 12000000]],
    ['租金每年上调百分之四，违约金万分之五', [4, 0.05]],
    ['innerhalb von dreiundzwanzig Tagen nach der Zustellung und nicht später', [23]],
    ['achtzehntausendvierhundert Euro für die Regale und das Holz', [18400]],
    ['dans les quatre-vingt-dix jours et le délai', [90]],
    ['dieciocho mil cuatrocientos euros por la obra y las puertas', [18400]],
  ])('%s', (text, numbers) => {
    expect(spelledNumbers(text).sort((a, b) => a - b)).toEqual([...numbers].sort((a, b) => a - b));
  });

  it('are none where nothing is counted', () => {
    expect(spelledNumbers('Hundreds of people may march in the second week.')).toEqual([]);
    expect(wordNumbers('six bays and 네 개')).toEqual(expect.arrayContaining([6, 4]));
  });
});

describe('a figure its source writes another way', () => {
  it.each([
    [
      'The ramp must be 1:12, and the door is closed until 19 March.',
      'one in twelve; from the ninth to the nineteenth',
    ],
    ['The gate is about 2.40 m wide.', 'I think it’s two metres forty but don’t quote me'],
    ['The next meeting is at 9:30 on the 10th.', 'The tenth then, same time, half past nine.'],
    ['Real estate taxes come to $300,000.00.', 'Real estate taxes $300,000'],
    ['첫 시연은 2019년 12월에 있었다.', 'The first demonstration took place in December 2019.'],
    ['1억 680만 달러를 요청했다.', 'The service requested $106.8 million for the project.'],
    ['1억 5,870만 달러(1억 4,360만 달러 감소)', 'provided $158.7 million, a reduction of $143.6 million'],
    ['매출은 389억 원이었다.', 'Revenue reached W38.9bn.'],
    ['출하량은 44만 대이다.', 'Shipments: 440k units'],
    ['회의는 10:00에 시작한다.', 'The meeting starts at 10 a.m.'],
    ['It is a tower of the 19th century.', 'È una torre del XIX secolo.'],
    ['It is a tower of the 19th century.', 'Una torre di tecnica ottocentesca, tipica della zona.'],
    ['Work stood still for 18 months.', 'Es gab einen anderthalbjährigen Baustopp.'],
    ['It took 18 months.', 'It took a year and a half.'],
  ])('%s', (line, source) => {
    expect(missing(line, source)).toEqual([]);
  });

  it('is still missed where the source gives another number', () => {
    expect(missing('Alder asked for £18,400.', 'Alder wants eighteen thousand five hundred.')).toEqual(['18400']);
    expect(missing('1억 680만 달러를 요청했다.', 'It requested $168 million.')).toEqual(['680']);
    expect(missing('첫 시연은 2019년 12월에 있었다.', 'The demonstration took place in October 2019.')).toEqual(['12']);
    // A page rounds nothing without saying so.
    expect(missing('Turnout was 30%.', 'Turnout was 29.7%.')).toEqual(['30']);
    expect(missing('Turnout was about 30%.', 'Turnout was 29.7%.')).toEqual([]);
  });

  it('is a count of the entries of data pasted into a text', () => {
    const data = ['"Harrow": [51.58, -0.33],', '"Leeds": [53.8, -1.55],', '"Ayr": [55.46, -4.63]'];
    const list = Array.from({ length: 4 }, (_, k) => data.map((l) => l.replace('": ', `${k}": `))).flat();
    expect(missing('Mara posted a list of 12 UK towns.', list.join('\n'))).toEqual([]);
    expect(missing('Mara posted a list of 13 UK towns.', list.join('\n'))).toEqual(['13']);
  });
});

describe('a figure of the passage beside the one cited', () => {
  const head = passage('Yearly change | Harbour Fund | Index of the 500 largest | FT 500 with dividends', 'seg_head');
  const rows = passage('1986 14.2 18.6\n1987 4.6 5.1', 'seg_rows');
  const line = '- 1986: Harbour Fund 14.2%, FT 500 18.6%.[@seg_rows]';
  const gate = (body: string, passages: Array<CitedPassage & { label: string }>) =>
    gateClaims({
      body,
      summary: '',
      title: 'Yearly change',
      passages: new Map(passages.map((p) => [p.id, p])),
      attributions: new Map(),
      about: new Map(),
      claimed: new Map(),
      keep: () => false,
    });

  it('brings that passage to the line', () => {
    expect(holderOf(line, ['500'], [head])?.id).toBe('seg_head');
    const g = gate(line, [head, rows]);
    expect(g.body).toBe('- 1986: Harbour Fund 14.2%, FT 500 18.6%.[@seg_rows][@seg_head]');
    expect(g.stats.dropped).toBe(0);
  });

  it('is told by the figures where the passage has them in other words, or in another language', () => {
    const wells = passage(
      'En los 17,5 km de túneles hay 44 pozos y 88 bombas que mueven 3380 l/s. Las aguas son limpias.',
      'seg_wells',
    );
    const page = 'The 17.5 km of tunnels have 44 wells, and the pumps move 3,380 l/s.';
    expect(holderOf(page, ['17.5', '44', '3380'], [head, wells])?.id).toBe('seg_wells');
    expect(holderOf(page, ['44'], [wells])?.id).toBe('seg_wells');
    // One small number says nothing.
    expect(holderOf('The museum has 44 rooms.', ['44'], [wells])).toBeUndefined();
    const years = passage("La torre è illuminata per i 150 anni dell'unità della città e non per altro.", 'seg_years');
    expect(holderOf('It was lit for the 150th anniversary of the union of the towns.', ['150'], [years])?.id).toBe(
      'seg_years',
    );
  });

  it('does not when it is said of something else, or by another source', () => {
    expect(holderOf(line, ['500'], [passage('They sold 500 crates.', 'seg_x')])).toBeUndefined();
    expect(gate(line, [{ ...head, document_id: 'doc_b' }, rows]).stats.dropped).toBe(1);
  });
});
