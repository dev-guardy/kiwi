/**
 * How two sources are judged to stand: the signals measured between two editions
 * (ingest/relation-signals.ts) and the decisions taken from them and from a model's verdict
 * (ingest/relation-decide.ts). Pure functions; no model and no database.
 */
import { describe, expect, it } from 'vitest';
import type { StoredProfile } from '../src/ingest/profile-check.ts';
import {
  acceptVerdict,
  decideBySignals,
  guessKind,
  joinsDocument,
  type Verdict,
  worthAsking,
} from '../src/ingest/relation-decide.ts';
import { type EditionFacts, keysAlike, type Signals, signalsBetween } from '../src/ingest/relation-signals.ts';

/** Signals of two editions nothing is known about. */
const nothing: Signals = {
  sha_equal: false,
  shared: 0,
  share_of_this: 0,
  share_of_other: 0,
  same_text: false,
  title_similarity: 0,
  title_equal: false,
  issuer: 'unknown',
  authors: 'unknown',
  scope: 'unknown',
  subject_keys: 'unknown',
  cover_subject: 'unknown',
  kinds: 'unknown',
  languages: 'unknown',
  series: 'unknown',
  installment: 'unknown',
  lays_down_rules: false,
  rule_number_equal: false,
  statute_chain: null,
  same_source_path: false,
  later: 'unknown',
  statements: [],
  says_translation: null,
};
const s = (o: Partial<Signals>): Signals => ({ ...nothing, ...o });
const verdict = (o: Partial<Verdict>): Verdict => ({
  relation: 'none',
  from: null,
  confidence: 0.9,
  reasons: '',
  evidence: [],
  ...o,
});

describe('decided by the signals alone', () => {
  it('the same file, and the same text in another file, are duplicates', () => {
    expect(decideBySignals(s({ sha_equal: true }))).toMatchObject({
      kind: 'duplicate',
      status: 'confirmed',
      by: 'rule',
    });
    expect(decideBySignals(s({ same_text: true, shared: 12, share_of_this: 1, share_of_other: 1 }))).toMatchObject({
      kind: 'duplicate',
      status: 'confirmed',
    });
  });

  it('a statute whose amendment history names the other is its later edition, whichever arrived first', () => {
    expect(decideBySignals(s({ statute_chain: 'this_later' }))).toMatchObject({
      kind: 'revision_of',
      status: 'confirmed',
      from: 'this',
    });
    expect(decideBySignals(s({ statute_chain: 'other_later' }))).toMatchObject({
      kind: 'revision_of',
      status: 'confirmed',
      from: 'other',
    });
  });

  it('an amended regulation with the same title that keeps most of its articles is another edition', () => {
    const amended = s({
      title_equal: true,
      title_similarity: 1,
      issuer: 'same',
      shared: 40,
      share_of_this: 0.82,
      share_of_other: 0.86,
      later: 'this',
    });
    expect(decideBySignals(amended)).toMatchObject({
      kind: 'revision_of',
      status: 'confirmed',
      from: 'this',
      rule: 'mostly the same text',
    });
    // Fewer articles kept, the same title: still an edition.
    expect(decideBySignals({ ...amended, share_of_this: 0.4, share_of_other: 0.35, shared: 9 })).toMatchObject({
      kind: 'revision_of',
      rule: 'same title and shared text',
    });
  });

  it('never decides from a title alone', () => {
    const titleOnly = s({ title_equal: true, title_similarity: 1, issuer: 'same' });
    expect(decideBySignals(titleOnly)).toBeUndefined();
    expect(worthAsking(titleOnly)).toBe(true);
    // Nor from shared text when another issuer put it out: one ministry repeats another's rule word for word.
    expect(
      decideBySignals(
        s({ title_equal: true, issuer: 'different', shared: 30, share_of_this: 0.9, share_of_other: 0.9 }),
      ),
    ).toBeUndefined();
  });

  it('the same place with the same title or shared text is the file saved again; the place alone is not', () => {
    expect(decideBySignals(s({ same_source_path: true, title_equal: true, later: 'this' }))).toMatchObject({
      kind: 'revision_of',
      from: 'this',
      rule: 'same place and shared text or title',
    });
    expect(
      decideBySignals(
        s({ same_source_path: true, shared: 2, share_of_this: 0.1, share_of_other: 0.1, later: 'other' }),
      ),
    ).toMatchObject({ kind: 'revision_of', from: 'other' });
    // A reused name ("draft.docx", a "latest" page) with nothing else in common is left to the model.
    expect(decideBySignals(s({ same_source_path: true }))).toBeUndefined();
    expect(worthAsking(s({ same_source_path: true }))).toBe(true);
    expect(decideBySignals(s({ same_source_path: true, title_equal: true, issuer: 'different' }))).toBeUndefined();
  });

  it('a statement of replacing is weighed by the model, not settled by the words', () => {
    // A district's rules that take precedence over the city's regulation within the district.
    const district = s({
      issuer: 'different',
      scope: 'different',
      statements: [
        { by: 'this', kind: 'supersedes', target: '가람시 규정', passage: '이 세칙을 따른다', segments: [2] },
      ],
    });
    expect(decideBySignals(district)).toBeUndefined();
    expect(worthAsking(district)).toBe(true);
    // A note that replaces the forecasts of the one before.
    const next = s({
      issuer: 'same',
      scope: 'same',
      later: 'this',
      statements: [
        {
          by: 'this',
          kind: 'supersedes',
          target: 'NR-2026-031',
          passage: 'This note replaces the forecasts in our initiation note',
          segments: [1],
        },
      ],
    });
    expect(decideBySignals(next)).toBeUndefined();
    expect(acceptVerdict(verdict({ relation: 'series_next', from: 'this' }), next)).toMatchObject({
      kind: 'series_next',
      status: 'confirmed',
    });
    // Read as a replacement, it is still the next note: views are not made void by later views.
    expect(acceptVerdict(verdict({ relation: 'supersedes', from: 'this' }), next)).toMatchObject({
      kind: 'series_next',
      status: 'confirmed',
    });
    // A rule that says it replaces another does replace it.
    expect(
      acceptVerdict(verdict({ relation: 'supersedes', from: 'this' }), { ...next, lays_down_rules: true }),
    ).toMatchObject({ kind: 'supersedes', status: 'confirmed' });
  });

  it('a correction, withdrawal or replacement is decided only from what the document states', () => {
    const stated = s({
      statements: [
        {
          by: 'other',
          kind: 'corrects',
          target: '7월 23일자 보고서',
          passage: '7월 23일자 보고서의 표 3을 정정합니다',
          segments: [0],
        },
      ],
    });
    expect(decideBySignals(stated)).toMatchObject({
      kind: 'corrects',
      status: 'confirmed',
      from: 'other',
      rule: 'stated: corrects',
    });
    expect(
      decideBySignals(
        s({ statements: [{ by: 'this', kind: 'translates', target: 'x', passage: 'x', segments: [0] }] }),
      ),
    ).toBeUndefined();
    expect(
      decideBySignals(
        s({
          languages: 'different',
          statements: [{ by: 'this', kind: 'translates', target: 'x', passage: 'x', segments: [0] }],
        }),
      ),
    ).toMatchObject({ kind: 'translation_of', from: 'this' });
  });
});

