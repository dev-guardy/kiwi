/**
 * The check of every line against the passages it cites, in a model call of its own (the verifier).
 */

import { report } from '../../agents/activity.ts';
import { prompts, unlabel, words } from '../../content/index.ts';
import { chat, readsOnce } from '../../llm/client.ts';
import { isTallyText } from '../../tables/tally.ts';
import { errorMessage, log } from '../../util/log.ts';
import { bigrams, estimateTokens, normName } from '../../util/text.ts';
import {
  brokenAtQuote,
  type ClaimStats,
  countedSupport,
  emptyStats,
  type Held,
  type LineSupport,
  lineAsWritten,
  numbersNote,
  type Quote,
  quoteInParts,
  rowAsWritten,
  rowSupport,
  type Shown,
  tableSupport,
  tally,
  type Verdict,
  validQuotes,
  verdictsIn,
} from '../claims.ts';
import { lineKey } from '../human.ts';
import {
  citationAsWord,
  citedIds,
  localizeCitations,
  marksOf,
  namingCited,
  resolveIn,
  sentencesOf,
  setMark,
  units,
} from '../markup.ts';
import { type CitedPassage, missingFigures } from '../numbers.ts';
import { sharedSystem } from '../prompts.ts';
import { sharedOpening, verifierMessage } from './calls.ts';
import { leadUndated, opensWithYear, type Undated, valuesOfDates, withoutYearBefore, yearsUnsaid } from './dated.ts';
import { mostlyTable, numberSource, PAGE_GROUP, renderEvidence, yearOfSentence } from './evidence.ts';
import { CITE, closedAs, exempt, goneWithTheirList, isTableRow, setCites } from './lines.ts';
import { type Place, placeOf, placeShown } from './place.ts';
import type { DocInfo, Ev } from './types.ts';
import { unitRow } from './unit-rows.ts';

/**
 * The most a verifier's reply to these lines can need: every line given back corrected in full,
 * with a quote about as long as the line, its verdict, kind and reason. A reply cut at this length
 * was not a long list of verdicts but a model repeating itself, and is stopped here rather than at
 * the general limit. (Measured on 1,246 verify calls: 20 ran to 6,000 tokens, taking 39 s each
 * against 5 s, and checked again in halves the same lines needed 300 to 3,800 tokens in all.)
 */
export const VERIFY_REPLY_MAX = 6000;

/**
 * How much of a sentence at the opening of a page the lead must already say for the sentence to
 * be left to the lead (support, compile/amend.ts). Measured on the sentence of a folded "개요"
 * the lead restated: 0.85; the same sentence with one fact more: 0.78.
 */
export const LEFT_TO_LEAD = 0.8;
/** A citation nothing was quoted from stays when it holds this much more of a sentence of its line than the others do. */
const SENTENCE_MORE = 0.3;

export function verifyReplyCap(shown: string[]): number {
  // A verdict is the line again at most (a fix), a quote of up to 150 characters, and its fields.
  // A quote of a table is mostly digits, which cost a token for every two or three characters:
  // measured on a broker's valuation table, a short line's verdict ran past 200 tokens.
  const worst = shown.reduce((n, l) => n + 2 * estimateTokens(l) + 250, 200);
  return Math.min(VERIFY_REPLY_MAX, Math.max(2048, Math.ceil(worst * 1.2)));
}

/**
 * Lines asked about in one call. A check takes as long as its longest reply is to write, and a verdict is about as long
 * as its line: twenty took 18 seconds, half of what writing a page takes. Where the server keeps the passages it has
 * read, more calls of fewer lines cost little and finish together; elsewhere each call reads all the passages again.
 */
const VERIFY_CHUNK = 20;
const VERIFY_CHUNK_KEPT = 8;

export interface VerifyNote {
  verdict: string;
  problem?: string;
  why: string;
  line: string;
}

export interface Verified {
  lines: Array<string | null>;
  summary: string | null;
  stats: ClaimStats;
  notes: VerifyNote[];
  /** What supports each line the verifier passed, re-cited or fixed, by the line's wording as it now stands. */
  support: Map<string, LineSupport>;
  /** Lines taken out for want of a verdict or of a quote that stands in their passages. */
  held: Held[];
  /** Lines, by their place, that no verdict came back for: taken out as unproved, not as untrue. */
  unanswered: Set<number>;
}

