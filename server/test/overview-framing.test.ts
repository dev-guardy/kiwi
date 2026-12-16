/**
 * An overview is written from part of its document (compile/context.ts, overviewEvidence). The
 * writer is told how much it was shown and how it was chosen, so that it does not describe the
 * whole by the part: a training deck of 39 passages was called "two slides" when the writer saw two.
 */
import { describe, expect, it } from 'vitest';
import { en } from '../src/content/en.ts';
import { ko } from '../src/content/ko.ts';

describe('the framing of an overview', () => {
  it('says how much of the document the sources are, in either language', () => {
    expect(ko.prompts.writer.about.doc(3, 39, false, '')).toContain('39개 부분 가운데 3개');
    expect(ko.prompts.writer.about.doc(3, 39, false, '')).toContain('쓰지 않는다');
    expect(en.prompts.writer.about.doc(3, 39, false, '')).toContain('3 of the document');
    expect(en.prompts.writer.about.doc(3, 39, false, '')).toContain('do not describe it');
  });
  it('says the sources were chosen by reading the whole document when a memo chose them', () => {
    expect(ko.prompts.writer.about.doc(12, 39, true, '')).toContain('39개 부분 가운데');
    expect(ko.prompts.writer.about.doc(12, 39, true, '')).toContain('[자료 이해 메모]');
    expect(ko.prompts.writer.about.doc(12, 39, true, '')).not.toContain('쓰지 않는다');
    expect(en.prompts.writer.about.doc(12, 39, true, '')).toContain('[Document memo]');
  });
  it('carries what is known of the document in one line', () => {
    expect(ko.prompts.writer.about.doc(12, 12, true, '보고서 · 시험증권 · 2026-04-15')).toBe(
      '자료 개요 글이다.\n자료 정보: 보고서 · 시험증권 · 2026-04-15',
    );
  });
  it('names the pages written from the document, each to have a section saying what it is about', () => {
    const pages = [
      ko.prompts.writer.about.block('특별휴가의 종류와 기간', ['제5조']),
      ko.prompts.writer.about.block('복귀와 증빙', ['제9조']),
    ].join('\n');
    const told = ko.prompts.writer.about.doc(12, 39, true, '', '', pages);
    expect(told).toContain('[이 자료의 글]');
    expect(told).toContain('소제목(##)');
    expect(told.endsWith('- 특별휴가의 종류와 기간: 제5조\n- 복귀와 증빙: 제9조')).toBe(true);
    const toldEn = en.prompts.writer.about.doc(
      12,
      39,
      true,
      '',
      '',
      en.prompts.writer.about.block('Kinds of leave', ['Article 5']),
    );
    expect(toldEn).toContain('[Pages of this document]');
    expect(toldEn.endsWith('- Kinds of leave: Article 5')).toBe(true);
    // The parts the overview holds itself come before them.
    expect(
      ko.prompts.writer.about.doc(12, 39, true, '', '- 연혁: 부칙', pages).indexOf('[이 글이 맡은 부분]'),
    ).toBeLessThan(ko.prompts.writer.about.doc(12, 39, true, '', '- 연혁: 부칙', pages).indexOf('[이 자료의 글]'));
  });
  it('says nothing more when the writer sees the whole document', () => {
    expect(ko.prompts.writer.about.doc(12, 12, false, '')).toBe('자료 개요 글이다.');
    expect(en.prompts.writer.about.doc(12, 12, true, '')).toBe('This is the overview page of a document.');
  });
});
