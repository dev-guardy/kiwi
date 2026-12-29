/**
 * The search as the text a model reads (api/agent.ts, searchText): what the MCP tool `search` gives. No database.
 */
import { describe, expect, it } from 'vitest';
import { type AgentFound, type Given, searchText, textFound } from '../src/api/agent.ts';
import type { PassageRef } from '../src/api/page-record.ts';

const ref = (
  id: string,
  document_id: string,
  document_title: string,
  source: string,
): PassageRef & { text: string } => ({
  id,
  ref: `segment:${id}`,
  document_id,
  document_title,
  version_id: `ver_${document_id}`,
  label: 'Opening',
  page: null,
  source,
  url: `/d/${document_id}#${id}`,
  text: '',
});
const refs = new Map([
  ['seg_fortune01', ref('seg_fortune01', 'doc_fortune', 'Lawyers swap opening statements', 'Fortune, 2023-10-04')],
  ['seg_techcr01', ref('seg_techcr01', 'doc_techcrunch', 'SBF trial: the latest updates', 'TechCrunch, 2023-10-06')],
  ['seg_verge0001', ref('seg_verge0001', 'doc_verge', 'The FTX trial is bigger than SBF', 'The Verge, 2023-09-28')],
]);
const passage: Given = {
  h: {
    type: 'document',
    id: 'doc_techcrunch',
    title: 'SBF trial: the latest updates',
    short_title: 'SBF trial: the latest updates',
    kind: 'source',
    updated_at: null,
    as_of: '2023-10-06',
  },
  p: {
    anchor: 'seg_techcr01',
    heading: 'Opening',
    text: 'The prosecution painted Bankman-Fried as someone who knowingly committed fraud.',
    segment_id: 'seg_techcr01',
    relevance: 0.9812,
    source: 'TechCrunch, 2023-10-06',
  },
  place: 0,
  n: 0,
};
const across: Given = {
  h: {
    type: 'article',
    id: 'art_ftx',
    title: 'FTX',
    short_title: 'FTX',
    kind: 'concept',
    updated_at: '2026-12-01T00:00:00.000Z',
    as_of: '2023-10-06',
  },
  p: {
    anchor: 'h-the-fraud-scheme',
    heading: 'The fraud scheme',
    text: 'Wang was hired from Jane Street. He could not run both firms.',
    marked:
      'Wang was hired from Jane Street.[@seg_fortune01] He could not run both firms.[@seg_techcr01][@seg_verge0001]',
    cites: ['seg_fortune01', 'seg_techcr01', 'seg_verge0001'],
    relevance: 0.71,
  },
  place: 1,
  n: 0,
};
const ofOne: Given = {
  h: {
    type: 'article',
    id: 'art_open',
    title: 'Lawyers swap opening statements',
    short_title: 'Lawyers swap opening statements',
    kind: 'doc',
    updated_at: '2026-12-01T00:00:00.000Z',
    as_of: '2023-10-04',
  },
  p: {
    anchor: 'h-prosecution',
    heading: 'Prosecution opening statement',
    text: 'Thane Rehn gave the opening statement for the prosecution.',
    cites: ['seg_fortune01'],
    relevance: 0.43,
  },
  place: 2,
  n: 0,
};
const found = (kept: Given[], more: Partial<AgentFound> = {}): AgentFound => ({
  query: 'Who was accused of fraud?',
  degraded: [],
  places: [],
  kept,
  refs,
  cites: (x) => (x.p.segment_id ? [x.p.segment_id] : (x.p.cites ?? [])).filter((id) => refs.has(id)),
  listed: kept.map((x) => x.h),
  ...more,
});

