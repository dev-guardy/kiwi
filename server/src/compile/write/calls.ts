/**
 * The writer model's call, and what the writer and the verifier of one page are sent.
 */

import { config } from '../../config.ts';
import { prompts } from '../../content/index.ts';
import { chat, isKept, modelFor } from '../../llm/client.ts';
import { errorMessage } from '../../util/log.ts';
import { type ParsedArticle, parseArticle } from '../markup.ts';
import { sharedSystem, sourcesFirst, sourcesOpening, writerTask } from '../prompts.ts';
import { renderEvidence } from './evidence.ts';
import type { DocInfo, Ev, Kind } from './types.ts';

/**
 * What the writer and the verifier of one page are sent. Both open with the same system prompt
 * and the same sources (compile/prompts.ts, sourcesFirst): the page's passages are read once.
 */
export const writerMessage = (kind: Kind, renderedSources: string, parts: string[]): string =>
  sourcesFirst(renderedSources, writerTask(kind), [...parts, prompts.writer.language]);
export const verifierMessage = (renderedSources: string, lines: string): string =>
  sourcesFirst(renderedSources, prompts.verify.task, [prompts.verify.page(lines)]);

/** The part of both that is the same to the letter: what is read once and ahead of them (llm/ahead.ts). */
export const sharedOpening = (renderedSources: string): string => sourcesOpening(renderedSources);

/** `checks`: the calls that will check the page against the same sources. */
export async function callWriter(
  kind: Kind,
  sources: string,
  parts: string[],
  taskId: string,
  checks = 1,
): Promise<ParsedArticle> {
  const user = writerMessage(kind, sources, parts);
  // A verifier of its own reads the sources for itself: nothing is shared with it.
  const alike = modelFor('write') === modelFor('verify');
  const ahead = { opening: sharedOpening(sources), calls: 1, otherForm: alike ? checks : 0 };
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await chat({
      purpose: `compile.write.${kind}`,
      taskId,
      system: sharedSystem(),
      user: attempt === 0 ? user : `${user}\n\n---\n${prompts.writer.retry(lastError)}`,
      maxTokens: config.llm.maxOutputTokens,
      temperature: 0.2,
      ahead,
    });
    try {
      return parseArticle(res.text);
    } catch (e) {
      lastError = errorMessage(e);
    }
  }
  throw new Error(`writer reply unusable: ${lastError}`);
}

/** What an article has not said yet: whole segments, or single lines of a segment. */
export interface Gap {
  ev: Ev;
  /** Source lines that are not reflected; empty when the whole segment is missing. */
  lines: string[];
  /** Share of the segment's text that the article reflects. */
  covered: number;
  /** It stands for a page of its own (PAGE_GROUP): owed a sentence or two of what it sets out, not all of it. */
  brief?: true;
}

/** What a passage read again costs beside one read for the first time, at the most, where the server keeps it. */
const KEPT_COST = 1 / 3;

/**
 * The passages a later check of a page is shown: those its lines are about, or all of the page's, to the letter as the
 * writer and the first check were shown them, where the server still keeps that and reading it again costs less than
 * reading the few for the first time.
 */
export function forLaterCheck(ev: Ev[], docs: Map<string, DocInfo>, about: ReadonlySet<string>): Ev[] {
  const few = ev.filter((e) => about.has(e.id));
  const size = (of: Ev[]) => of.reduce((n, e) => n + e.shown.length, 0);
  if (few.length === 0 || size(few) < size(ev) * KEPT_COST) return few;
  return isKept('verify', sharedSystem(), sharedOpening(renderEvidence(ev, docs)), true) ? ev : few;
}
