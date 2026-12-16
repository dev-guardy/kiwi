import { shortHash } from '../util/ids.ts';
import { isTombstone, MARK } from './markup.ts';

/**
 * Lines written by people.
 *
 * A page is otherwise a build artifact: regenerated from its sources, checked line by
 * line, rewritten when the writer changes. A line a person wrote is none of that. It is
 * recorded with the revision (`meta.human`) and the writer treats it as fixed: it is not
 * checked against a citation, not rewritten, not dropped. The record follows the line for
 * as long as the line stands, whoever saves the revisions in between.
 *
 * A line is known by its wording, not by its place or its citations, so it keeps its
 * record when lines above it come and go, when it is renumbered in a list, and when the
 * clause it cites is amended and the citation is pointed at the new text.
 */

export interface HumanLine {
  /** Key of the line's wording (lineKey). */
  h: string;
  /** Name of the person, as it was when they saved. */
  by: string;
  /** The revision in which they wrote it. */
  seq: number;
}

export interface HumanMeta {
  lines: HumanLine[];
  /** Set when a person wrote the lead paragraph. */
  summary?: { by: string; seq: number };
}

/** A line a person wrote whose source has changed since. The line is kept; a reader is told to check it. */
export interface StaleLine {
  h: string;
  /** The clause that changed. */
  label: string;
  kind: 'modified' | 'removed';
  at: string;
}

/** What a revision's meta carries about people's edits. */
export interface HumanRecord {
  human?: HumanMeta;
  human_stale?: StaleLine[];
  /** The sources changed and the page could not be amended line by line; it was left alone. */
  human_hold?: { at: string };
}

const CITE = /\[@[a-z0-9_]+\]/g;

/**
 * The identity of a line: its words. Empty for lines that have none (blank, a table
 * rule, a source shown in place, a struck line), which are never anyone's.
 */
export function lineKey(line: string): string {
  if (isTombstone(line) || /^\s*\{\{원문:[^}]+\}\}\s*$/.test(line) || /^\s*\|?\s*:?-{2,}[\s|:-]*$/.test(line))
    return '';
  const words = line
    .replace(MARK, '')
    .replace(CITE, '')
    .replace(/^\s*(?:[-*+]|\d{1,2}[.)])\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return words ? shortHash(words, 16) : '';
}

export const keysOf = (body: string): Set<string> => new Set(body.split('\n').map(lineKey).filter(Boolean));

/** The record, reduced to the lines that still stand in `body`. Undefined when nothing of it is left. */
export function standing(meta: HumanRecord | null | undefined, body: string | null | undefined): HumanMeta | undefined {
  const human = meta?.human;
  if (!human || !body) return undefined;
  const keys = keysOf(body);
  const lines = human.lines.filter((l) => keys.has(l.h));
  if (lines.length === 0 && !human.summary) return undefined;
  return { lines, ...(human.summary ? { summary: human.summary } : {}) };
}

/**
 * The record after a person saved `next` over `base`: what was theirs or someone's
 * before and still stands, plus every line whose wording is new, in their name.
 * `also` is a second record to keep attributions from (the revision being restored).
 */
export function attribute(
  base: { body: string; summary: string; meta: HumanRecord | null | undefined },
  next: { body: string; summary: string },
  by: string,
  seq: number,
  also?: HumanMeta,
): HumanMeta | undefined {
  const before = keysOf(base.body);
  const known = new Map<string, HumanLine>();
  for (const l of [...(also?.lines ?? []), ...(base.meta?.human?.lines ?? [])]) known.set(l.h, l);
  const lines: HumanLine[] = [];
  const seen = new Set<string>();
  for (const line of next.body.split('\n')) {
    const h = lineKey(line);
    if (!h || seen.has(h)) continue;
    seen.add(h);
    const was = known.get(h);
    if (was && (before.has(h) || also?.lines.some((l) => l.h === h))) lines.push(was);
    else if (!before.has(h)) lines.push({ h, by, seq });
  }
  const summary =
    next.summary.trim() !== base.summary.trim() ? { by, seq } : (base.meta?.human?.summary ?? also?.summary);
  if (lines.length === 0 && !summary) return undefined;
  return { lines, ...(summary ? { summary } : {}) };
}

/** Where each recorded line stands in `body`, for showing who wrote it. */
export function locate(
  human: HumanMeta | undefined,
  stale: StaleLine[] | undefined,
  body: string,
): Array<{ line: number; by: string; seq: number; stale: boolean }> {
  if (!human?.lines.length) return [];
  const byKey = new Map(human.lines.map((l) => [l.h, l]));
  const staleKeys = new Set((stale ?? []).map((s) => s.h));
  const out: Array<{ line: number; by: string; seq: number; stale: boolean }> = [];
  body.split('\n').forEach((text, line) => {
    const h = lineKey(text);
    const hit = h ? byKey.get(h) : undefined;
    if (hit) out.push({ line, by: hit.by, seq: hit.seq, stale: staleKeys.has(h) });
  });
  return out;
}

/** Stale notes that still apply: the line stands and is still a person's. */
export function standingStale(stale: StaleLine[] | undefined, human: HumanMeta | undefined): StaleLine[] {
  const keys = new Set((human?.lines ?? []).map((l) => l.h));
  return (stale ?? []).filter((s) => keys.has(s.h));
}
