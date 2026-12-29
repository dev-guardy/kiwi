import { describe, expect, it } from 'vitest';
import { missingFigures } from '../src/compile/numbers.ts';
import { figureCheck } from '../src/compile/stated.ts';
import { linesCarried } from '../src/compile/write/carried.ts';
import { valuesIn } from '../src/search/values.ts';
import { wholeTables } from '../src/tables/whole.ts';
import { decimalComma, inPageNotation, withPoints } from '../src/util/notation.ts';
import { notOurs, otherTongue, tonguesOf } from '../src/util/tongue.ts';

const GERMAN = 'Der Umsatz stieg um 3,5 Prozent auf 1.234,5 Millionen Euro.';
const missing = (line: string, source: string) => missingFigures(line, [{ id: 's', document_id: 'd', text: source }]);

describe('numbers as other countries write them', () => {
  it('puts them into the notation of a page', () => {
    expect(withPoints(GERMAN)).toBe('Der Umsatz stieg um 3.5 Prozent auf 1,234.5 Millionen Euro.');
    expect(withPoints('Die Miete beträgt 1.250 Euro im Monat.')).toBe('Die Miete beträgt 1,250 Euro im Monat.');
    expect(withPoints('Le budget est de 3 005,5 millions pour les écoles.')).toContain('3,005.5 millions');
    expect(withPoints('Население составляет 146 447 424 человека, рост 0,5 %.')).toContain(
      '146,447,424 человека, рост 0.5',
    );
    expect(withPoints('CHF 1’234.50')).toBe('CHF 1,234.50');
    expect(withPoints('عدد السكان ١٢٬٣٤٥٫٥')).toContain('12,345.5');
    expect(withPoints('१२३४ रुपये')).toContain('1234');
  });

  it('leaves a text that writes them so already, a list of notes and a telephone number', () => {
    for (const t of [
      'The ratio is 3.5 and there are 1,250 of them [1,2].',
      '제3조에 따라 1,250명, 3.5%를 지급한다.',
      '해당 항: 1,2 및 3,4',
      'El plazo es de 1,500 días y el costo de $1,250.50 por unidad.',
      'Call 02 123 4567.',
      'In 2020 500 people came.',
      'Version 1.250 of the program is out.',
    ])
      expect(withPoints(t)).toBe(t);
  });

  it('asks what a short text is a part of', () => {
    expect(decimalComma('| Alba | 12.345 |')).toBe(false);
    expect(decimalComma('| Alba | 12.345 |', 'Die Zahl der Einwohner ist um 3,5 % gestiegen.')).toBe(true);
    expect(decimalComma('| Alba | 1,234.5 |', 'Die Zahl der Einwohner ist um 3,5 % gestiegen.')).toBe(false);
    // Three figures after the comma are as good as a thousand, unless something beside them says otherwise.
    expect(decimalComma('| Alba | 65,986 km |')).toBe(false);
    expect(decimalComma('| Alba | 65,986 km |\n| Brea | 6,6 km |\n| Cala | 5,885 km |')).toBe(true);
    expect(decimalComma('| Alba | 65,986 km |', 'La red mide 6,6 km y tiene seis estaciones.')).toBe(true);
    const table = { id: 's', document_id: 'd', text: '| TOTAL | 65,986 km | 62 |' };
    expect(missingFigures('The network is 65.986 km long.', [table])).toEqual(['65.986']);
    expect(missingFigures('The network is 65.986 km long.', [{ ...table, comma: true }])).toEqual([]);
  });

  it('finds the figures of a line in a source of another notation', () => {
    expect(missing('Revenue rose by 3.5 percent to 1,234.5 million euros.', GERMAN)).toEqual([]);
    expect(missing('매출은 3.5% 늘어 12억 3,450만 유로가 되었다.', GERMAN)).toEqual([]);
    expect(missing('매출은 12억 유로로 늘었다.', 'Der Umsatz stieg auf 1,2 Milliarden Euro.')).toEqual([]);
    expect(missing('The population is 12,345,678.', 'La population compte 12 345 678 habitants.')).toEqual([]);
    expect(missing('The rent is 1,350 euros.', 'Die Miete beträgt 1.250,00 Euro im Monat.')).toEqual(['1350']);
    expect(missing('The ratio is 3.5.', 'There are 3,500 of them and the ratio is 1.2.')).toEqual(['3.5']);
  });

  it('checks an answer written in that notation', () => {
    const check = figureCheck(['The rent is 1,250.50 euros and rose by 3.5%.']);
    expect(check('Die Miete beträgt 1.250,50 Euro und stieg um 3,5 Prozent.')).toEqual([]);
    expect(check('Die Miete beträgt 1.350,50 Euro und stieg um 3,5 Prozent.')).toEqual(['1350.50']);
  });

  it('writes what a page copied from such a source in the notation of the page', () => {
    const lease = 'Die Miete beträgt 1.250 Euro im Monat und steigt um 3,5 Prozent; die Kaution ist 12 500 Euro.';
    expect(
      inPageNotation('The rent of 1.250 euros rises by 3,5 percent, the deposit is 12 500 euros.', [{ text: lease }]),
    ).toBe('The rent of 1,250 euros rises by 3.5 percent, the deposit is 12,500 euros.');
    // Its own numbers, and words it quotes, stay.
    expect(inPageNotation('The rent is 1,250 euros (“1.250 Euro”).', [{ text: lease }])).toBe(
      'The rent is 1,250 euros (“1.250 Euro”).',
    );
    expect(inPageNotation('Version 1.250 is out.', [{ text: 'Version 1.250 of the program is out for all.' }])).toBe(
      'Version 1.250 is out.',
    );
  });

  it('adds up a table of them', () => {
    const [t] = wholeTables([
      {
        segment_id: 's',
        label: 'Kosten',
        page: null,
        text: '| Kostenstelle | Betrag | Anteil |\n| Personal | 1.234.567,89 € | 45,5 % |\n| Miete | 12.500,00 € | 3,2 % |\n| Reise | 980,50 € | 0,4 % |',
      },
    ]);
    expect(t!.rows).toEqual([
      ['Personal', 1234567.89, 45.5],
      ['Miete', 12500, 3.2],
      ['Reise', 980.5, 0.4],
    ]);
    expect(t!.columns[1]).toMatchObject({ type: 'number', unit: '€' });
    expect(t!.written(0, 1)).toBe('1.234.567,89 €');
  });

  it('takes a list of items in a Korean table for no decimals', () => {
    const [t] = wholeTables([
      {
        segment_id: 's',
        label: 'x',
        page: null,
        text: '| 품목 | 해당 항 | 금액 |\n| 연필 | 1,2 | 1,200 |\n| 지우개 | 3,4 | 2,500 |\n| 공책 | 2,5 | 3,100 |',
      },
    ]);
    expect(t!.rows[0]).toEqual(['연필', '1,2', 1200]);
  });

  it('finds a day, a sum and a date with its month in words', () => {
    expect(valuesIn('Frist ist der 15.03.2025, 1.250 € im Monat')).toEqual(
      expect.arrayContaining(['2025-03-15', 'n:1250']),
    );
    for (const t of ['le 15 mars 2025', '15 de marzo de 2025', '15 марта 2025 года', '15. März 2025'])
      expect(valuesIn(t)).toContain('2025-03-15');
    expect(valuesIn('3,5 millions d’euros pour les écoles')).toContain('n:3500000');
  });
});