/** What is said of a line that code found word for word in its passage. */
const AS_WRITTEN: Verdict = { verdict: 'ok', kind: 'fact', problem: null, quotes: [], cites: [], text: '', why: '' };

/**
 * Check every line against the segments it cites and apply the verdicts (compile/claims.ts).
 * A wrong citation is repaired before a line is given up: most unsupported sentences are
 * supported by a different segment than the one cited. A line stands only with words quoted from
 * a passage it cites, found there by code; a citation nothing was quoted from is taken off.
 */
export async function verify(
  lines: string[],
  summary: string,
  ev: Ev[],
  docs: Map<string, DocInfo>,
  skip: Set<number>,
  taskId: string,
  checkSummary = true,
  /** Where each line stands, for lines that are not the whole of a page. */
  placed?: ReadonlyArray<Place | null>,
): Promise<Verified> {
  const notes: VerifyNote[] = [];
  const held: Held[] = [];
  const support = new Map<string, LineSupport>();
  const unanswered = new Set<number>();
  const numberOf = new Map(ev.map((e, i) => [e.id, i + 1]));
  const byId = new Map(ev.map((e) => [e.id, e]));
  const local = (t: string) => localizeCitations(t, (id) => numberOf.get(id));
  const all = units(lines.join('\n')).filter((u) => !skip.has(u.line));
  const targets = all.filter((u) => u.cites.length > 0 || !exempt(u.text, lines[u.line + 1]));
  const out: Array<string | null> = [...lines];
  let outSummary: string | null = summary;
  const stats = emptyStats();
  stats.checked = targets.length + (checkSummary ? 1 : 0);
  if (targets.length === 0 && !checkSummary)
    return { lines: out, summary: outSummary, stats, notes, support, held, unanswered };
  const evidence = renderEvidence(ev, docs);
  const passage = (n: number): Shown | undefined => {
    const e = ev[n - 1];
    return e && { id: e.id, label: e.label, text: e.text, shown: e.shown };
  };
  const shownAll = ev.flatMap((_, i) => passage(i + 1) ?? []);
  const idsOf = (ns: number[]) => ns.map((n) => ev[n - 1]?.id).filter((x): x is string => !!x);
  // What code says of a line's numbers before the model reads it: the model is not asked to compare digits.
  const docFacts = (id: string) => {
    const d = docs.get(id);
    return d ? [d.title, d.issued ?? '', d.rule_no ?? ''].filter(Boolean) : [];
  };
  const numbersOf = (text: string, ids: string[]) => {
    const cited = ids.flatMap((id) => {
      const e = byId.get(id);
      return e
        ? [{ id, document_id: e.document_id, text: numberSource(e), untrusted: e.untrusted, comma: e.comma }]
        : [];
    });
    const apart = isTableRow(text)
      ? []
      : valuesOfDates(
          text,
          cited.map((p) => ({ text: p.text, issued: docs.get(p.document_id)?.issued ?? null })),
        );
    // And of its citations: one standing as a word of the sentence is to be put right by naming the source in words.
    return [
      numbersNote(text, cited, [...new Set(cited.map((p) => p.document_id))].flatMap(docFacts)),
      apart.length
        ? ` ${prompts.verify.ofDifferentDates(apart.map((v) => `${v.value} (${v.issued})`).join(', '))}`
        : '',
      citationAsWord(text) ? ` ${prompts.verify.citationAsWord}` : '',
    ].join('');
  };

  const saidIn = yearOfSentence(ev, docs);
  // Lines that are not the whole of a page are not looked at: the section they stand in may have said it.
  const undated = placed ? new Map<number, Undated>() : yearsUnsaid(lines, saidIn);
  const whenNote = (u: Undated | undefined) => (u ? ` ${prompts.verify.saidWhen(u.year, u.words)}` : '');

  /** The lead begins with what the subject is, on the word of old passages alone. */
  const firstOfOld = !!saidIn(sentencesOf(summary)[0] ?? '') && !opensWithYear(summary, '', saidIn);

  /** How much of a sentence stands in these passages, by its pairs of letters. */
  const heldBy = (sentence: string, ids: string[]): number => {
    const said = bigrams(normName(sentence.replace(CITE, '')));
    const have = new Set(ids.flatMap((id) => [...bigrams(normName(byId.get(id)?.text ?? '')).keys()]));
    let all = 0;
    let hit = 0;
    for (const [g, n] of said) {
      all += n;
      if (have.has(g)) hit += n;
    }
    return all ? hit / all : 0;
  };

  /** The verifier's quotes found by what they are made of, in the passages it names (claims.ts, quoteInParts). */
  const quotedApart = (v: Verdict, among: Set<string>): Quote[] =>
    v.quotes.flatMap((q) => {
      const p = passage(q.n);
      return (p && among.has(p.id) && quoteInParts(q.quote, p)) || [];
    });
  /**
   * The passages the verifier quoted for a line that cites none of them: a lead written without its citations, a value
   * given to the table beside its own. They are what the line rests on, and it is cited to them.
   */
  const citedAnew = (text: string, v: Verdict): string => {
    const named = new Set(idsOf(v.quotes.map((q) => q.n)));
    const found = validQuotes(v.quotes, named, passage);
    const ids = new Set((found.length ? found : quotedApart(v, named)).map((q) => q.segment_id));
    return ids.size ? setCites(text, [...ids]) : text;
  };

  /** The line with the citations words were quoted from, and those words; null when none was quoted from. */
  const quoted = (text: string, v: Verdict): { text: string; quotes: Quote[] } | null => {
    let cites = citedIds(text);
    let quotes = validQuotes(
      v.quotes,
      new Set(cites),
      passage,
      cites.flatMap((id) => (numberOf.has(id) ? [passage(numberOf.get(id)!)!] : [])),
    );
    // A table row stands on its cells, found in the passages it cites, where no quote does (claims.ts, rowSupport).
    // Nor is any one place of a table a sentence that tells of several of its rows (tableSupport), or a row whose cell
    // says more than the source's: "광고 (십억 원)" has its unit from the head.
    if (quotes.length === 0) {
      const passages = cites.flatMap((id) => {
        const e = byId.get(id);
        return e
          ? [
              {
                id,
                text: e.text,
                counted: e.untrusted ? undefined : e.counted,
                about: docFacts(e.document_id),
                comma: e.comma,
              },
            ]
          : [];
      });
      quotes =
        (isTableRow(text) && rowSupport(text, passages)) ||
        tableSupport(text, passages) ||
        countedSupport(
          v.quotes.map((q) => q.quote),
          passages,
        ) ||
        [];
    }
    if (quotes.length === 0) quotes = quotedApart(v, new Set(cites));
    // Its words stand in a passage the line does not cite: it rests on that one, whatever number the verifier gave it.
    let moved = false;
    if (quotes.length === 0) {
      quotes = validQuotes(v.quotes, new Set(byId.keys()), passage, shownAll);
      moved = quotes.length > 0;
      if (moved) cites = [...new Set([...cites, ...quotes.map((q) => q.segment_id)])];
    }
    const kept = cites.filter((id) => quotes.some((q) => q.segment_id === id));
    if (kept.length === 0) return null;
    // A citation the verifier quoted nothing from still stands for a figure of the line that only it
    // holds: code found the figure there. Taking it off left the figure cited to nothing, and the
    // line was dropped for it (a manual's lines citing three passages, quoted from one).
    const asPassages = (ids: string[]): CitedPassage[] =>
      ids.flatMap((id) => {
        const e = byId.get(id);
        return e ? [{ id, document_id: e.document_id, text: numberSource(e), comma: e.comma }] : [];
      });
    const unheld = (ids: string[]) => {
      const p = asPassages(ids);
      return missingFigures(text, p, [...new Set(p.map((x) => x.document_id))].flatMap(docFacts)).length;
    };
    let left = unheld(kept);
    for (const id of cites) {
      if (left === 0) break;
      if (kept.includes(id)) continue;
      const after = unheld([...kept, id]);
      if (after < left) {
        kept.push(id);
        left = after;
      }
    }
    // And for a sentence of the line whose words only it holds: words were quoted for the line as a whole, from the
    // passage of another of its sentences (what an article requires, beside the grounds listed in the article it names).
    for (const id of isTableRow(text) ? [] : cites) {
      if (kept.includes(id) || !byId.has(id)) continue;
      if (sentencesOf(text).some((s) => heldBy(s, [...kept, id]) - heldBy(s, kept) >= SENTENCE_MORE)) kept.push(id);
    }
    kept.sort((a, b) => cites.indexOf(a) - cites.indexOf(b));
    stats.cites_unquoted += cites.length - kept.length;
    return { text: !moved && kept.length === cites.length ? text : setCites(text, kept), quotes };
  };
  const keep = (text: string, v: Verdict, quotes: Quote[]) => {
    const key = lineKey(text);
    if (key && v.verdict !== 'drop') support.set(key, { key, kind: v.kind, verdict: v.verdict, quotes });
  };
  const note = (v: Verdict, line: string) => {
    if (v.verdict !== 'ok' && notes.length < 40)
      notes.push({
        verdict: v.verdict,
        ...(v.problem ? { problem: v.problem } : {}),
        why: v.why,
        line: line.replace(CITE, '').slice(0, 160),
      });
  };
  // A line that could not be verified is not left out in silence: where it stood, the passage it
  // cites is shown in its own words ({{원문:…}}), which cannot misstate it. Once per passage, and
  // not in a table, whose rows a passage would break.
  // (Nor one the draft shows already: an amendment shows a clause in place of a line it struck, compile/amend.ts.)
  const shownWhole = new Set(lines.flatMap((l) => [...l.matchAll(/\{\{원문:([a-z0-9_]+)\}\}/g)].map((m) => m[1]!)));
  // Nor a table the page sets out in rows of its own: it would stand there twice, one under the other.
  const toldInRows = new Set(lines.filter((l) => isTableRow(l)).flatMap(citedIds));
  const hold = (why: Held['why'], line: string, lead = false): string | null => {
    stats[why === 'unverified' ? 'unverified' : 'unquoted']++;
    if (held.length < 30) held.push({ why, line: line.replace(CITE, '').slice(0, 200) });
    // Nor a passage an overview has for one of its document's pages: shown whole, it says nothing the page does not.
    const id =
      lead || isTableRow(line)
        ? undefined
        : citedIds(line).find(
            (x) =>
              byId.has(x) &&
              !shownWhole.has(x) &&
              !byId.get(x)!.group?.startsWith(PAGE_GROUP) &&
              // Nor one of a source that is not shown: readers would be given nothing in its place (api/kept.ts).
              !docs.get(byId.get(x)!.document_id)?.kept &&
              // Nor what a register comes to: a sheet of figures in place of a sentence, none of them the source's words.
              !isTallyText(byId.get(x)!.text) &&
              !(toldInRows.has(x) && mostlyTable(byId.get(x)!.text)),
          );
    if (!id) return null;
    shownWhole.add(id);
    return `{{원문:${id}}}`;
  };

  /** A fixed line as it may stand, or null: a table row stays a row with as many cells, and some passage is cited. */
  const fixedLine = (original: string, v: Verdict, fallback: string[]): string | null => {
    const fixed = resolveIn(unlabel(v.text), ev);
    let text = fixed.text.trim();
    if (fixed.used.length === 0) text = setCites(text, idsOf(v.cites).length ? idsOf(v.cites) : fallback);
    const row = isTableRow(original);
    if (
      !text ||
      citedIds(text).length === 0 ||
      (row && (!isTableRow(text) || text.split('|').length !== original.replace(CITE, '').split('|').length))
    )
      return null;
    const marker = /^(\s*(?:[-*+]|\d{1,2}[.)])\s+)/.exec(original)?.[1] ?? '';
    let line = row ? text : closedAs(original, marker + text.replace(/^(?:[-*+]|\d{1,2}[.)])\s+/, ''));
    // An amendment mark belongs to the line, not to its wording.
    const mark = marksOf(original)[0];
    if (mark) line = setMark(line, mark);
    return line;
  };

  /** A fixed lead, or null when it cites nothing. */
  const fixedLead = (v: Verdict): string | null => {
    const fixed = resolveIn(unlabel(v.text), ev);
    return fixed.used.length ? withoutYearBefore(fixed.text.replace(/\s+/g, ' '), summary, saidIn) : null;
  };

  const titleOf = (id: string): string | null => {
    const d = docs.get(byId.get(id)?.document_id ?? '');
    return d?.title && !d.kept ? words.claims.titled(d.title) : null;
  };

  /** One line's verdict applied: the line as it stands after it, or null when it goes. */
  const settle = (original: string, v: Verdict | undefined, lead: boolean): string | null => {
    // A row that is a line of its passage set in cells stands on that line, whatever was said of it.
    const written =
      !lead &&
      isTableRow(original) &&
      rowAsWritten(
        original,
        citedIds(original).flatMap((id) => {
          const e = byId.get(id);
          return e && !e.untrusted ? [{ id, text: e.text }] : [];
        }),
      );
    if (written) {
      const stands: Verdict = { ...AS_WRITTEN, ...(v?.verdict === 'ok' ? v : {}) };
      tally(stats, stands);
      keep(original, stands, [written]);
      return original;
    }
    const told =
      !lead &&
      isTableRow(original) &&
      unitRow(
        original,
        citedIds(original).flatMap((id) => byId.get(id) ?? []),
      );
    // Its number was counted by code, and is in no words of the source. A row that names somebody as well is left to the
    // verifier where it says more than that it found none.
    if (told && (!told.somebody || !v || v.verdict === 'ok' || v.problem === 'not_stated')) {
      const stands: Verdict = { ...AS_WRITTEN, ...(v?.verdict === 'ok' ? v : {}) };
      const p = byId.get(told.id)!;
      const lines = told.lines.length ? told.lines : [p.text.split('\n').find(isTableRow) ?? p.text.split('\n')[0]!];
      tally(stats, stands);
      keep(
        original,
        stands,
        lines.map((quote) => ({ segment_id: told.id, quote })),
      );
      return original;
    }
    // Nor is a line gone that says its passage's own sentences, where the verifier says that no passage has it, says
    // nothing of it, or quotes what is not there. What it finds wrong of such a line otherwise is its to say.
    const asWritten = () =>
      lead || isTableRow(original)
        ? undefined
        : lineAsWritten(
            original,
            citedIds(original).flatMap((id) => {
              const e = byId.get(id);
              return e && !e.untrusted ? [{ id, text: e.text }] : [];
            }),
          );
    if (!v || (v.verdict === 'drop' && (!v.problem || v.problem === 'not_stated'))) {
      const quotes = asWritten();
      if (quotes) {
        tally(stats, AS_WRITTEN);
        keep(original, AS_WRITTEN, quotes);
        return original;
      }
    }
    if (!v) return hold('unverified', original, lead);
    note(v, original);
    // A line that cites nothing is left to the rules that hold whatever the models say (build).
    if (!lead && v.verdict === 'ok' && citedIds(original).length === 0) {
      tally(stats, v);
      return original;
    }
    let text: string | null = original;
    if (v.verdict === 'cite') text = idsOf(v.cites).length ? setCites(original, idsOf(v.cites)) : null;
    else if (v.verdict === 'fix')
      text = v.text.trim() ? (lead ? fixedLead(v) : fixedLine(original, v, citedIds(original))) : null;
    else if (v.verdict === 'drop') text = null;
    // A citation the line still uses as a word is given the name it stands for.
    text &&= namingCited(text, titleOf);
    tally(stats, text === null ? { ...v, verdict: 'drop' } : v);
    if (text === null) return null;
    const q = quoted(text, v) ?? quoted(citedAnew(text, v), v);
    if (!q) {
      const quotes = v.verdict === 'ok' ? asWritten() : undefined;
      if (!quotes) return hold('unquoted', text, lead);
      keep(text, v, quotes);
      return text;
    }
    keep(q.text, v, q.quotes);
    return q.text;
  };

  // Calls that will read this evidence: a part for every `size` lines.
  const size = readsOnce('verify') ? VERIFY_CHUNK_KEPT : VERIFY_CHUNK;
  const checks = Math.max(1, Math.ceil(targets.length / size));
  // A reply cut short, or broken off, has still judged the lines before the break: those verdicts
  // stand and the rest is asked again, in halves when nothing at all came back. A line that has
  // no verdict after that is not published as if it had passed: it is held back (`hold`), and a
  // page that loses many lines that way waits for a person (claimsHeld). A call that fails
  // outright changes no line and fails the check, which holds the page the same way.
  const check = async (chunk: typeof targets, withSummary: boolean, depth: number): Promise<void> => {
    // Line 0 is the summary.
    const shown: string[] = [];
    if (withSummary)
      shown.push(
        `L0 (${prompts.verify.lead}): ${local(summary)}${firstOfOld ? ` ${prompts.verify.saysWhat}` : ''}${whenNote(leadUndated(summary, saidIn))}`,
      );
    let stood = '';
    chunk.forEach((u, k) => {
      const at = placeShown(placed ? placed[u.line] : placeOf(lines, u.line));
      if (at && at !== stood) shown.push(at);
      stood = at;
      const remark = u.cites.length === 0 ? ` ${prompts.verify.uncited}` : numbersOf(u.text, u.cites);
      shown.push(`L${k + 1}: ${local(u.text)}${remark}${whenNote(undated.get(u.line))}`);
    });
    let verdicts: Map<number, Verdict>;
    try {
      const res = await chat({
        purpose: 'compile.verify',
        taskId,
        system: sharedSystem(),
        maxTokens: verifyReplyCap(shown),
        user: verifierMessage(evidence, shown.join('\n')),
        ahead: { opening: sharedOpening(evidence), calls: checks },
        json: true,
        stopWhenRepeating: true,
      });
      verdicts = verdictsIn(res.text);
      for (const [n, v] of verdicts)
        if (v.verdict === 'fix' && brokenAtQuote(v.text, n === 0 ? summary : (chunk[n - 1]?.text ?? '')))
          verdicts.delete(n);
      stats.completion_tokens += res.completionTokens;
      const answered = chunk.filter((_, k) => verdicts.has(k + 1)).length;
      // How often a reply leaves lines out, and why (cut off, or entries that did not read), is what the reply cap and the parser are tuned by.
      if (answered < chunk.length)
        log.warn('verification reply incomplete', {
          lines: chunk.length,
          answered,
          truncated: res.truncated,
          completion: res.completionTokens,
          depth,
        });
    } catch (e) {
      log.warn('verification call failed', { error: errorMessage(e) });
      stats.failed = true;
      stats.unverified += chunk.length + (withSummary ? 1 : 0);
      return;
    }
    const missing = chunk.filter((_, k) => !verdicts.has(k + 1));
    const leadMissing = withSummary && !verdicts.has(0);
    const again = (missing.length > 0 || leadMissing) && depth < 3;
    if (withSummary && !(again && leadMissing)) outSummary = settle(summary, verdicts.get(0), true);
    chunk.forEach((u, k) => {
      const v = verdicts.get(k + 1);
      if (!v && again) return;
      if (!v) unanswered.add(u.line);
      out[u.line] = settle(lines[u.line]!, v, false);
    });
    if (!again) return;
    const half = Math.ceil(missing.length / 2);
    const parts =
      missing.length === chunk.length && missing.length > 1 ? [missing.slice(0, half), missing.slice(half)] : [missing];
    await Promise.all(parts.map((part, i) => check(part, i === 0 && leadMissing, depth + 1)));
  };
  let checkedUnits = 0;
  report('verifying', { progress: { done: 0, total: targets.length } });
  const chunks: Array<typeof targets> = [];
  for (let i = 0; i < targets.length; i += size) chunks.push(targets.slice(i, i + size));
  if (chunks.length === 0) chunks.push([]);
  const run = async (chunk: typeof targets, c: number) => {
    await check(chunk, c === 0 && checkSummary, 0);
    checkedUnits += chunk.length;
    report('verifying', { progress: { done: checkedUnits, total: targets.length } });
  };
  // All at once. They begin with the same instructions and the same evidence, which is read once and ahead of them
  // where that pays (llm/ahead.ts); before, the first went alone so that the others might find what it had read.
  await Promise.all(chunks.map((chunk, c) => run(chunk, c)));
  for (const i of goneWithTheirList(lines, new Set(lines.flatMap((_, i) => (out[i] === null ? [i] : [])))))
    out[i] = null;
  return { lines: out, summary: outSummary, stats, notes, support, held, unanswered };
}
