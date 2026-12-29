import { describe, expect, it } from 'vitest';
import { namesNothing, renderEvidence, yearOf } from '../src/compile/write/evidence.ts';
import type { Ev } from '../src/compile/write/types.ts';
import { prompts, words } from '../src/content/index.ts';
import { saidIn } from '../src/ingest/profile.ts';

describe('the name of a passage whose source gives it none', () => {
  it('is kept where there is a second to tell it from, and names nothing where there is not', () => {
    const [one, two] = [words.segment.body(1), words.segment.body(2)];
    expect(namesNothing(one, [one])).toBe(true);
    expect(namesNothing(one, [one, 'Roles', 'Reviews'])).toBe(true);
    expect(namesNothing(one, [one, two])).toBe(false);
    expect(namesNothing('Roles', ['Roles'])).toBe(false);
  });
});

describe('a source that says what was so years ago', () => {
  const source = (kind: 'rules' | 'facts' | 'opinions', date: string) =>
    saidIn({ stance: [{ kind }], dates: { issued: { value: date } } }, '2026-12-29');

  it('speaks of its year; a rule stands until it is amended, and what is recent needs no saying', () => {
    expect(source('opinions', '2018-03-05')).toBe('2018');
    expect(source('facts', '2021')).toBe('2021');
    expect(source('rules', '2008-12-17')).toBeUndefined();
    expect(source('opinions', '2024-05-01')).toBeUndefined();
    expect(source('facts', '2023-12-30')).toBeUndefined();
    expect(saidIn({ stance: [], dates: { issued: { value: '2018-03-05' } } }, '2026-12-29')).toBeUndefined();
  });

  it('is given to the writer with its year above the passage and once more under the sources', () => {
    const ev = [{ id: 'seg_a', document_id: 'd', label: 'Leave', path: [], text: 'Ten days.', shown: 'Ten days.' }];
    const doc = { id: 'd', title: 'Replies', audience_id: 'a', level: 0, rule_no: null, issuer: null };
    const shown = (said_in?: string) =>
      renderEvidence(
        ev as unknown as Ev[],
        new Map([['d', { ...doc, issued: null, revision_kind: null, ...(said_in ? { said_in } : {}) }]]),
      );
    expect(shown('2018')).toContain(prompts.evidence.saidIn('2018'));
    expect(shown('2018')).toContain(prompts.evidence.past([{ mark: 'S1', year: '2018' }]));
    expect(shown()).not.toContain('2018');
  });

  it('gives a passage the year of the case it tells before that of the book it is bound in', () => {
    const passage = { document_id: 'd', path: [], text: 'Ten days.', shown: 'Ten days.' };
    const ev = [
      { ...passage, id: 'seg_a', label: 'Leave', said_in: '2018' },
      { ...passage, id: 'seg_b', label: 'Travel' },
      { ...passage, id: 'seg_c', label: 'Meals', said_in: null },
    ] as unknown as Ev[];
    const doc = { id: 'd', title: 'Replies', audience_id: 'a', level: 0, rule_no: null, issuer: null, said_in: '2020' };
    const docs = new Map([['d', { ...doc, issued: null, revision_kind: null }]]);
    expect(ev.map((e) => yearOf(e, docs))).toEqual(['2018', '2020', undefined]);
    expect(renderEvidence(ev, docs)).toContain(
      prompts.evidence.past([
        { mark: 'S1', year: '2018' },
        { mark: 'S2', year: '2020' },
      ]),
    );
  });
});
