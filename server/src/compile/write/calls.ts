/**
 * The writer model's call, and what the writer and the verifier of one page are sent.
 */

import { config } from '../../config.ts';
import { prompts } from '../../content/index.ts';
import { chat } from '../../llm/client.ts';
import { errorMessage } from '../../util/log.ts';
import { type ParsedArticle, parseArticle } from '../markup.ts';
import { sharedSystem, sourcesFirst, writerTask } from '../prompts.ts';
import type { Ev, Kind } from './types.ts';

/**
 * What the writer and the verifier of one page are sent. Both open with the same system prompt
 * and the same sources (compile/prompts.ts, sourcesFirst): the page's passages are read once.
 */
export const writerMessage = (kind: Kind, renderedSources: string, parts: string[]): string =>
  sourcesFirst(renderedSources, writerTask(kind), [...parts, prompts.writer.language]);
export const verifierMessage = (renderedSources: string, lines: string): string =>
  sourcesFirst(renderedSources, prompts.verify.task, [prompts.verify.page(lines)]);

export async function callWriter(kind: Kind, user: string, taskId: string): Promise<ParsedArticle> {
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await chat({
      purpose: `compile.write.${kind}`,
      taskId,
      system: sharedSystem(),
      user: attempt === 0 ? user : `${user}\n\n---\n${prompts.writer.retry(lastError)}`,
      maxTokens: config.llm.maxOutputTokens,
      temperature: 0.2,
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
}