describe("a model's verdict", () => {
  const shared = s({
    issuer: 'same',
    scope: 'same',
    shared: 3,
    share_of_this: 0.2,
    share_of_other: 0.2,
    later: 'this',
  });

  it('confirms another edition only when confident and the signals agree', () => {
    expect(acceptVerdict(verdict({ relation: 'revision_of', from: 'this' }), shared)).toMatchObject({
      kind: 'revision_of',
      status: 'confirmed',
      by: 'model',
    });
    expect(acceptVerdict(verdict({ relation: 'revision_of', from: 'this', confidence: 0.7 }), shared)).toMatchObject({
      status: 'uncertain',
      rule: 'model unsure',
    });
    expect(
      acceptVerdict(verdict({ relation: 'revision_of', from: 'this' }), { ...shared, issuer: 'different' }),
    ).toMatchObject({ status: 'uncertain', rule: 'signals disagree' });
    expect(acceptVerdict(verdict({ relation: 'revision_of', from: 'other' }), shared)).toMatchObject({
      status: 'uncertain',
      rule: 'dates point the other way',
    });
    // The same title and nothing else in common stays uncertain, however sure the model is.
    expect(
      acceptVerdict(
        verdict({ relation: 'revision_of', from: 'this', confidence: 0.99 }),
        s({ title_equal: true, title_similarity: 1, issuer: 'same' }),
      ),
    ).toMatchObject({ status: 'uncertain', rule: 'nothing in common but the title' });
  });

  it('confirms the next in a series only from the same issuer and dates that say which is next', () => {
    expect(
      acceptVerdict(
        verdict({ relation: 'series_next', from: 'this' }),
        s({ issuer: 'same', series: 'same', later: 'this' }),
      ),
    ).toMatchObject({ kind: 'series_next', status: 'confirmed' });
    expect(
      acceptVerdict(verdict({ relation: 'series_next', from: 'this' }), s({ issuer: 'same', scope: 'same' })),
    ).toMatchObject({ status: 'uncertain' });
    expect(
      acceptVerdict(
        verdict({ relation: 'series_next', from: 'this' }),
        s({ issuer: 'different', scope: 'same', later: 'this' }),
      ),
    ).toMatchObject({ status: 'uncertain' });
    // One broker's memory outlook and its car outlook: the same issuer, not the same subject.
    expect(
      acceptVerdict(
        verdict({ relation: 'series_next', from: 'this' }),
        s({ issuer: 'same', scope: 'different', later: 'this' }),
      ),
    ).toMatchObject({ status: 'uncertain', rule: 'subject not shown to be the same' });
  });

  it('takes two numbers of a series as the next installment, never as one document issued again', () => {
    const notes = s({ issuer: 'same', scope: 'same', series: 'same', installment: 'different', later: 'this' });
    // Asked as a new edition, or as a later note replacing forecasts: the next note.
    expect(acceptVerdict(verdict({ relation: 'revision_of', from: 'this' }), notes)).toMatchObject({
      kind: 'series_next',
      status: 'confirmed',
      from: 'this',
    });
    const replacing = {
      ...notes,
      statements: [
        { by: 'this' as const, kind: 'supersedes' as const, target: 'NR-2026-031', passage: '', segments: [0] },
      ],
    };
    expect(acceptVerdict(verdict({ relation: 'supersedes', from: 'this' }), replacing)).toMatchObject({
      kind: 'series_next',
      status: 'confirmed',
    });
    // Whether or not the profiles name the series and its numbers.
    expect(
      acceptVerdict(verdict({ relation: 'supersedes', from: 'this' }), {
        ...replacing,
        series: 'unknown',
        installment: 'unknown',
      }),
    ).toMatchObject({ kind: 'series_next', status: 'confirmed' });
    // A numbered rule that replaces the one before it does replace it.
    expect(
      acceptVerdict(verdict({ relation: 'supersedes', from: 'this' }), { ...replacing, lays_down_rules: true }),
    ).toMatchObject({ kind: 'supersedes', status: 'confirmed' });
    // Most of the text the same does not make one of two numbers (a monthly report's furniture).
    expect(
      decideBySignals({ ...notes, title_equal: true, shared: 30, share_of_this: 0.85, share_of_other: 0.85 }),
    ).toBeUndefined();
    expect(guessKind({ ...notes, shared: 30 })).toEqual({ kind: 'series_next', from: 'this' });
  });

  it('confirms the same subject when both name it, and leaves the rest uncertain', () => {
    expect(
      acceptVerdict(verdict({ relation: 'same_subject' }), s({ scope: 'same', issuer: 'different' })),
    ).toMatchObject({ kind: 'same_subject', status: 'confirmed', from: null });
    expect(acceptVerdict(verdict({ relation: 'same_subject' }), s({ title_similarity: 0.6 }))).toMatchObject({
      status: 'uncertain',
    });
    expect(acceptVerdict(verdict({ relation: 'same_subject', confidence: 0.75 }), s({ scope: 'same' }))).toMatchObject({
      status: 'uncertain',
      rule: 'model unsure',
    });
    // Two notes that mention both companies, each with its own company on the cover: not one subject.
    const twoCompanies = s({ scope: 'same', subject_keys: 'same', issuer: 'same', cover_subject: 'different' });
    expect(acceptVerdict(verdict({ relation: 'same_subject' }), twoCompanies)).toBeUndefined();
    expect(worthAsking(twoCompanies)).toBe(false);
    expect(
      acceptVerdict(verdict({ relation: 'same_subject' }), s({ cover_subject: 'same', issuer: 'different' })),
    ).toMatchObject({ status: 'confirmed' });
    // A weak guess is not kept for a person to sift.
    expect(acceptVerdict(verdict({ relation: 'same_subject', confidence: 0.6 }), s({ scope: 'same' }))).toBeUndefined();
    // Named in two scripts: the model's Latin spellings agree.
    expect(
      acceptVerdict(
        verdict({ relation: 'same_subject' }),
        s({ scope: 'different', subject_keys: 'same', issuer: 'different' }),
      ),
    ).toMatchObject({ status: 'confirmed' });
  });

  it('does not take a correction, a duplicate or a translation the material does not show', () => {
    expect(acceptVerdict(verdict({ relation: 'corrects', from: 'this' }), s({}))).toBeUndefined();
    expect(
      acceptVerdict(verdict({ relation: 'duplicate' }), s({ shared: 4, share_of_this: 0.5, share_of_other: 0.5 })),
    ).toMatchObject({ status: 'uncertain' });
    expect(
      acceptVerdict(verdict({ relation: 'translation_of', from: 'this' }), s({ languages: 'same' })),
    ).toBeUndefined();
    expect(acceptVerdict(verdict({ relation: 'translation_of', from: 'this' }), s({}))).toMatchObject({
      status: 'uncertain',
      rule: 'languages not shown to differ',
    });
    // The one that says it is a translation is the translation.
    expect(
      acceptVerdict(
        verdict({ relation: 'translation_of', from: 'this' }),
        s({ languages: 'different', says_translation: 'other' }),
      ),
    ).toMatchObject({ status: 'confirmed', from: 'other' });
    expect(
      acceptVerdict(
        verdict({ relation: 'translation_of', from: 'other' }),
        s({ languages: 'different', says_translation: 'other' }),
      ),
    ).toMatchObject({ status: 'confirmed' });
    // Not a translation dated before its original: the model answered for another pair.
    expect(
      acceptVerdict(
        verdict({ relation: 'translation_of', from: 'other' }),
        s({ languages: 'different', says_translation: 'other', later: 'this' }),
      ),
    ).toMatchObject({ status: 'uncertain', rule: 'the translation would be dated before its original' });
    expect(acceptVerdict(verdict({ relation: 'none' }), shared)).toBeUndefined();
  });

  it('records an unreadable answer as uncertain, on the relation the signals point to', () => {
    expect(guessKind(s({ languages: 'different', scope: 'same' }))).toEqual({ kind: 'translation_of', from: null });
    expect(guessKind(s({ issuer: 'different', scope: 'same' }))).toEqual({ kind: 'same_subject', from: null });
    expect(guessKind(s({ shared: 3, later: 'this' }))).toEqual({ kind: 'revision_of', from: 'this' });
    expect(guessKind(s({}))).toBeUndefined();
    const unread = verdict({ relation: 'translation_of', from: null, confidence: 0, unread: true });
    expect(acceptVerdict(unread, s({ languages: 'different' }))).toMatchObject({
      kind: 'translation_of',
      status: 'uncertain',
      rule: 'model answer unreadable',
    });
  });

  it('joins a file to a source only on a confirmed edition or duplicate', () => {
    expect(joinsDocument(decideBySignals(s({ statute_chain: 'this_later' })))).toBe(true);
    expect(
      joinsDocument(acceptVerdict(verdict({ relation: 'revision_of', from: 'this', confidence: 0.7 }), shared)),
    ).toBe(false);
    expect(
      joinsDocument(
        acceptVerdict(
          verdict({ relation: 'series_next', from: 'this' }),
          s({ issuer: 'same', series: 'same', later: 'this' }),
        ),
      ),
    ).toBe(false);
    expect(joinsDocument(acceptVerdict(verdict({ relation: 'same_subject' }), s({ scope: 'same' })))).toBe(false);
  });
});

