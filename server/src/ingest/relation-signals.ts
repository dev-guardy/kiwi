/**
 * What can be measured about two editions without a model: the cheap signals a relation is
 * judged by (relation-decide.ts) and that are kept with it as its evidence.
 *
 * Nothing here decides. A title is a signal like any other; so is an issuer, a set of shared
 * passages, a date, a statement one document makes about another.
 */
import type { DocumentHeader } from '../segment/segmenter.ts';
import { bigrams, diceSimilarity, normForHash, normName } from '../util/text.ts';
import { writtenIn } from './cover.ts';
import type { StatedRelation, StoredProfile } from './profile-check.ts';

/** What is known of one edition when it is compared with another. */
export interface EditionFacts {
  versionId: string;
  documentId: string | null;
  collectionId: string;
  title: string;
  sha256: string;
  /**
   * Its text passages by hash and size. Pictures are left out, and so is text many other
   * sources carry too (a broker's disclaimer, a ministry's address block): sharing those says
   * nothing about two documents. The caller (ingest/relate.ts) leaves them out.
   */
  passages: Array<{ hash: string; tokens: number }>;
  header: DocumentHeader;
  profile?: StoredProfile;
  /** The dates on the edition's record (from the statute title block or the profile). */
  issued: string | null;
  effective: string | null;
  /** Where it was found in the watched folder. */
  sourcePath: string | null;
  /** When it came in: the order of arrival, when nothing better says which is later. */
  arrived: Date;
}

export type Agreement = 'same' | 'different' | 'unknown';

export interface Signals {
  sha_equal: boolean;
  /** Text passages both have, and their size as a share of each one's text (0–1). */
  shared: number;
  share_of_this: number;
  share_of_other: number;
  /** Every text passage of each is in the other. */
  same_text: boolean;
  title_similarity: number;
  title_equal: boolean;
  issuer: Agreement;
  authors: Agreement;
  /** Whether what each applies to or is about names the same things, as each document writes them. */
  scope: Agreement;
  /**
   * Whether the model's Latin spellings of what each is about agree: "퀼론모빌리티" and "Quillon
   * Mobility" are one company. Says two sources are about the same thing, never that they are
   * one document: "Garam City" is in the names of every district's rules.
   */
  subject_keys: Agreement;
  /**
   * Whether the one subjects the two covers print agree ("퀼론모빌리티 (900120/KS)" and "GR 로보틱스
   * (900340/KS)"): what each is about, not every name either mentions. Unknown when either
   * cover prints none, or the two are in different languages (one name in two scripts).
   */
  cover_subject: Agreement;
  kinds: Agreement;
  languages: Agreement;
  series: Agreement;
  /**
   * Whether two sources of one named series carry the same number in it ("제1호" and "제2호",
   * "NR-2026-031" and "NR-2026-058"): two numbers are two installments, never one document issued
   * again. Unknown when the series names do not agree, when either has no number, or when either
   * lays down rules (a regulation's editions carry the numbers of their amendments). A report
   * number is not used: models put a ticker or a banner there ("900120", "COMPANY UPDATE").
   */
  installment: Agreement;
  /** Either lays down rules (its stance): replacing it ends what it requires. */
  lays_down_rules: boolean;
  rule_number_equal: boolean;
  /** One edition's own amendment history (a statute's title block) names the other's issuing number, or both name the same enactment. */
  statute_chain: 'this_later' | 'other_later' | 'same_origin' | null;
  same_source_path: boolean;
  /** Which is later by the dates on record: this one, the other, or not known. */
  later: 'this' | 'other' | 'same' | 'unknown';
  /** What either says about the other, with the passage that says it. */
  statements: Array<{
    by: 'this' | 'other';
    kind: StatedRelation;
    target: string;
    passage: string;
    segments: number[];
  }>;
  /**
   * The one that says it is a translation, of whatever it names ("the English original"): which
   * side the translation is, should the two be one. Null when neither or both say so.
   */
  says_translation: 'this' | 'other' | null;
}

const norm = (s: string | undefined | null) => normForHash(s ?? '');

