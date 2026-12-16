/**
 * How two sources stand to each other, decided from the signals of relation-signals.ts and,
 * where those do not settle it, from a model's reading (ingest/relate.ts).
 *
 * The rules settle only what the material itself establishes: the same file, the same text, a
 * statute whose own amendment history names the other, a document that says it corrects or
 * replaces the other, or two documents with the same title and issuer that share most of
 * their text. Nothing else is settled without a model, and a model's verdict is taken as
 * confirmed only when it is confident and no signal contradicts it. A title alone never
 * settles anything: "2026년 업무계획" or "GR로보틱스 (900340)" is the title of many unrelated
 * documents.
 *
 * Whatever is not confirmed is kept as uncertain, with what was seen, for a person to decide.
 */
import type { Signals } from './relation-signals.ts';

export const RELATION_KINDS = [
  'duplicate',
  'revision_of',
  'series_next',
  'same_subject',
  'corrects',
  'retracts',
  'supersedes',
  'translation_of',
] as const;
export type RelationKind = (typeof RELATION_KINDS)[number];
export type RelationStatus = 'confirmed' | 'uncertain' | 'rejected';

/** Below this a model's verdict is kept as uncertain, whatever the signals say. */
export const MODEL_CONFIDENT = 0.8;
/**
 * Below this a model's "same subject" is not kept at all: a guess that two sources are about one
 * thing (two rules of one ministry, two notes of one broker) asks a person's time and decides nothing.
 */
export const SAME_SUBJECT_FLOOR = 0.7;

/** Relations that point one way. For the others which side is "from" means nothing. */
export const DIRECTED: ReadonlySet<RelationKind> = new Set([
  'revision_of',
  'series_next',
  'corrects',
  'retracts',
  'supersedes',
  'translation_of',
]);

/** A model's reading of one pair, as kept in relation_judgements. */
export interface Verdict {
  relation: RelationKind | 'none';
  /** The side the relation is said of: the later edition, the next in the series, the correcting one, the translation. */
  from: 'this' | 'other' | null;
  confidence: number;
  reasons: string;
  evidence: Array<{ doc: 'this' | 'other'; segment: number }>;
  /** The model's answer could not be read: the relation is what the signals point to, for a person to decide. Never kept. */
  unread?: true;
}

export interface Decision {
  kind: RelationKind;
  status: RelationStatus;
  /** Which side the relation is said of (see Verdict.from); null for duplicate and same_subject. */
  from: 'this' | 'other' | null;
  confidence: number;
  by: 'rule' | 'model';
  /** What decided it, in a few words, kept with the evidence. */
  rule: string;
}

/** The later of the two by the dates on record, as a side; null when not known. */
const laterSide = (s: Signals): 'this' | 'other' | null => (s.later === 'this' || s.later === 'other' ? s.later : null);

/** No signal speaks against the two being one document issued again: two numbers of a series are two documents. */
function nothingAgainstOneDocument(s: Signals): boolean {
  return (
    s.issuer !== 'different' && s.scope !== 'different' && s.languages !== 'different' && s.installment !== 'different'
  );
}

/**
 * What the signals settle on their own, or undefined when they do not. The order is the
 * order of strength: the same bytes, the same text, the document's own record, the document's
 * own statement, then shared text.
 */
