import { describe, expect, it } from 'vitest';
import { numberByDocument, numberedText } from '../src/api/agent.ts';
import { sourcesLine } from '../src/eval/rag/arms.ts';

describe('a section of a page as an assistant is given it', () => {
  const marked =
    'Wang said he was hired from Jane Street.[@seg_fortune01] He could not run both firms as they grew.[@seg_techcr01][@seg_verge0001]';
  const documentOf = (id: string) =>
    ({
      seg_fortune01: 'doc_fortune',
      seg_fortune02: 'doc_fortune',
      seg_techcr01: 'doc_techcrunch',
      seg_verge0001: 'doc_verge',
    })[id]!;

  it('numbers the documents cited, in the order they are first cited, passages of one document under one number', () => {
    expect([
      ...numberByDocument(['seg_fortune01', 'seg_techcr01', 'seg_fortune02', 'seg_verge0001'], documentOf),
    ]).toEqual([
      ['seg_fortune01', 1],
      ['seg_techcr01', 2],
      ['seg_fortune02', 1],
      ['seg_verge0001', 3],
    ]);
    expect(numberByDocument([], documentOf).size).toBe(0);
  });

  it('says, line by line, which source each statement rests on', () => {
    const numbers = numberByDocument(['seg_fortune01', 'seg_techcr01', 'seg_verge0001'], documentOf);
    expect(numberedText(marked, numbers)).toBe(
      'Wang said he was hired from Jane Street.[1] He could not run both firms as they grew.[2][3]',
    );
  });

  it('says a source once where marks of its passages stand together', () => {
    const numbers = numberByDocument(['seg_fortune01', 'seg_fortune02', 'seg_techcr01'], documentOf);
    expect(
      numberedText(
        'Hired in 2017.[@seg_fortune01][@seg_fortune02] Left in 2022. [@seg_fortune02] [@seg_techcr01] [@seg_fortune01]',
        numbers,
      ),
    ).toBe('Hired in 2017.[1] Left in 2022. [1][2]');
  });

  it('leaves out, mark and all, a citation that is not numbered: one the reader may not open, or past the most listed', () => {
    expect(numberedText(marked, numberByDocument(['seg_fortune01', 'seg_verge0001'], documentOf))).toBe(
      'Wang said he was hired from Jane Street.[1] He could not run both firms as they grew.[2]',
    );
    expect(numberedText(marked, new Map())).toBe(
      'Wang said he was hired from Jane Street. He could not run both firms as they grew.',
    );
    expect(numberedText('One line [@seg_unknown1]\nAnother.', new Map())).toBe('One line\nAnother.');
  });

  it('lists each source its numbers stand for once, with whose it is and of when, where that is known', () => {
    expect(
      sourcesLine([
        { n: 1, source: 'Fortune, 2023-10-04', document_title: 'Lawyers swap opening statements' },
        { n: 2, document_title: 'An undated memo' },
        { n: 1, source: 'Fortune, 2023-10-04', document_title: 'Lawyers swap opening statements' },
      ]),
    ).toBe('Sources: [1] Fortune, 2023-10-04 — Lawyers swap opening statements; [2] An undated memo');
    expect(sourcesLine([])).toBe('');
  });

  it('says the one source of a section once, without a number, its text having none', () => {
    expect(
      sourcesLine([
        { n: 1, source: 'Fortune, 2023-10-04', document_title: 'Lawyers swap opening statements' },
        { n: 1, source: 'Fortune, 2023-10-04', document_title: 'Lawyers swap opening statements' },
      ]),
    ).toBe('Source: Fortune, 2023-10-04 — Lawyers swap opening statements');
  });
});