describe('the language of a text in Latin letters', () => {
  it('is told by its small words', () => {
    expect(tonguesOf(GERMAN)).toEqual(['de']);
    expect(tonguesOf('The rent is due on the first of the month.')).toEqual(['en']);
    expect(tonguesOf('Kwota jest większa niż w ubiegłym roku i nie zmieni się do końca roku.')).toEqual(['pl']);
    expect(tonguesOf('Alba 12')).toEqual([]);
    expect(otherTongue(GERMAN, 'The rent is due on the first of the month.')).toBe(true);
    expect(otherTongue(GERMAN, 'Alba 12')).toBe(false);
  });

  it('is told from the language of the wiki, which a planner is reminded of beside the passages', () => {
    const english = 'The rent is due on the first of the month and is paid to the owner.';
    const french = 'Le loyer est dû le premier du mois et il est versé au bailleur.';
    expect(
      [english, french, 'Башня открыта для посетителей', '東京の駅です', 'Alba 12', ''].map((t) => notOurs(t, 'en')),
    ).toEqual([false, true, true, true, false, false]);
    // A Korean text has foreign names in it; one in English does not become Korean by a name.
    expect(notOurs('가람시 교량의 PSC box girder 공법과 FCM(free cantilever method) 비교', 'ko')).toBe(false);
    expect(notOurs(`${english} (가람)`, 'ko')).toBe(true);
    // Half in one, half in the other: ours as well.
    expect(notOurs(`${english} ${french}`, 'en')).toBe(false);
  });

  it('keeps a page from counting every line of a source in another language as left out', () => {
    const source = `${GERMAN}\nDie Zahl der Beschäftigten ist auf 12.400 gesunken.\nDer Vorstand dankt allen für die gute Arbeit im Jahr.`;
    const page =
      '- Revenue rose by 3.5 percent to 1,234.5 million euros. [@s1]\n- The number of staff fell to 12,400 in the year. [@s1]';
    const c = linesCarried(source, page);
    expect([c.lines, c.carried, c.missing]).toEqual([2, 2, []]);
    expect(linesCarried(source, page.split('\n')[0]!).missing).toEqual([
      'Die Zahl der Beschäftigten ist auf 12.400 gesunken.',
    ]);
  });
});
