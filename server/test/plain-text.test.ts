/** A text without marks of its own (parse/text.ts): its lines, headings and tables by how it is laid out. */
import { describe, expect, it } from 'vitest';
import { letterLines, parsePlain, plainLines } from '../src/parse/text.ts';
import { segmentFile } from '../src/segment/segmenter.ts';

const parse = (text: string) => parsePlain(new TextEncoder().encode(text));
const PARAGRAPHS = [
  'The lamp on the pier is lit an hour before the sun goes down and is put out when the keeper can read the name of a boat at the far end of the harbour wall.',
  'The keeper writes down the hour in the log, with the wind, the height of the sea and the name of every boat that came in while the lamp was lit that night.',
  'Oil is carried up on the first day of the month, and the glass is wiped with a dry cloth before the lamp is lit and again when it has cooled in the morning.',
  'A keeper who sees fog come in sounds the horn every two minutes until the far wall can be seen again, and then writes in the log how long the fog had lasted.',
];
/** Words broken at a measure, as a mail program or a typist does. */
function broken(text: string, at: number): string {
  const rows = [''];
  for (const w of text.split(' ')) {
    if (`${rows.at(-1)} ${w}`.trim().length > at) rows.push(w);
    else rows[rows.length - 1] = `${rows.at(-1)} ${w}`.trim();
  }
  return rows.join('\n');
}

describe('a text broken at a measure', () => {
  it('has a line to a paragraph, and headings where a line stands apart', () => {
    const [a, b, c, d] = PARAGRAPHS.map((p) => broken(p, 66)) as [string, string, string, string];
    const parsed = parse(
      `LIGHTING THE LAMP\n=================\n\n${a}\n\n${b}\n\nOIL AND GLASS\n=============\n\n${c}\n\n${d}\n`,
    );
    expect(parsed.lines.filter((l) => l.heading).map((l) => l.text)).toEqual(['LIGHTING THE LAMP', 'OIL AND GLASS']);
    const { segments } = segmentFile(parsed);
    expect(segments.map((s) => s.label)).toEqual(['LIGHTING THE LAMP', 'OIL AND GLASS']);
    expect(segments.flatMap((s) => s.text.split('\n').slice(1))).toEqual(PARAGRAPHS);
  });

  it('is left as it is where each line is a paragraph, or an item, or a verse', () => {
    const list = ['- light the lamp', '- wipe the glass', '- carry the oil', '- write the log', '- ring the bell'];
    expect(plainLines(list.join('\n')).map((l) => l.text)).toEqual(list);
    expect(plainLines(PARAGRAPHS.join('\n')).map((l) => l.text)).toEqual(PARAGRAPHS);
  });

  it('is left as it is where its paragraphs, a line each, happen to be about as long as one another', () => {
    // The articles of a short rule: run together, they were one passage under no article's name.
    const rule = [
      '제1조(목적) 이 규칙은 별빛도서관의 정기 장서점검 절차와 점검 담당자의 임무를 정함을 목적으로 한다.',
      '제2조(담당자의 지정) 관장은 매년 1월 15일까지 장서점검 담당자 두 명을 지정하여야 한다.',
      '제3조(점검의 주기) 담당자는 분기마다 한 번 서가를 점검한다. 다만, 관장이 필요하면 수시로 한다.',
      '제4조(결과의 보고) 담당자는 점검이 끝난 날부터 7일 이내에 결과를 관장에게 보고한다.',
      '제5조(기록의 보존) 점검한 결과를 적은 기록은 5년간 보존하고 그 뒤에 폐기할 수 있다.',
    ];
    const parsed = parsePlain(new TextEncoder().encode(['별빛도서관 장서점검 규칙', '', ...rule].join('\n')));
    const { segments } = segmentFile(parsed);
    expect(segments.filter((s) => s.kind === 'article').map((s) => s.text)).toEqual(rule);
    const notes = rule.map((l) => l.replace(/^제\d조\([^)]*\) /, ''));
    expect(plainLines(notes.join('\n')).map((l) => l.text)).toEqual(notes);
  });

  it('keeps the columns of a table drawn with spaces', () => {
    const table = [
      'Lamp          Height   Reach',
      'North pier    12 m     9 miles',
      'South pier    8 m      6 miles',
      'Harbour wall  21 m     15 miles',
      'Old mole      5 m      3 miles',
    ];
    const lines = plainLines(`${broken(PARAGRAPHS[0]!, 66)}\n\n${table.join('\n')}\n\n${broken(PARAGRAPHS[1]!, 66)}`);
    const rows = lines.filter((l) => l.table).flatMap((l) => l.text.split('\n'));
    expect(rows).toContain('| North pier | 12 m | 9 miles |');
    expect(rows).toContain('| Harbour wall | 21 m | 15 miles |');
  });
});

describe('the body of a mail', () => {
  it('goes on over a line that ends in a space, where it says that it flows so', () => {
    const lines = letterLines('The lamp on the pier \nis out tonight. \n\nThe keeper has the oil.', { delsp: false });
    expect(lines.map((l) => l.text)).toEqual(['The lamp on the pier is out tonight.', 'The keeper has the oil.']);
  });
});
