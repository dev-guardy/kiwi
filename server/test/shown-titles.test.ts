/** Sources in another language than the wiki's: what their titles are shown as, and how their passages are handed to a writer. */
import { describe, expect, it } from 'vitest';
import { withYears } from '../src/api/agent.ts';
import { renderEvidence } from '../src/compile/write/evidence.ts';
import type { DocInfo, Ev } from '../src/compile/write/types.ts';
import { prompts } from '../src/content/index.ts';
import { shownTitle } from '../src/ingest/glossed.ts';
import { unreadable } from '../src/util/tongue.ts';

const gloss = (value: string) => ({ title_gloss: { value, segments: [1], confidence: 0.9 } });

describe('a title in letters the readers do not read', () => {
  it('is shown by what it says, with itself after it', () => {
    expect(shownTitle('みどり橋 点検記録', gloss('Midori Bridge inspection record'))).toBe(
      'Midori Bridge inspection record (みどり橋 点検記録)',
    );
  });

  it('stays as it is where they read it, and where nobody said what it says', () => {
    expect(shownTitle('Viaduc du Val', gloss('Val Viaduct'))).toBe('Viaduc du Val');
    expect(shownTitle('みどり橋', undefined)).toBe('みどり橋');
    expect(shownTitle(null, gloss('Midori Bridge'))).toBeNull();
  });

  it('is one in letters that are neither Latin nor the own ones', () => {
    for (const t of ['みどり橋', 'جسر النخيل', 'สะพานเขียว', 'Зелёный мост', 'हरा पुल'])
      expect(unreadable(t, 'en'), t).toBe(true);
    expect(unreadable('푸른 다리', 'en')).toBe(true);
    expect(unreadable('푸른 다리', 'ko')).toBe(false);
    expect(unreadable('Pont Vert', 'ko')).toBe(false);
    expect(unreadable('2025', 'en')).toBe(false);
  });
});

describe('passages of a source in another language', () => {
  const doc: DocInfo = {
    id: 'd',
    title: 'Kosten',
    audience_id: 'a',
    level: 0,
    rule_no: null,
    issuer: null,
    issued: null,
    revision_kind: null,
  };
  const given = (text: string, d: DocInfo = doc) =>
    renderEvidence(
      [{ id: 'seg_a', document_id: 'd', label: '1', path: [], text, shown: text }] as unknown as Ev[],
      new Map([['d', d]]),
    );

  it('come with a word on the language the page is written in', () => {
    expect(given('Die Miete ist bis zum fünften Tag zu zahlen.')).toContain(prompts.evidence.foreign('S1'));
    expect(given('임차료는 매월 5일까지 낸다.')).not.toContain(prompts.evidence.foreign('S1'));
  });

  it('are known by the profile of the source where they hold too few words to tell', () => {
    const table = '| 2025-01 | 1.250,00 |';
    expect(given(table)).not.toContain(prompts.evidence.foreign('S1'));
    expect(given(table, { ...doc, foreign: true })).toContain(prompts.evidence.foreign('S1'));
  });

  it('come with the common year of those another calendar counts', () => {
    expect(given('令和7年4月14日')).toContain(prompts.evidence.years(['令和7年 = 2025']));
    expect(withYears('令和7年4月14日')).toBe(`令和7年4月14日\n${prompts.evidence.years(['令和7年 = 2025'])}`);
    expect(withYears('2025년 4월 14일')).toBe('2025년 4월 14일');
  });
});