export function decideBySignals(s: Signals): Decision | undefined {
  const rule = (kind: RelationKind, from: Decision['from'], why: string): Decision => ({
    kind,
    status: 'confirmed',
    from,
    confidence: 1,
    by: 'rule',
    rule: why,
  });

  if (s.sha_equal) return rule('duplicate', null, 'same file');
  if (s.same_text) return rule('duplicate', null, 'same text');

  // A statute's title block lists the issuing numbers it was amended by: its own record of its editions.
  if (s.statute_chain === 'this_later') return rule('revision_of', 'this', 'amendment history names the other');
  if (s.statute_chain === 'other_later') return rule('revision_of', 'other', 'amendment history names this one');
  if (s.statute_chain === 'same_origin') return rule('revision_of', laterSide(s) ?? 'this', 'same enactment');

  // What a document says of another, in a passage the profile quotes and the check found written.
  // A correction or a withdrawal says what it is. "Replaces" does not settle it: a note that
  // replaces the forecasts of the one before is the next in its series, and a district's rules
  // that take precedence over the city's regulation within the district stand beside it. A
  // statement of replacing is weighed by the model with both documents in view.
  for (const st of s.statements) {
    if (st.kind === 'corrects' || st.kind === 'retracts') return rule(st.kind, st.by, `stated: ${st.kind}`);
    if (st.kind === 'translates' && s.languages === 'different')
      return rule('translation_of', st.by, 'stated: translation');
  }

  // Most of the text the same, from the same issuer for the same scope: an edition with a few
  // passages changed. Shared text alone is not enough when the issuer differs: one ministry's
  // directive often repeats another's rule word for word.
  const mostly = Math.min(s.share_of_this, s.share_of_other) >= 0.6 && s.shared >= 3;
  if (mostly && nothingAgainstOneDocument(s))
    return rule('revision_of', laterSide(s) ?? 'this', 'mostly the same text');

  // The same title and a good part of the text: an amended regulation keeps its title and most
  // of its articles. A title shared without text is left to the model.
  const shareable = Math.min(s.share_of_this, s.share_of_other) >= 0.3 && s.shared >= 2;
  if (s.title_equal && shareable && nothingAgainstOneDocument(s))
    return rule('revision_of', laterSide(s) ?? 'this', 'same title and shared text');

  // Taken in from the same place (a path in the watched folder, a web page's address) with the
  // same title or some text in common: the file saved again, the page changed. A place alone is
  // not enough: a name like "draft.docx" or a "latest" page is reused for other documents.
  if (s.same_source_path && (s.title_equal || s.shared >= 2) && nothingAgainstOneDocument(s))
    return rule('revision_of', laterSide(s) ?? 'this', 'same place and shared text or title');

  return undefined;
}

/**
 * Whether a pair is worth asking a model about: something suggests a relation, and the rules
 * did not settle it. `suggested`: how the pair was found is itself a reason (a translation that
 * says it is one, and a source of its date in another language).
 */
export function worthAsking(s: Signals, suggested = false): boolean {
  return (
    s.shared >= 2 ||
    s.title_similarity >= 0.5 ||
    s.statements.length > 0 ||
    s.rule_number_equal ||
    s.same_source_path ||
    s.series === 'same' ||
    (s.cover_subject !== 'different' &&
      (s.cover_subject === 'same' || s.scope === 'same' || s.subject_keys === 'same') &&
      s.kinds !== 'different') ||
    suggested
  );
}

/**
 * A model's verdict, checked against the signals. Confirmed only when the model is confident
 * and the signals agree; otherwise kept as uncertain. 'none' gives no relation.
 */