/** Two names agree when one is written inside the other ("서린투자리서치" in "서린투자리서치 리서치센터"). */
function namesAgree(a: string | undefined, b: string | undefined): Agreement {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return 'unknown';
  return x.includes(y) || y.includes(x) ? 'same' : 'different';
}

function setsAgree(a: string[] | undefined, b: string[] | undefined): Agreement {
  const x = (a ?? []).map(norm).filter(Boolean);
  const y = (b ?? []).map(norm).filter(Boolean);
  if (!x.length || !y.length) return 'unknown';
  return x.some((p) => y.some((q) => p.includes(q) || q.includes(p))) ? 'same' : 'different';
}

/** The words of a subject key, in Latin letters, without the company-form words ("Co., Ltd."). */
const keyWords = (k: string) =>
  ` ${k
    .toLowerCase()
    .replace(/\b(?:co|ltd|inc|corp|corporation|company|limited|plc|llc)\b/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join(' ')} `;

/** Subject keys agree when a key is another's, or its words are whole words of it ("Garam Robotics" in "Garam Robotics Company", not "AI" in "Rail"). */
function keysAgree(a: string[] | undefined, b: string[] | undefined): Agreement {
  const x = (a ?? []).map(keyWords).filter((k) => k.trim());
  const y = (b ?? []).map(keyWords).filter((k) => k.trim());
  if (!x.length || !y.length) return 'unknown';
  return x.some((p) => y.some((q) => p.includes(q) || q.includes(p))) ? 'same' : 'different';
}

/** The date an edition's content stands at, for ordering two of them. */
function dateOf(f: EditionFacts): string | null {
  return (
    f.profile?.dates.as_of?.value ??
    f.issued ??
    f.profile?.dates.issued?.value ??
    f.effective ??
    f.profile?.dates.effective?.value ??
    null
  );
}

/** Whether a statement's target names this edition: its title, its issuing number, its report number or its series. */
export function statementNames(target: string, f: EditionFacts): boolean {
  const names = [
    f.title,
    f.header.rule_no,
    f.profile?.identifiers.rule_number?.value,
    f.profile?.identifiers.report_id?.value,
  ].filter((x): x is string => !!x && norm(x).length >= 3);
  return names.some((n) => writtenIn(n, [target], 0.9) || writtenIn(target, [n], 0.9));
}

