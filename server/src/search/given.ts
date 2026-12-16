/**
 * Which of the passages found for a question are given to whoever answers it.
 *
 * The passages come best first, and the reader reads from the top until its context is full, so
 * every place taken by something already said is a place lost to something that was not. Two things
 * are left out, and one is never:
 *
 * - A section of a page, when every passage it was written from is already given above it. The
 *   passages say it themselves, in the source's own words, and the room goes to a place not yet
 *   covered. A section that draws on anything not given stays: that is what a page adds (what
 *   several places or several documents say, put together). Measured (docs/COMPARISON.md), leaving
 *   these out raised the answers that need two documents by ten points and those that need two
 *   places of one by four; leaving the passages out instead, and keeping the sections that cite
 *   them, lost the exact figures and twenty points on the former. A long passage given by one of
 *   its parts is not given: the section may rest on another part of it.
 * - A passage whose words are nearly all in the passages above it (search/said.ts): a clause, the
 *   section that restates it and the overview that copies the section are one thing said three
 *   times.
 * - A passage the last amendment changed is given all the same. It comes with what it read before
 *   (segment/amended.ts), which a page that restates it as it stands does not say. Left out as a
 *   repeat, a question about what an amendment changed was answered from a page's word on the
 *   amendment alone, with the clause and its earlier wording one place below what was read.
 *
 * And a section written from one passage that was found as well, below it, is given as that passage, in its
 * place (`folded`): it says what the passage says, and the reader got both. An overview of a
 * news article and the article's passage stood side by side in 29% of what was given for questions that
 * need several articles, and what was given held 3.1 articles where plain search gave 4.1; the passage
 * is the source's own words, and the room the section took goes to another source.
 *
 * Pure.
 */

/**
 * A section written from at most this many passages, all found as well, is given as those passages. One: a
 * section that says what one passage says is that passage in other words, and about as long. Two passages given
 * for a section that puts them together take twice its room, and the room is what folding is for.
 */
export const FOLD_MOST = 1;

/**
 * The passages found, with each section written from at most FOLD_MOST passages that are found as well
 * (whole, not by one of their parts) replaced by those passages, in the section's place. A section that
 * draws on a passage not found, or on more, stays: what it puts together is what a page adds.
 */
export function folded<T>(inOrder: T[], of: (x: T) => Offered): T[] {
  const at = new Map<string, number>();
  inOrder.forEach((x, i) => {
    const o = of(x);
    if (o.segment && !o.part && !at.has(o.segment)) at.set(o.segment, i);
  });
  const moved = new Set<number>();
  const out: T[] = [];
  inOrder.forEach((x, i) => {
    if (moved.has(i)) return;
    const o = of(x);
    const own = !o.segment && o.cites.length > 0 && o.cites.length <= FOLD_MOST ? o.cites.map((id) => at.get(id)) : [];
    if (own.length && own.every((k) => k !== undefined)) {
      // Those below come up to the section's place, in the order they were found; one above is given already.
      for (const k of [...(own as number[])].sort((a, b) => a - b))
        if (k > i && !moved.has(k)) {
          out.push(inOrder[k]!);
          moved.add(k);
        }
      return;
    }
    out.push(x);
  });
  return out;
}

import { Said } from './said.ts';
import { TURN_FLOOR } from './turns.ts';

/** What the rule needs to know of a passage. */
export interface Offered {
  /** A passage of a source: its id. Absent for a section of a page. */
  segment?: string;
  /** Offered as one part of a long passage (search/parts.ts). */
  part: boolean;
  text: string;
  /** For a section of a page: the passages it was written from, as each stands now. */
  cites: string[];
  /** The last amendment changed it. */
  amended: boolean;
}

/** The passages given of those found, in their order, `most` at most. */
export function given<T>(inOrder: T[], most: number, of: (x: T) => Offered): T[] {
  const whole = new Set<string>();
  const said = new Said();
  const out: T[] = [];
  for (const x of folded(inOrder, of)) {
    if (out.length >= most) break;
    const o = of(x);
    if (!o.segment && o.cites.length > 0 && o.cites.every((id) => whole.has(id))) continue;
    if (!(o.segment && o.amended) && said.repeats(o.text)) continue;
    said.add(o.text);
    if (o.segment && !o.part) whole.add(o.segment);
    out.push(x);
  }
  return out;
}

/** How far under the best passage the cross-encoder may put an overview's lead for a question still to be about the whole source (both from 0 to 1). */
export const WHOLE_WITHIN = 0.1;

/**
 * Whether the cross-encoder bears out that a question is about a whole source: it found the source's overview
 * about as good an answer (`lead`) as the best passage of any source (`best`).
 *
 * The model that reads a question says whether it asks about a whole source, and it says so too readily: of
 * "what are this service's main features?", of "what does article 65 mean to do?". A question about a whole
 * source is one its overview answers about as well as any single passage does. Measured (docs/COMPARISON.md):
 * where a source was asked about as a whole, its overview's lead was judged 0.96 or more and never more than
 * 0.04 under the best passage; where one matter in a source was asked about, the lead was judged next to
 * nothing while a passage stood above 0.9. Where the cross-encoder says nothing (none configured, it was late,
 * or its scores are on another scale than 0 to 1), the model's word stands. Pure.
 */
export function wholeBorneOut(lead: number | undefined, best: number | undefined): boolean {
  if (lead === undefined || best === undefined) return true;
  if (lead < 0 || lead > 1 || best < 0 || best > 1) return true;
  return lead >= best - WHOLE_WITHIN;
}

/**
 * The passages of the source a question names, before the others: a search made for what one source says is answered
 * from that source.
 *
 * "What does this firm's report of that date put the profit at?" has one right passage and nine that read
 * the same: the other firms' tables of the same company's same year. The cross-encoder gives all ten 0.997 or
 * more, and which stands first among them is chance. And a question that sets one paper's article beside another's
 * ("does the Verge suggest this, while TechCrunch's articles imply that?") asks about the articles it names, which
 * may read as less of an answer to the search than another paper's on the same matter: 0.43 for the passage of the
 * paper asked about, 0.85 for another paper's, measured on MultiHop-RAG, where only the passages within 0.1 of the
 * best went first and the paper asked about was left out of what the assistant read. Whoever answers reads from the
 * top: every passage of the named source goes first, in the order it was judged, but one beside the point, judged
 * under the share of the best a list holds badly (search/turns.ts, TURN_FLOOR), which stays where it was judged. A
 * question whose source nobody named, or whose passages nobody judged, keeps its order.
 */
export function namedFirst<T>(inOrder: T[], named: (x: T) => boolean, relevance: (x: T) => number | undefined): T[] {
  const judged = inOrder.flatMap((x) => relevance(x) ?? []);
  const best = judged.length ? Math.max(...judged) : undefined;
  if (best === undefined || best < 0 || best > 1) return inOrder;
  const first = new Set(inOrder.filter((x) => named(x) && (relevance(x) ?? -1) >= best * TURN_FLOOR.own));
  if (first.size === 0 || first.size === inOrder.length) return inOrder;
  return [...inOrder.filter((x) => first.has(x)), ...inOrder.filter((x) => !first.has(x))];
}
