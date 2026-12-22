/**
 * The marks a stored text holds are syntax, spelled one way in every wiki (segment/segmenter.ts, compile/markup.ts).
 * Whoever reads a wiki written in English meets them in English, or not at all: in the editor, in what an assistant is
 * given, in a result's line, in the index.
 */
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.CONTENT_LANG = 'en';
});

import { fromEditor, toEditor } from '../src/api/edit.ts';
import { withQuotesShown } from '../src/search/indexer.ts';
import { figureForReader, figureSnippet, figureText } from '../src/segment/segmenter.ts';

const HANGUL = /[가-힣]/;
const stored = figureText({
  hash: 'h',
  mime: 'image/png',
  width: 1,
  height: 1,
  caption: 'Figure 1: Core structure',
  reading: { kind: 'diagram', description: 'Five functions, one under the other.', text: 'Identify · Protect' },
});
const numberOf = (id: string) => ({ seg_a: 1, seg_b: 2 })[id];
const idOf = (n: number) => ['seg_a', 'seg_b'][n - 1];

describe('the marks of a wiki written in English', () => {
  it('are English in the editor, and come back as they are stored', () => {
    const page = 'Sales rose by 185{{계산:1,824-1,639}}.[@seg_a]\n\n{{원문:seg_b}}';
    const shown = toEditor(page, numberOf);
    expect(shown).toBe('Sales rose by 185{{calc:1,824-1,639}}.[1]\n\n{{source:2}}');
    expect(fromEditor(shown, idOf)).toEqual({ text: page, unknown: [] });
  });

  it('are English in what an assistant reads of a figure, and in what is indexed of a page that shows it', () => {
    expect(figureForReader(stored)).toBe(
      '[Figure] Figure 1: Core structure\nFive functions, one under the other.\nText in the figure:\nIdentify · Protect',
    );
    expect(withQuotesShown('{{원문:seg_b}}', new Map([['seg_b', stored]]))).not.toMatch(HANGUL);
  });

  it('are left out of the line a result shows', () => {
    expect(figureSnippet(stored)).toBe(
      'Figure 1: Core structure\nFive functions, one under the other.\nIdentify · Protect',
    );
    expect(figureSnippet('[<mark>그림</mark>] 처리 절차')).toBe('처리 절차');
    expect(figureSnippet('그림 속 글자:\nPreparation · <mark>Recovery</mark>')).toBe(
      'Preparation · <mark>Recovery</mark>',
    );
  });
});
