/**
 * What a revision changed, said from the two texts.
 *
 * A history that reads "rewritten" nine times tells a reader nothing. Why a page was written
 * again is known from the queue (describeCause in write.ts); what the writing changed is found
 * here by comparing the page before and after: which sections came, went or were reworded,
 * whether a table or a picture came or went, whether the lead changed. No model is asked.
 */
import { MARK, sections } from './markup.ts';

export interface PageText {
  summary: string | null;
  body: string | null;
}

export interface Change {
  /** Section headings, in the order they stand in the page they are in. */
  added: string[];
  removed: string[];
  /** Sections under the same heading whose words differ. */
  reworded: string[];
  /** Sections whose words stand and whose citations differ. */
  recited: number;
  /** Tables, pictures and passages quoted whole now, less those before. */
  tables: number;
  figures: number;
  quotes: number;
  lead: boolean;
}

const CITE = /\[@[a-z0-9_]+\]/g;
/** A source passage shown whole in the page: a picture, or text quoted to the letter. */
const EMBED = /\{\{원문:([a-z0-9_]+)\}\}/g;
/** A table begins where a row of cells is followed by a rule. */
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** The words of a text: no citations, no amendment marks, spacing evened out. */
const wordsOf = (text: string) => text.replace(MARK, '').replace(CITE, '').replace(/\s+/g, ' ').trim();
const citesOf = (text: string) =>
  [...text.matchAll(CITE)]
    .map((m) => m[0])
    .sort()
    .join();
const tablesIn = (text: string) => text.split('\n').filter((l) => TABLE_RULE.test(l) && l.includes('-')).length;
const embedsIn = (text: string, isFigure: (id: string) => boolean) => {
  const ids = [...text.matchAll(EMBED)].map((m) => m[1]!);
  const figures = ids.filter(isFigure).length;
  return { figures, quotes: ids.length - figures };
};

/** Compare two revisions of a page. `isFigure` says which embedded passages are pictures. */
export function changeBetween(
  before: PageText,
  after: PageText,
  isFigure: (segmentId: string) => boolean = () => false,
): Change {
  const embedsWas = embedsIn(before.body ?? '', isFigure);
  const embedsNow = embedsIn(after.body ?? '', isFigure);
  // A heading is named by its words, without a citation written into it.
  const named = (body: string | null) => sections(body ?? '').map((s) => ({ ...s, heading: wordsOf(s.heading) }));
  const was = named(before.body);
  const now = named(after.body);
  const wasBy = new Map(was.map((s) => [s.heading, s.text]));
  const nowBy = new Map(now.map((s) => [s.heading, s.text]));
  const reworded: string[] = [];
  let recited = 0;
  for (const s of now) {
    const old = wasBy.get(s.heading);
    if (old === undefined) continue;
    if (wordsOf(old) !== wordsOf(s.text)) reworded.push(s.heading);
    else if (citesOf(old) !== citesOf(s.text)) recited++;
  }
  return {
    added: now.filter((s) => s.heading && !wasBy.has(s.heading)).map((s) => s.heading),
    removed: was.filter((s) => s.heading && !nowBy.has(s.heading)).map((s) => s.heading),
    reworded,
    recited,
    tables: tablesIn(after.body ?? '') - tablesIn(before.body ?? ''),
    figures: embedsNow.figures - embedsWas.figures,
    quotes: embedsNow.quotes - embedsWas.quotes,
    lead: wordsOf(before.summary ?? '') !== wordsOf(after.summary ?? ''),
  };
}