export function signalsBetween(a: EditionFacts, b: EditionFacts): Signals {
  const theirs = new Map(b.passages.map((p) => [p.hash, p.tokens]));
  const mine = new Map(a.passages.map((p) => [p.hash, p.tokens]));
  let shared = 0;
  let sharedTokens = 0;
  for (const [h, t] of mine) {
    if (!theirs.has(h)) continue;
    shared++;
    sharedTokens += t;
  }
  const total = (m: Map<string, number>) => [...m.values()].reduce((n, t) => n + t, 0);
  const pa = a.profile;
  const pb = b.profile;
  const issuerA = a.header.issuer ?? pa?.issuer?.value;
  const issuerB = b.header.issuer ?? pb?.issuer?.value;
  const da = dateOf(a);
  const db = dateOf(b);

  let chain: Signals['statute_chain'] = null;
  const historyA = (a.header.history ?? []).map((h) => normName(h.rule_no));
  const historyB = (b.header.history ?? []).map((h) => normName(h.rule_no));
  const sameRuleType =
    !!a.header.rule_type &&
    a.header.rule_type === b.header.rule_type &&
    namesAgree(a.header.issuer, b.header.issuer) !== 'different';
  if (a.header.origin && a.header.origin === b.header.origin) chain = 'same_origin';
  else if (
    sameRuleType &&
    b.header.rule_no &&
    historyA.includes(normName(b.header.rule_no)) &&
    a.header.rule_no !== b.header.rule_no
  )
    chain = 'this_later';
  else if (
    sameRuleType &&
    a.header.rule_no &&
    historyB.includes(normName(a.header.rule_no)) &&
    a.header.rule_no !== b.header.rule_no
  )
    chain = 'other_later';

  const statements: Signals['statements'] = [
    ...(pa?.stated_relations ?? [])
      .filter((s) => statementNames(s.target, b))
      .map((s) => ({ by: 'this' as const, kind: s.kind, target: s.target, passage: s.passage, segments: s.segments })),
    ...(pb?.stated_relations ?? [])
      .filter((s) => statementNames(s.target, a))
      .map((s) => ({ by: 'other' as const, kind: s.kind, target: s.target, passage: s.passage, segments: s.segments })),
  ];
  const ruleA = a.header.rule_no ?? pa?.identifiers.rule_number?.value;
  const ruleB = b.header.rule_no ?? pb?.identifiers.rule_number?.value;
  const series = namesAgree(pa?.identifiers.series?.value.name, pb?.identifiers.series?.value.name);
  const languages = setsAgree(pa?.languages?.value, pb?.languages?.value);
  const subjectA = pa?.cover_subject?.value;
  const subjectB = pb?.cover_subject?.value;
  const rules = layDownRules(pa) || layDownRules(pb);
  const numberA = pa?.identifiers.series?.value.number;
  const numberB = pb?.identifiers.series?.value.number;

  return {
    sha_equal: a.sha256 === b.sha256,
    shared,
    share_of_this: mine.size ? round(sharedTokens / Math.max(1, total(mine))) : 0,
    share_of_other: theirs.size ? round(sharedTokens / Math.max(1, total(theirs))) : 0,
    same_text: mine.size > 0 && shared === mine.size && shared === theirs.size,
    title_similarity: round(diceSimilarity(bigrams(a.title), bigrams(b.title))),
    title_equal: normName(a.title) === normName(b.title),
    issuer: namesAgree(issuerA, issuerB),
    authors: setsAgree(pa?.authors?.value, pb?.authors?.value),
    scope: setsAgree(pa?.applies_to?.value.entities, pb?.applies_to?.value.entities),
    subject_keys: keysAgree(pa?.subject_keys?.value, pb?.subject_keys?.value),
    cover_subject: !subjectA || !subjectB || languages !== 'same' ? 'unknown' : namesAgree(subjectA, subjectB),
    kinds: setsAgree(
      pa?.kinds.map((k) => k.value),
      pb?.kinds.map((k) => k.value),
    ),
    languages,
    series,
    installment:
      !numberA || !numberB || rules || series !== 'same'
        ? 'unknown'
        : normName(numberA) === normName(numberB)
          ? 'same'
          : 'different',
    lays_down_rules: rules,
    rule_number_equal: !!ruleA && !!ruleB && normName(ruleA) === normName(ruleB),
    statute_chain: chain,
    same_source_path: !!a.sourcePath && a.sourcePath === b.sourcePath && a.collectionId === b.collectionId,
    later: !da || !db ? 'unknown' : da === db ? 'same' : da > db ? 'this' : 'other',
    statements,
    says_translation: translated(pa) === translated(pb) ? null : translated(pa) ? 'this' : 'other',
  };
}

const round = (x: number) => Math.round(x * 1000) / 1000;
const translated = (p: EditionFacts['profile']) => !!p?.stated_relations.some((r) => r.kind === 'translates');
const layDownRules = (p: EditionFacts['profile']) => !!p?.stance.some((x) => x.kind === 'rules');

/** Latin letters and digits of a subject key, without the company-form words ("Co., Ltd."). */
function keyLetters(k: string): string {
  return k
    .toLowerCase()
    .replace(/\b(?:co|ltd|inc|corp|corporation|company|limited|plc|llc)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Two lists of subject keys with a name spelled nearly alike but not the same ("Qoolon
 * Mobility", "Quillon Mobility"): a name written in another script is spelled in Latin letters
 * by guess. Names the same, or one inside the other, are not counted; terms find those.
 */
export function keysAlike(a: string[], b: string[]): boolean {
  const x = a.map(keyLetters).filter((k) => k.length >= 6);
  const y = b.map(keyLetters).filter((k) => k.length >= 6);
  return x.some((p) =>
    y.some((q) => !p.includes(q) && !q.includes(p) && diceSimilarity(bigrams(p), bigrams(q)) >= 0.65),
  );
}
