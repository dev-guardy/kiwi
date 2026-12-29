/**
 * What the model is shown of a document to say what it is (ingest/profile.ts).
 *
 * The whole document when it is short. A long one is never cut to its first pages: what a
 * document is, who it applies to and when it takes effect is as often said at the end (an
 * addendum's commencement date, a report's disclosures) or in the middle (a scope article, an
 * annex) as on the first page. So the model gets
 *
 *   - the cover: the lines of the first pages with how large each is printed;
 *   - the outline: every passage by number, label, page and first words, a table by its header
 *     row (sampled evenly when there are very many passages);
 *   - the text of the opening passages, of the closing ones, and of passages spread evenly
 *     between them, each cut to a share of the budget.
 *
 * Passages are numbered from 1 in the order of the edition (ordinal + 1); the model cites them.
 */

import { words } from '../content/index.ts';
import { estimateTokens, truncate } from '../util/text.ts';
import type { CoverLine } from './cover.ts';

export interface ProfileSegment {
  ordinal: number;
  kind: string;
  label: string;
  path: string[];
  text: string;
  tokens: number;
  page_start?: number | null;
  page_end?: number | null;
}

export interface Reading {
  cover: string;
  outline: string;
  excerpts: string;
  /** The passages whose text is shown, as ordinals. */
  shown: number[];
}

/** Below this a document is shown whole. */
const WHOLE_TOKENS = 7000;
const OPENING_TOKENS = 2600;
const CLOSING_TOKENS = 900;
const SPREAD_TOKENS = 2600;
const SPREAD_PIECE_TOKENS = 260;
/** The outline names every passage up to this many; beyond it, a sample spread evenly with the first and last ones. */
const OUTLINE_MAX = 220;

const pages = (s: ProfileSegment) =>
  s.page_start
    ? s.page_end && s.page_end !== s.page_start
      ? ` · p.${s.page_start}-${s.page_end}`
      : ` · p.${s.page_start}`
    : '';
const firstWords = (text: string, n = 90) =>
  truncate(text.split('\n').find((l) => l.trim() && !l.startsWith('| ')) ?? '', n);
const tableHead = (text: string) => text.split('\n').find((l) => l.startsWith('| '));

/** The passage a line of the cover belongs to: the first whose text holds it. */
function coverNumbers(cover: CoverLine[], segments: ProfileSegment[]): Array<number | undefined> {
  const squash = (s: string) => s.replace(/\s+/g, '');
  const early = segments.slice(0, 12).map((s) => ({ n: s.ordinal + 1, text: squash(s.text) }));
  return cover.map((l) => early.find((s) => s.text.includes(squash(l.text)))?.n);
}

function spreadEvenly<T>(items: T[], n: number): T[] {
  if (items.length <= n) return items;
  return Array.from({ length: n }, (_, i) => items[Math.round((i * (items.length - 1)) / Math.max(1, n - 1))]!);
}

/** The name of a passage as the model is shown it: "Part 2" is what the wiki calls one its source gave no name. */
export const nameOf = (s: Pick<ProfileSegment, 'label'>): string =>
  s.label === words.segment.body(Number(/\d+/.exec(s.label)?.[0])) ? '' : s.label;

export function readingOf(segments: ProfileSegment[], cover: CoverLine[]): Reading {
  const numbers = coverNumbers(cover, segments);
  const coverText = cover
    .map(
      (l, i) =>
        `${numbers[i] ? `[${numbers[i]}]` : '[-]'}${l.page ? ` p.${l.page}` : ''}${l.scale && l.scale >= 1.2 ? ` ×${l.scale}` : ''}${l.heading ? ` h${l.heading}` : ''} ${l.text}`,
    )
    .join('\n');

  const listed =
    segments.length <= OUTLINE_MAX
      ? segments
      : [
          ...new Set([
            ...segments.slice(0, 40),
            ...spreadEvenly(segments.slice(40, -20), OUTLINE_MAX - 60),
            ...segments.slice(-20),
          ]),
        ];
  const outline = listed
    .map((s) => {
      const head = tableHead(s.text);
      const path = s.path.length ? ` (${s.path.slice(-2).join(' > ')})` : '';
      return `[${s.ordinal + 1}] ${nameOf(s)}${path}${pages(s)} — ${firstWords(s.text)}${head ? ` ‖ ${truncate(head, 120)}` : ''}`;
    })
    .join('\n');

  const total = segments.reduce((n, s) => n + s.tokens, 0);
  let chosen: Array<{ s: ProfileSegment; max: number }>;
  if (total <= WHOLE_TOKENS) chosen = segments.map((s) => ({ s, max: s.tokens }));
  else {
    const take = (from: ProfileSegment[], budget: number, piece = Infinity) => {
      const out: Array<{ s: ProfileSegment; max: number }> = [];
      let used = 0;
      for (const s of from) {
        if (used >= budget) break;
        const max = Math.min(s.tokens, piece, budget - used);
        out.push({ s, max });
        used += max;
      }
      return out;
    };
    const opening = take(segments, OPENING_TOKENS);
    const closing = take([...segments].reverse(), CLOSING_TOKENS).reverse();
    const taken = new Set([...opening, ...closing].map((c) => c.s.ordinal));
    const middle = segments.filter((s) => !taken.has(s.ordinal) && s.text.trim());
    const spread = take(
      spreadEvenly(middle, Math.ceil(SPREAD_TOKENS / SPREAD_PIECE_TOKENS)),
      SPREAD_TOKENS,
      SPREAD_PIECE_TOKENS,
    );
    chosen = [...opening, ...spread, ...closing].sort((a, b) => a.s.ordinal - b.s.ordinal);
  }
  const excerpts = chosen
    .map(({ s, max }) => {
      const text = s.tokens <= max ? s.text : cutToTokens(s.text, max);
      return `[${s.ordinal + 1}] ${nameOf(s)}${pages(s)}\n${text}`;
    })
    .join('\n\n');
  return { cover: coverText, outline, excerpts, shown: chosen.map((c) => c.s.ordinal) };
}

/** The first lines of a text up to about `max` tokens, a table cut after whole rows. */
function cutToTokens(text: string, max: number): string {
  const out: string[] = [];
  let used = 0;
  for (const line of text.split('\n')) {
    const t = estimateTokens(line);
    if (used + t > max) {
      if (!out.length) out.push(truncate(line, Math.max(40, max * 3)));
      break;
    }
    out.push(line);
    used += t;
  }
  return `${out.join('\n')}\n…`;
}
