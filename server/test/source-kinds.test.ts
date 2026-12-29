/**
 * The kinds of source the interface has words for (ingest/kinds.ts) are the names the profile
 * prompts offer the model, in every content pack, and each has a word in every interface language.
 */
import { describe, expect, it } from 'vitest';
import { en as enContent } from '../src/content/en.ts';
import { ko as koContent } from '../src/content/ko.ts';
import { en } from '../src/i18n/en.ts';
import { translator } from '../src/i18n/index.ts';
import { ko } from '../src/i18n/ko.ts';
import { DOCUMENT_KINDS, kindKey, kindLabel, NO_KIND } from '../src/ingest/kinds.ts';

/** The names a profile prompt lists after its "usual names" lead-in, up to the sentence's end. */
function offered(system: string, lead: RegExp): string[] {
  const m = lead.exec(system);
  expect(m, 'the prompt lists the usual kinds').not.toBeNull();
  return m![1]!.split(',').map((x) => x.trim());
}

describe('kinds of source', () => {
  it('are the names the profile prompts offer, in every content pack', () => {
    expect(offered(enContent.prompts.profile.system, /Usual names: ([^.]+)\./)).toEqual([...DOCUMENT_KINDS]);
    expect(offered(koContent.prompts.profile.system, /흔히 쓰는 이름: ([^.]+)\./)).toEqual([...DOCUMENT_KINDS]);
  });

  it('each has a word in every interface language', () => {
    for (const kind of [...DOCUMENT_KINDS, ...NO_KIND]) {
      const key = kindKey(kind)!;
      expect(en[key as keyof typeof en], kind).toBeTruthy();
      expect(ko[key as keyof typeof ko], kind).toBeTruthy();
    }
  });

  it('a name outside them is shown as named, or by the word it ends in where that is English in another language', () => {
    const inKorean = translator('ko');
    const inEnglish = translator('en');
    expect(kindLabel('analyst report', inKorean)).toBe('분석 리포트');
    expect(kindLabel('Earnings call_transcript', inKorean)).toBe(ko['sources.kind.transcript']);
    expect(kindLabel('earnings call transcript', inEnglish)).toBe('earnings call transcript');
    expect(kindLabel('crossword', inKorean)).toBe('crossword');
  });
});
