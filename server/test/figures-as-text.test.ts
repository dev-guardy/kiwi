import { describe, expect, it } from 'vitest';
import { wordsOnly } from '../src/ingest/figures.ts';
import type { Figure } from '../src/parse/types.ts';

const figure = (caption?: string, words?: string): Figure => ({
  hash: 'f'.repeat(64),
  mime: 'image/png',
  width: 1000,
  height: 160,
  ...(caption ? { caption } : {}),
  ...(words ? { words } : {}),
});
const read = (kind: string, text: string) => ({ kind, description: '', text }) as Parameters<typeof wordsOnly>[1];

describe('a picture of words the file gives as text', () => {
  it('is those words: a banner drawn around its own title', () => {
    const banner = figure('Field Offices of the Survey [ show · hide ]');
    expect(wordsOnly(banner, read('document', 'Field Offices\nof the Survey\n\n[show · hide]'))).toBe(true);
    // Read as a table of the same words, or in another order, it is still nothing but them.
    expect(wordsOnly(banner, read('document', '|  | Field Offices of the Survey |\n[ show · hide ]'))).toBe(true);
    // Spacing is the typesetter's, not the words'.
    expect(wordsOnly(figure('교통 정책 연구 보고서'), read('document', '교통정책\n연구보고서'))).toBe(true);
  });

  it('is those words where the file sets some of them beside it: two banners cut as one picture', () => {
    // The upper banner's title is a row of a table the page draws over the picture; the lower one's words are inside.
    const two = figure('[ show · hide ] Field Offices of the Survey [ show · hide ]');
    const reading = read(
      'document',
      'Coastal Fleet Commanders\n[ show · hide ]\nField Offices of the Survey\n[ show · hide ]',
    );
    expect(wordsOnly(two, reading)).toBe(false);
    expect(wordsOnly(two, reading, '| | Coastal Fleet Commanders |')).toBe(true);
    // A picture with no words of its own whose every letter the text beside it gives.
    expect(wordsOnly(figure(), read('document', 'Coastal Fleet Commanders'), 'Coastal Fleet Commanders')).toBe(true);
  });

  it('is a picture where it says more than the file does, or is not a page of words', () => {
    expect(
      wordsOnly(
        figure('Letter'),
        read('document', 'Dear Sir, the depot will close on 3 May and the stock moves to the north yard.'),
      ),
    ).toBe(false);
    expect(wordsOnly(figure('Supply chain'), read('diagram', 'Supply chain'))).toBe(false);
    expect(wordsOnly(figure('Annual leave request'), read('form', 'Annual leave request'))).toBe(false);
    // Nothing read, nothing the file gives, or too little to tell.
    expect(wordsOnly(figure('Field Commands'), read('document', ''))).toBe(false);
    expect(wordsOnly(figure(), read('document', 'Field Commands'))).toBe(false);
    expect(wordsOnly(figure('AB'), read('document', 'AB'))).toBe(false);
  });

  it('is a figure the file means to show when a caption of its own names it', () => {
    const named = figure('Figure 3. The request form', 'Annual leave request Name Days');
    expect(wordsOnly(named, read('document', 'Annual leave request\nName\nDays'))).toBe(false);
  });
});
