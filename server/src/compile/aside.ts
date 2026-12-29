/**
 * Confirming which passages are about a document itself.
 *
 * A passage about the document rather than its subject (a cover, a table of contents, a disclaimer, contacts,
 * publication details) is written on no page and counted in no measure of what the pages carry. That is right
 * for a cover and costly when it is wrong, and the first reading gets it wrong in two ways. It names a
 * passage for what part of it is: a paragraph of findings that ends with the printer's address, the last
 * table of a report with the colophon under it. And it takes formal content for form: the parties, claims and
 * order of a judgment, the abstract of a paper, an annex of the statutes relied on. Measured on 64 documents of
 * a public Korean set: of 372 passages marked so, a seventh of all the text with something to say, the sample
 * read held the claims of a judgment, the introduction of a paper and 1,800 tokens of statutes.
 *
 * So the mark is a claim, and it stands only when a second reading of the passage alone, whole, can say which of a few
 * kinds of thing it is (a cover, a list of contents, a notice: prompts.aside). Asked instead whether every line was
 * about the document, a small model said so of a bill, of a note that opened with its other names, of the minutes of
 * a council and of a whole conversation; asked what each was, it called them content, every one. In doubt it does not
 * stand: a cover carried onto a page costs a line, and content left off costs the content. A passage too long to show whole is never
 * taken for one. When the check cannot be made, nothing is confirmed and it is made again later.
 *
 * Nor does it stand where it would leave a document with less than half of its text: no document is mostly about
 * itself. The minutes of a board, one passage with the date and those present at its head, were called a record, and
 * the overview, which owes such a passage no more than a mention, told one of five items on the agenda.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { figureForReader } from '../segment/segmenter.ts';
import { errorMessage, log } from '../util/log.ts';

/** The instructions the marks are confirmed under: a memo confirmed under others is confirmed again (memo.ts). */
export const ASIDE_VERSION = '3';

/** A passage longer than this is not shown whole, and so is not taken to be about the document itself. */
export const ASIDE_SHOWN_CHARS = 6000;
/** Passages put to one request, by their length together. */
const BATCH_CHARS = 24_000;

/** What a passage about the document itself is, as the check names it (prompts.aside); "content", or anything else, is none. */
const KINDS = new Set(['cover', 'contents', 'references', 'notice', 'names', 'history', 'navigation']);

const Reply = z.object({
  passages: z.array(z.object({ n: z.number().int(), holds: z.string().catch(''), kind: z.string().catch('') })),
});

export interface AsideCandidate {
  id: string;
  label: string;
  text: string;
}

/** The candidates in requests of a length a model reads with care. Pure. */
export function asideBatches(candidates: AsideCandidate[], most = BATCH_CHARS): AsideCandidate[][] {
  const out: AsideCandidate[][] = [];
  let cur: AsideCandidate[] = [];
  let chars = 0;
  for (const c of candidates) {
    if (cur.length && chars + c.text.length > most) {
      out.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(c);
    chars += c.text.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** An entry of a list of notes with the way back to where it was cited: "12) ↑ …", "3) 1 2 3 …", "… ↩". */
const NOTE = /^(?:\d+\)|[-•*])\s*(?:[↑^]|\d{1,2}(?:\s\d{1,2})+\s|\d+\.\d+\s)|↩\S*$/;
/** An entry of a list of works cited, by its tag and the year in it: "[12] Kevin Clark, … 2018. Semi-supervised …". */
const WORK = /^\[\w[\w+ .-]{0,20}\]\s.*(?<!\d)(?:1[89]|20)\d{2}(?!\d)/;

/**
 * Whether a passage is a list of the works its document cites, by what its lines begin with, in whatever language: such
 * a list is on no page. Left to the readings, the marks covered some of the pieces a long list is cut into and not
 * others, and an overview written from the rest set out thirty-two footnotes one by one. Pure.
 */
export function listsWorks(text: string): boolean {
  const lines = text.split('\n').filter((l) => l.trim().length > 20);
  const entries = lines.filter((l) => NOTE.test(l.trim()) || WORK.test(l.trim()));
  return entries.length >= 2 && entries.length * 2 > lines.length;
}

/** What is left of the marks where they take most of a document: none. `text` is all it says. Pure. */
export function unlessMost(confirmed: Set<string>, text: ReadonlyArray<{ id: string; text: string }>): Set<string> {
  const letters = (of: ReadonlyArray<{ text: string }>) => of.reduce((n, p) => n + p.text.length, 0);
  return letters(text.filter((p) => confirmed.has(p.id))) * 2 > letters(text) ? new Set() : confirmed;
}

/**
 * Of the passages marked as about the document itself, those that are, every line of them. `checked` is false
 * when a request failed: what it would have confirmed is then not confirmed, and the check is owed again.
 */
export async function confirmAside(
  title: string,
  candidates: AsideCandidate[],
  taskId?: string,
): Promise<{ confirmed: Set<string>; checked: boolean }> {
  const confirmed = new Set<string>();
  let checked = true;
  const shown = candidates
    .map((c) => ({ ...c, text: figureForReader(c.text) }))
    .filter((c) => c.text.length <= ASIDE_SHOWN_CHARS);
  for (const batch of asideBatches(shown)) {
    try {
      const reply = await chatJson(
        {
          purpose: 'compile.aside',
          ...(taskId ? { taskId } : {}),
          maxTokens: 200 + batch.length * 120,
          temperature: 0,
          system: prompts.aside.system,
          user: prompts.aside.user(
            title,
            batch.map((c, i) => `${prompts.aside.piece(i + 1, c.label)}\n${c.text}`).join('\n\n'),
          ),
        },
        Reply,
      );
      // A passage the reply leaves out is not confirmed.
      for (const p of reply.passages)
        if (KINDS.has(p.kind.trim().toLowerCase()) && batch[p.n - 1]) confirmed.add(batch[p.n - 1]!.id);
    } catch (e) {
      checked = false;
      log.warn('passages marked as about the document itself were not checked', {
        title,
        passages: batch.length,
        error: errorMessage(e),
      });
    }
  }
  return { confirmed, checked };
}
