/**
 * The lead of a page: what it may repeat of the body, and how it is repaired when its lines fail the check.
 */

import { config } from '../../config.ts';
import { prompts, unlabel } from '../../content/index.ts';
import { chat } from '../../llm/client.ts';
import { errorMessage, log } from '../../util/log.ts';
import { support, withoutQuoteSection } from '../amend.ts';
import type { LineSupport } from '../claims.ts';
import { citedIds, localizeCitations, MARK, numberHaystack, resolveIn, sentencesOf, units } from '../markup.ts';
import { leadSentencesInBody } from '../shape.ts';
import { forLaterCheck } from './calls.ts';
import { opensWithYear } from './dated.ts';
import { yearOfSentence } from './evidence.ts';
import { CITE, hardNumbers, inText, stripMarksKeepLines, tidy, wordsOf } from './lines.ts';
import { rewriteLinks } from './linkables.ts';
import type { DocInfo, Ev } from './types.ts';
import { LEFT_TO_LEAD, verify } from './verify.ts';

/** An amendment mark (markup.ts, MARK), tested without the state a global pattern keeps between calls. */
const MARK_ANY = new RegExp(MARK.source);

/** A line of a list or a table. */
const LISTED = /^\s*(?:[-*+]|\d{1,2}[.)])\s|^\s*\|/;

/**
 * A section folded away at the top leaves its sentence at the opening of the page, right under
 * the lead. Where the lead already says it, from the same passages and with the same numbers,
 * the reader would meet it twice in a row: it is left to the lead. Only the opening (the text
 * above the first heading) is looked at, and nothing the lead does not cite is taken out. Each
 * sentence of a paragraph is judged on its own: one that repeats the lead goes, and the rest of
 * its line stays ("Identity refers to … [@a] The guidelines define … [@b]" keeps the second). A
 * line whose sentences share a citation goes whole or not at all, and so does a list or a table: a
 * chart without the divisions that its lead names had the finance of one under the finance of another.
 * Of a page without headings the opening is its first paragraph.
 */
export function leaveToLead(body: string, lead: string): { body: string; removed: number } {
  const leadCites = new Set(citedIds(lead));
  const leadNumbers = numberHaystack([lead.replace(CITE, ' ')]);
  const repeats = (text: string, cites: string[]) =>
    cites.length > 0 &&
    cites.every((c) => leadCites.has(c)) &&
    support(text, lead) >= LEFT_TO_LEAD &&
    hardNumbers(text).every((n) => inText(n, leadNumbers));
  const ls = body.split('\n');
  const top = ls.findIndex((l) => /^#{2,}\s/.test(l));
  const from = ls.findIndex((l) => l.trim());
  const past = ls.findIndex((l, i) => i > from && !l.trim());
  const listed = (l: string | undefined) => l !== undefined && LISTED.test(l);
  const opening = units(ls.slice(0, top >= 0 ? top : past < 0 ? ls.length : past).join('\n'));
  /** The items of the list or the rows of the table a line is one of. */
  const together = (line: number) => {
    let [a, b] = [line, line];
    while (listed(ls[a - 1])) a--;
    while (listed(ls[b + 1])) b++;
    return opening.filter((u) => u.line >= a && u.line <= b);
  };
  const kept = new Map<number, string>();
  let removed = 0;
  for (const u of opening) {
    const raw = ls[u.line]!;
    if (listed(raw) && !together(u.line).every((x) => repeats(x.text, x.cites))) continue;
    const plain = !listed(raw) && !MARK_ANY.test(raw);
    const sentences = plain ? sentencesOf(raw.trim()) : [];
    // Taken apart only where every sentence cites its own passages: one that leans on the citation after the next
    // would be left without any.
    if (sentences.length > 1 && sentences.every((x) => citedIds(x).length > 0)) {
      const left = sentences.filter((x) => !repeats(x, citedIds(x)));
      if (left.length === sentences.length) continue;
      removed += sentences.length - left.length;
      kept.set(u.line, left.join(' '));
    } else if (repeats(u.text, u.cites)) {
      removed++;
      kept.set(u.line, '');
    }
  }
  if (!removed) return { body, removed: 0 };
  const out = ls.flatMap((l, i) => (!kept.has(i) ? [l] : kept.get(i) ? [kept.get(i)!] : []));
  return { body: tidy(out.join('\n')), removed };
}

/**
 * Whether a lead repeats the body: one of its sentences stands in the body word for word
 * (compile/shape.ts), it is found whole in one line of the body, or one line of the body is
 * most of it. A reader of such a page meets the same sentence twice, a few lines apart.
 * (Leads too short to say anything are not judged.)
 */
export function leadRepeatsBody(summary: string, body: string): boolean {
  if (leadSentencesInBody(summary, body).length > 0) return true;
  const lead = wordsOf(summary);
  if (lead.length < 12) return false;
  return body.split('\n').some((l) => {
    const line = wordsOf(l);
    return line.length >= 12 && (line.includes(lead) || (lead.includes(line) && line.length >= lead.length * 0.6));
  });
}

/**
 * One attempt at a lead written for the page as a whole, held to what any lead is held to:
 * it cites passages of the page, the verifier finds it supported by them, its figures occur
 * in the sources, and it is not again a line of the body. Null when the attempt does not
 * get there; the caller keeps what it had.
 */
export async function repairLead(
  title: string,
  body: string,
  /** The lead it has and how that opens, where what is wrong with it is that it opens with an old reply (dated.ts, opensWithYear). */
  now: { lead: string; opens: string } | undefined,
  ev: Ev[],
  docs: Map<string, DocInfo>,
  uncitedFigures: (text: string) => string[],
  taskId: string,
): Promise<{ lead: string; support: Map<string, LineSupport> } | null> {
  const numberOf = new Map(ev.map((e, i) => [e.id, i + 1]));
  const shown = localizeCitations(stripMarksKeepLines(withoutQuoteSection(body)).join('\n'), (id) =>
    numberOf.get(id),
  ).slice(0, 24_000);
  try {
    const res = await chat({
      purpose: 'compile.lead',
      taskId,
      system: prompts.lead.system(now?.opens),
      user: prompts.lead.user(title, shown, now && localizeCitations(now.lead, (id) => numberOf.get(id))),
      maxTokens: 600,
      temperature: 0.2,
    });
    let lead: string | null = rewriteLinks(
      resolveIn(unlabel(res.text).replace(/\s+/g, ' '), ev).text,
      [],
      ev.map((e) => e.text),
    ).trim();
    if (!lead || citedIds(lead).length === 0) return null;
    let support = new Map<string, LineSupport>();
    if (config.compile.verify) {
      const cited = new Set(citedIds(lead));
      const v = await verify([], lead, forLaterCheck(ev, docs, cited), docs, new Set(), taskId);
      lead = v.stats.failed ? null : v.summary;
      support = v.support;
    }
    if (!lead || citedIds(lead).length === 0 || uncitedFigures(lead).length > 0 || leadRepeatsBody(lead, body))
      return null;
    if (opensWithYear(lead, title, yearOfSentence(ev, docs))) return null;
    return { lead, support };
  } catch (e) {
    log.warn('lead not repaired', { error: errorMessage(e) });
    return null;
  }
}