describe('a search as the text a model reads', () => {
  it('says over each passage what it is, whose and of when, how well it answers, and how to open it', () => {
    const { text, shown } = searchText(found([passage, ofOne]), 'https://wiki.example');
    expect(shown).toBe(2);
    expect(text).toContain(
      '[1] SBF trial: the latest updates › Opening\npassage of a source · TechCrunch, 2023-10-06 · relevance 0.98 · ref segment:seg_techcr01 · /d/doc_techcrunch#seg_techcr01\nThe prosecution painted',
    );
    // A section of one source names it once, and not where the page is that source's own overview.
    expect(text).toContain(
      '[2] Lawyers swap opening statements › Prosecution opening statement\nsection of the overview page of one source · from Fortune, 2023-10-04 · relevance 0.43 · ref article:art_open#h-prosecution · https://wiki.example/a/',
    );
    expect(text).not.toContain('[S1]');
  });

  it('writes beside "the same" what it points at, and says once whose words these are', () => {
    const rule: Given = {
      ...passage,
      p: { ...passage.p, text: '③ 제8조제3항에 따라 같은 조 제1항보다 앞당겨진 기한은 같은 항에 따른 기한으로 본다.' },
    };
    const { text } = searchText(found([rule, passage]), '');
    expect(text).toContain('같은 조 제1항[→제8조제1항]보다 앞당겨진 기한은 같은 항[→제8조제1항]에 따른');
    expect(text.split('is not in the source').length - 1).toBe(1);
    expect(text.indexOf('is not in the source')).toBeLessThan(text.indexOf('[1] '));
    expect(searchText(found([passage]), '').text).not.toContain('is not in the source');
  });

  it('marks each statement of a section drawn from several sources with its source, one number to a document throughout', () => {
    const { text } = searchText(found([across, passage]), '');
    expect(text).toContain('section of a page across sources · from [S1][S2][S3]');
    expect(text).toContain('Wang was hired from Jane Street.[S1] He could not run both firms.[S2][S3]');
    expect(text).toContain(
      'Sources the sections above cite line by line:\n[S1] Lawyers swap opening statements — Fortune, 2023-10-04 · /d/doc_fortune\n[S2] SBF trial: the latest updates — TechCrunch, 2023-10-06 · /d/doc_techcrunch\n[S3] The FTX trial is bigger than SBF — The Verge, 2023-09-28 · /d/doc_verge',
    );
  });

  it('gives passages in full while they fit the budget, the first always, and names the rest in a line each', () => {
    const { text, shown } = searchText(found([across, passage, ofOne]), '', { budget: 60, first: 4 });
    expect(shown).toBe(1);
    expect(text).toContain('[4] FTX › The fraud scheme');
    expect(text).toContain(
      'Not shown, to keep this short. What these say is not known from here: open a ref to read one, and tell nothing of what it says before that:\n[5] SBF trial: the latest updates › Opening · relevance 0.98 · ref segment:seg_techcr01\n[6] Lawyers swap opening statements › Prosecution opening statement · relevance 0.43 · ref article:art_open#h-prosecution',
    );
    // The sources listed are those of the sections given in full.
    expect(text).toContain('[S1] Lawyers swap');
  });

  it('gives what came whole as the part it was found by, where the whole does not fit', () => {
    const whole = 'The clerk read the list of exhibits aloud. '.repeat(40);
    const long: Given = {
      ...passage,
      found: { text: passage.p.text, part: { k: 2, n: 3 } },
      p: { ...passage.p, text: `${whole}${passage.p.text}` },
    };
    const roomy = searchText(found([across, long, ofOne]), '', { budget: 5000 });
    expect(roomy.text).toContain('list of exhibits');
    const tight = searchText(found([across, long, ofOne]), '', { budget: 330 });
    expect(tight.shown).toBeGreaterThanOrEqual(2);
    expect(tight.text).not.toContain('list of exhibits');
    expect(tight.text).toContain('part of it · ref segment:seg_techcr01');
    expect(tight.text).toContain('knowingly committed fraud');
  });

  it('says how the question was read, what was searched for instead, and what a late model server cost', () => {
    const { text } = searchText(
      found([passage], {
        searches: ['who was accused of fraud', 'who ran Alameda'],
        searched_for: 'app store for AI',
        degraded: ['lists', 'order', 'reading'],
      }),
      '',
    );
    expect(text).toContain(
      'Read as 2 searches, whose passages take turns: (1) who was accused of fraud (2) who ran Alameda',
    );
    expect(text).toContain('No passage has the quoted words as written. Searched for: app store for AI');
    expect(text).toContain(
      'A server was late, so what the lists of the sources and of the cases say is not among it: no count and no newest one below comes from them, and some passages come in an order nobody judged, and the question was searched as it stands. Asking again in a moment gets the whole search.',
    );
  });

  it('lists the pages and sources found with their kind, date and address', () => {
    const { text } = searchText(found([passage, across]), 'https://wiki.example');
    expect(text).toContain(
      'Pages and sources found:\n- SBF trial: the latest updates (source, as of 2023-10-06) · ref document:doc_techcrunch · https://wiki.example/d/doc_techcrunch\n- FTX (page across sources, as of 2023-10-06) · ref article:art_ftx · https://wiki.example/a/art_ftx-FTX',
    );
  });

  it('says why the article asked for is not here, with nothing found besides', () => {
    const place = { place: '제18조', source: '공공시설 이용법', missing: 'source' as const, passages: [], citing: [] };
    expect(textFound(found([], { places: [place] }), '')).toBe(
      'Search: Who was accused of fraud?\nThe wiki does not hold 공공시설 이용법 itself, so the text of its 제18조 is not here.\nNo passage was found.',
    );
    expect(textFound(found([]), '')).toBeUndefined();
    // Neither does a search say that there is nothing while the lists are still being read, or when they alone say something.
    expect(textFound(found([], { degraded: ['lists'] }), '')).toContain('no count and no newest one');
    expect(textFound(found([], { catalogue: 'Of the 3 sources, none is newer.' }), '')).toContain('none is newer');
  });
});