describe('signals between two editions', () => {
  const profile = (o: Partial<StoredProfile>): StoredProfile => ({
    kinds: [],
    stance: [],
    dates: {},
    identifiers: {},
    stated_relations: [],
    type_specific: {},
    ...o,
  });
  const field = <T>(value: T) => ({ value, segments: [0], confidence: 0.9 });
  const edition = (o: Partial<EditionFacts>): EditionFacts => ({
    versionId: 'v',
    documentId: null,
    collectionId: 'c',
    title: '',
    sha256: Math.random().toString(),
    passages: [],
    header: {},
    issued: null,
    effective: null,
    sourcePath: null,
    arrived: new Date(),
    ...o,
  });

  it('measures shared text by its size, and reads the statute history', () => {
    const older = edition({
      title: '가람시 기록관리 규정',
      header: { rule_type: '규정', rule_no: '제270호', issuer: '가람시' },
      passages: [
        { hash: 'a', tokens: 30 },
        { hash: 'b', tokens: 10 },
      ],
      issued: '2023-01-02',
    });
    const newer = edition({
      title: '가람시 기록관리 규정',
      header: { rule_type: '규정', rule_no: '제290호', issuer: '가람시', history: [{ rule_no: '제270호' }] },
      passages: [
        { hash: 'a', tokens: 30 },
        { hash: 'c', tokens: 30 },
      ],
      issued: '2024-05-01',
    });
    const sig = signalsBetween(newer, older);
    expect(sig).toMatchObject({
      shared: 1,
      share_of_this: 0.5,
      share_of_other: 0.75,
      title_equal: true,
      issuer: 'same',
      statute_chain: 'this_later',
      later: 'this',
      same_text: false,
    });
    expect(signalsBetween(older, newer).statute_chain).toBe('other_later');
  });

  it('tells two brokers on one company apart from one broker twice', () => {
    const a = edition({
      title: '퀼론모빌리티 (900120)',
      profile: profile({
        issuer: field('서린투자리서치'),
        applies_to: field({ text: '퀼론모빌리티', entities: ['퀼론모빌리티'] }),
        dates: { as_of: field('2026-02-06') },
      }),
    });
    const b = edition({
      title: '퀼론모빌리티 (900120)',
      profile: profile({
        issuer: field('나인폴드리서치'),
        applies_to: field({ text: '퀼론모빌리티', entities: ['퀼론모빌리티 (900120)'] }),
        dates: { as_of: field('2026-08-07') },
      }),
    });
    const sig = signalsBetween(b, a);
    expect(sig).toMatchObject({ title_equal: true, issuer: 'different', scope: 'same', later: 'this' });
    expect(decideBySignals(sig)).toBeUndefined();
  });

  it('finds a statement only when it names the other edition', () => {
    const corrected = edition({ title: '2026년 1분기 실적 리뷰', header: {} });
    const notice = edition({
      title: '정정 공지',
      profile: profile({
        stated_relations: [
          {
            kind: 'corrects',
            target: '2026년 1분기 실적 리뷰',
            passage: '2026년 1분기 실적 리뷰의 표 2를 정정합니다',
            segments: [0],
            confidence: 0.9,
          },
        ],
      }),
    });
    expect(signalsBetween(notice, corrected).statements).toMatchObject([{ by: 'this', kind: 'corrects' }]);
    expect(signalsBetween(notice, edition({ title: '반도체 업황 점검' })).statements).toEqual([]);
  });

  it('tells two numbers of a series apart, but not the editions of a rule', () => {
    const note = (n: string, rules = false) =>
      edition({
        profile: profile({
          identifiers: { series: field({ name: 'Equity note', number: n }) },
          stance: rules ? [{ kind: 'rules', whose: null, segments: [0], confidence: 0.9 }] : [],
        }),
      });
    expect(signalsBetween(note('NR-2026-058'), note('NR-2026-031'))).toMatchObject({
      series: 'same',
      installment: 'different',
      lays_down_rules: false,
    });
    expect(signalsBetween(note('NR-2026-031'), note('NR-2026-031')).installment).toBe('same');
    expect(signalsBetween(note('제117호', true), note('제101호', true))).toMatchObject({
      installment: 'unknown',
      lays_down_rules: true,
    });
  });

  it('compares the subjects the covers print, in one language', () => {
    const covered = (subject: string, lang = 'ko') =>
      edition({
        profile: profile({
          cover_subject: field(subject),
          languages: field([lang]),
          applies_to: field({ text: '', entities: ['퀼론모빌리티', 'GR로보틱스'] }),
        }),
      });
    expect(signalsBetween(covered('퀼론모빌리티 (900120/KS)'), covered('GR 로보틱스 (900340/KS)'))).toMatchObject({
      scope: 'same',
      cover_subject: 'different',
    });
    expect(signalsBetween(covered('퀼론모빌리티 (900120)'), covered('퀼론모빌리티 (900120/KS)')).cover_subject).toBe(
      'same',
    );
    expect(signalsBetween(covered('퀼론모빌리티'), covered('Quillon Mobility', 'en')).cover_subject).toBe('unknown');
  });

  it('compares subject keys by whole words', () => {
    const keyed = (...keys: string[]) => edition({ profile: profile({ subject_keys: field(keys) }) });
    expect(signalsBetween(keyed('Garam Robotics', 'Dock', 'AI'), keyed('Quillon Mobility', 'Rail')).subject_keys).toBe(
      'different',
    );
    expect(signalsBetween(keyed('Garam Robotics'), keyed('Garam Robotics Company', 'Rail')).subject_keys).toBe('same');
    expect(signalsBetween(keyed('Quillon Mobility Co., Ltd.'), keyed('Quillon Mobility')).subject_keys).toBe('same');
  });

  it('finds a name spelled nearly alike in another script, but not the same name or another', () => {
    expect(
      keysAlike(['Qoolon Mobility', 'Seorin Investment Research'], ['Quillon Mobility Co., Ltd.', 'Garam City']),
    ).toBe(true);
    expect(keysAlike(['Garam City'], ['Garam City', 'RoveDock'])).toBe(false);
    expect(keysAlike(['Garam City', 'shared e-scooter'], ['Garam-si Dongbu-gu', 'shared electric kickboard'])).toBe(
      false,
    );
    expect(keysAlike(['Seorin Investment Research'], ['Ninefold Research'])).toBe(false);
  });
});