export function acceptVerdict(v: Verdict, s: Signals): Decision | undefined {
  if (v.relation === 'none') return undefined;
  const from = DIRECTED.has(v.relation) ? (v.from ?? null) : null;
  const decision = (status: RelationStatus, why: string): Decision => ({
    kind: v.relation as RelationKind,
    status,
    from,
    confidence: v.confidence,
    by: 'model',
    rule: why,
  });
  if (v.unread) return decision('uncertain', 'model answer unreadable');
  // Nor when each cover prints its one subject and the two differ: two companies a note mentions together are two subjects.
  if (v.relation === 'same_subject' && (v.confidence < SAME_SUBJECT_FLOOR || s.cover_subject === 'different'))
    return undefined;
  if (v.confidence < MODEL_CONFIDENT) return decision('uncertain', 'model unsure');
  if (DIRECTED.has(v.relation) && !from) return decision('uncertain', 'direction not given');
  // The next installment of a series, from the same issuer, the later one.
  const next = (why: string): Decision => {
    const d = (status: RelationStatus, rule: string): Decision => ({ ...decision(status, rule), kind: 'series_next' });
    if (s.issuer !== 'same') return d('uncertain', 'issuer not shown to be the same');
    // One broker's notes on two industries are not one series because both are "outlooks".
    if (
      s.cover_subject === 'different' ||
      (s.series !== 'same' && s.scope !== 'same' && s.subject_keys !== 'same' && s.cover_subject !== 'same')
    )
      return d('uncertain', 'subject not shown to be the same');
    if (laterSide(s) !== from) return d('uncertain', 'dates do not say which is next');
    return d('confirmed', why);
  };

  switch (v.relation) {
    case 'revision_of': {
      // Two numbers of a series are two installments, not two editions of one document.
      if (s.installment === 'different') return next('model; two numbers of a series: the next, not an edition');
      // Another edition of one document: the same issuer, the same scope, and something the
      // two have in common beyond a title (text, a number, a series), and the later one is the
      // one said to revise when the dates say which is later.
      if (!nothingAgainstOneDocument(s)) return decision('uncertain', 'signals disagree');
      const common = s.shared >= 2 || s.rule_number_equal || s.series === 'same';
      if (!common) return decision('uncertain', 'nothing in common but the title');
      if (laterSide(s) && laterSide(s) !== from) return decision('uncertain', 'dates point the other way');
      return decision('confirmed', 'model, signals agree');
    }
    case 'series_next':
      return next('model, signals agree');
    case 'duplicate':
      return Math.min(s.share_of_this, s.share_of_other) >= 0.9
        ? decision('confirmed', 'model, text the same')
        : decision('uncertain', 'text differs');
    case 'corrects':
    case 'retracts':
    case 'supersedes':
      // A later note that replaces views (forecasts, a rating), not rules, is the next of its
      // series: the earlier one still says what it said, as of its date. Only what lays down rules
      // is replaced, and stops applying.
      if (v.relation === 'supersedes' && !s.lays_down_rules)
        return next('model; a later note replacing views: the next, not a replacement');
      // Only a document's own statement makes it correct, retract or replace another. A claim no
      // statement naming the other supports is not kept, not even as uncertain: the statement the
      // model read is about another document (a notice correcting issue 1, compared with issue 2).
      return s.statements.some((st) => st.kind === v.relation && st.by === from)
        ? decision('confirmed', 'model, stated')
        : undefined;
    case 'translation_of':
      // Two sources in one language are no translation of each other: the model answered for another pair.
      if (s.languages === 'same') return undefined;
      if (s.languages !== 'different') return decision('uncertain', 'languages not shown to differ');
      // A translation is not dated before its original (the model mixed up pairs, or the sides).
      if (laterSide(s) && laterSide(s) !== (s.says_translation ?? from))
        return decision('uncertain', 'the translation would be dated before its original');
      // The one that says it is a translation is the translation, whichever side the model named.
      if (s.says_translation && s.says_translation !== from)
        return {
          ...decision('confirmed', 'model, languages differ; the translation is the one that says so'),
          from: s.says_translation,
        };
      return decision('confirmed', 'model, languages differ');
    case 'same_subject':
      return s.cover_subject === 'same' || s.scope === 'same' || s.subject_keys === 'same' || s.series === 'same'
        ? decision('confirmed', 'model, same subject named')
        : decision('uncertain', 'subject not shown to be the same');
  }
}

/**
 * The relation the signals point to, when a model was asked and its answer could not be read:
 * recorded as uncertain, so a person sees the pair, never as decided. Undefined when the signals
 * point nowhere.
 */
export function guessKind(s: Signals): { kind: RelationKind; from: Verdict['from'] } | undefined {
  const stated: Partial<Record<string, RelationKind>> = {
    corrects: 'corrects',
    retracts: 'retracts',
    supersedes: 'supersedes',
    translates: 'translation_of',
    amends: 'revision_of',
    part_of_series: 'series_next',
  };
  const st = s.statements.find((x) => stated[x.kind]);
  if (st) return { kind: stated[st.kind]!, from: st.by };
  const later = laterSide(s);
  // Which side is the translation the dates do not say.
  if (
    s.languages === 'different' &&
    (s.says_translation || s.scope === 'same' || s.title_similarity >= 0.5 || s.shared > 0)
  )
    return { kind: 'translation_of', from: s.says_translation };
  if ((s.shared >= 2 || s.rule_number_equal || s.same_source_path) && s.installment !== 'different')
    return { kind: 'revision_of', from: later };
  if (s.series === 'same') return { kind: 'series_next', from: later };
  if (
    s.cover_subject !== 'different' &&
    (s.cover_subject === 'same' || s.scope === 'same' || s.subject_keys === 'same' || s.title_similarity >= 0.5)
  )
    return { kind: 'same_subject', from: null };
  return undefined;
}

/** Whether a decision makes the new file another edition of the document it was compared with. */
export function joinsDocument(d: Decision | undefined): boolean {
  return !!d && d.status === 'confirmed' && (d.kind === 'revision_of' || d.kind === 'duplicate');
}
