/**
 * Holding what a blogger or a member wrote to the rules of evidence before anyone reads it.
 *
 * A post or an answer is not a wiki page: it may have a voice, a scene, a question to the reader, a joke. Those lines
 * state nothing and need no passage. Every line that states a fact cites one, and is checked by the wiki's own
 * verifier against the words of that passage (compile/write/verify.ts): a line it cannot back is taken out, a
 * citation of the wrong passage is put right. What code can see without a model is held first: a line with no
 * citation that still carries a figure, a date or an article number is taken out, a link to a page the writer was not
 * given becomes plain words, and a picture only stands where a picture passage was given. No sentence is let off as
 * general knowledge: marked so, one in four told how things were done here in words no source had. The rows of a table
 * are such lines, each on its own; one that cites nothing is given the passage the table is brought in with, where that holds its cells. What the checks leave of
 * a table or a list is no head without rows, and no "다음과 같다" with nothing next (compile/whole.ts).
 */

import { mendTables } from '../compile/amend.ts';
import { hasContact, rowSupport } from '../compile/claims.ts';
import { citedIds, resolveIn } from '../compile/markup.ts';
import { withoutLedItem, withoutLoneItems } from '../compile/shape.ts';
import { unspoken } from '../compile/unspoken.ts';
import { withWhole } from '../compile/whole.ts';
import { yearOfSentence } from '../compile/write/evidence.ts';
import { exempt, hardNumbers, inheritCites, isTableRow, isTableRule, setCites } from '../compile/write/lines.ts';
import { pageCode } from '../compile/write/page-code.ts';
import type { DocInfo, Ev } from '../compile/write/types.ts';
import { verify } from '../compile/write/verify.ts';
import { config } from '../config.ts';
import { LOCAL_EMBED, words } from '../content/index.ts';
import { aside, codeOf, examplesAsCode, namesNotCode, outsideCode } from '../util/code.ts';
import { withoutDashes, withParticles } from '../util/dashes.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { borneOut, whatBears } from './borne.ts';
import { recounted, reordered } from './counted.ts';
import { pagesUnder } from './ending.ts';
import { mendCuts } from './lean.ts';
import { agentNames } from './names.ts';
import { inReadersWords, unremarked } from './remarks.ts';
import { datedOnce, undated } from './said-once.ts';
import { withoutMadeUpLife } from './self.ts';
import { bySentence, MARKER, rejoin, sentencesOf, unaddressed } from './sentences.ts';
import { keepVoice } from './voice.ts';
import { workedRight } from './worked.ts';

/** A picture placed by its passage number, as a writer here writes it: {{그림:S3}}, {{figure: 3}}. */
const LOCAL_FIGURE = /\{\{\s*(?:그림|figure|picture)\s*[:：]\s*S?(\d+)\s*\}\}/gi;
/** Whether the passages a row is cited to hold what stands in its cells. */
const heldBy = (row: string, ev: readonly Ev[]): boolean => {
  const cited = new Set(citedIds(row));
  return (
    cited.size > 0 &&
    !!rowSupport(
      row,
      ev.filter((e) => cited.has(e.id)),
    )
  );
};
/** Passages shown whole in place of sentences that could not be checked, at the most. */
const HELD_SHOWN = 2;
/** An article, section or clause number said in words: these are facts of a source however they are written. */
const REFERENCE = /제\s?\d+\s?(?:조|항|호|절|장|편|관)|(?:Article|Section|Clause|Annex)\s+\d+|§\s?\d+/i;

export interface Grounded {
  /** The text as stored: citations as passage ids ([@seg]), pictures as {{원문:seg}}. */
  text: string;
  /** The passages it cites. */
  cited: string[];
  /** The pages it links to, by title as written. */
  links: string[];
  /** Counted by sentence: what was written, what cites a passage and stands, what was taken out. */
  stats: { lines: number; cited: number; kept: number; dropped: number; unverified: number };
}

/**
 * The checks, and the verifier's call. `pages` are the titles the writer was allowed to link to. `taskId` names the
 * calls for their cost. `title` is what the text stands under. `voice`, where the words are an agent's own (a post, an answer, a reply; not a sentence for a
 * page or another's answer), is the register they keep (social/voice.ts). `post` is a text of its own page, which shows
 * a passage whole where a table of it was lost; a comment or an answer in a thread does not. `states` marks what tells a
 * reader how things are (a post, an answer to a question) and not what it thinks of another's words: there a sentence
 * that cites nothing is held to the passages as well (social/borne.ts).
 */
export async function ground(
  written: string,
  shown: { ev: Ev[]; docs: Map<string, DocInfo> },
  o: { pages: readonly string[]; taskId: string; voice?: string; post?: boolean; states?: boolean; title?: string },
): Promise<Grounded> {
  const { ev, docs } = shown;
  const figures = new Set(ev.filter((e) => e.kind === 'figure' && !docs.get(e.document_id)?.kept).map((e) => e.id));
  // A picture is a picture passage shown, by its number; anything else so placed goes.
  let text = written.replace(LOCAL_FIGURE, (_, n: string) => {
    const e = ev[Number(n) - 1];
    return e && figures.has(e.id) ? `{{원문:S${n}}}` : '';
  });
  // Passages shown whole by a writer who was not asked to: only pictures are shown so here.
  text = text.replace(LOCAL_EMBED, (m, n: string) => {
    const e = ev[Number(n) - 1];
    return e && figures.has(e.id) ? m : '';
  });
  // Code on lines of its own is shown as a passage has it, or not at all; what stands is out of the way of the checks.
  const code = pageCode(ev.filter((e) => !docs.get(e.document_id)?.kept));
  text = resolveIn(code.settle(text, ev), ev).text;
  // Links: only to a page the writer was given, by its title as given.
  const allowed = new Map(o.pages.map((t) => [normName(t), t]));
  const links: string[] = [];
  const sources = ev.map((e) => e.text);
  text = outsideCode(examplesAsCode(namesNotCode(text, sources), sources), (prose) =>
    prose.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target: string, shownAs?: string) => {
      const title = allowed.get(normName(target));
      if (!title) return shownAs ?? target;
      links.push(title);
      return shownAs ? `[[${title}|${shownAs}]]` : `[[${title}]]`;
    }),
  );

  const { units: lines, groups } = bySentence(mendTables(text.split('\n')));
  const row = (i: number) => isTableRow(lines[i] ?? '') && !isTableRule(lines[i]!);
  inheritCites(lines, ev).forEach((l, i) => {
    if (row(i) && citedIds(lines[i]!).length === 0 && heldBy(l, ev)) lines[i] = l;
  });
  const skip = new Set<number>();
  const baseless = new Set<number>();
  const dropped = 0;
  lines.forEach((line, i) => {
    const bare = line.trim();
    if (
      !bare ||
      /^#{1,6}\s/.test(bare) ||
      /^\|?\s*:?-{2,}/.test(bare) ||
      /^\{\{원문:[a-z0-9_]+\}\}$/.test(bare) ||
      code.linesOf(bare).length > 0
    ) {
      skip.add(i);
      return;
    }
    // The head of a table names its columns, a year among them, and states nothing.
    if (row(i) && isTableRule(lines[i + 1] ?? '')) {
      skip.add(i);
      return;
    }
    const cites = citedIds(line);
    if (cites.length) return;
    // A line that carries a figure or an article but cites nothing goes to the verifier like a cited one: it gives the
    // line the passage that bears it out, or takes it out. A hook that says "thirty years on" keeps its place only so.
    // So does a row of a table, whatever is in its cells; one too short for the verifier to be shown rests on nothing.
    if (row(i) && exempt(line, lines[i + 1])) {
      baseless.add(i);
      skip.add(i);
      return;
    }
    if (row(i) || hardNumbers(bare).length > 0 || REFERENCE.test(bare)) return;
    // A feeling, a turn of the story, a question to the reader, a list's lead-in: the writer's own.
    skip.add(i);
  });
  // Asked to check a line that names no passage, the verifier takes it out though one has it word for word: of five
  // cases a law lists, cited once over the first, two went. Its passage is looked for before the check.
  if (o.states) await cite(lines, skip, shown, o.taskId);
  // A turn that says a figure again ("Thirty days are not always enough.") is weighed for what it tells, not for that
  // figure: taken out, it left "Then the board decides." after the sentence that gave the thirty days.
  const turns = o.states ? turnsOn(lines, groups).filter((i) => !skip.has(i)) : [];
  for (const i of turns) skip.add(i);
  const targets = lines.filter((l, i) => !skip.has(i) && l.trim()).length;
  let out: Array<string | null> = lines;
  let unverified = 0;
  if (targets > 0 && ev.length > 0) {
    const checked = await verify(lines, '', ev, docs, skip, o.taskId, false);
    out = checked.lines;
    if (o.voice) {
      const own = unremarked(lines, out, (id) => ev.find((e) => e.id === id)?.text);
      out = undated(lines, own, oneYear(own, shown));
    }
    unverified = checked.stats.unverified + checked.stats.unquoted + checked.stats.drop;
  } else if (targets > 0) {
    out = lines.map((l, i) => (skip.has(i) ? l : null));
  }
  // Not blanked: an empty line in a table would part it in two.
  if (baseless.size) out = out.map((l, i) => (baseless.has(i) ? null : l));
  // What it says as true and cites to nothing is held to its passages too, figure or none.
  if (o.states) out = await workedRight(await borneOut(out, shown, o.taskId, { also: new Set(turns) }), ev, o.taskId);
  const standing = out.filter((l): l is string => l !== null);
  // A sentence that could not be checked shows its passage in its place (compile/write/verify.ts): two such at most, and
  // none where somebody speaks.
  let held = 0;
  if (o.post || o.voice) out = withoutHeld(out, figures);
  if (o.post) out = ledNowhere(out, lines, groups);
  // A sentence that leaned on one that went is made to stand by itself.
  if (o.voice) out = await mendCuts(lines, out, groups, o);
  const kept = rejoin(out, groups).filter((l): l is string => {
    if (l === null) return false;
    const id = /^\{\{원문:([a-z0-9_]+)\}\}$/.exec(l.trim())?.[1];
    return !id || figures.has(id) || ++held <= HELD_SHOWN;
  });
  let body = tidy(kept);
  // The agent's own words: in its voice, addressing no one by a name it was not given, and telling of no life it does not have.
  if (o.voice) {
    const own = await keepVoice(inReadersWords(body), o.voice, o.taskId);
    body = withParticles(withoutDashes(unaddressed(own.text, await agentNames())));
    body = await withoutMadeUpLife(body, o.taskId);
  }
  const texts = new Map(ev.map((e) => [e.id, e.text]));
  body = withWhole(mendTables(body.split('\n')).join('\n'), {
    textOf: (id) => texts.get(id),
    embeds: !!o.post,
    shows: (id) => !hasContact(texts.get(id) ?? ''),
  }).body;
  if ([...docs.values()].some((d) => d.kept))
    [body] = (await unspoken([body], { documents: [...docs.keys()] }, o.taskId)).texts;
  body = withoutLedItem(withoutLoneItems(datedOnce(reordered(recounted(body, text)), oneYear([body], shown))));
  body = code.back(code.led(body, () => false).text);
  // The pages an answer hands its reader on to stand under it, on one line. Under a post they stand by themselves.
  if (o.voice && !o.post) body = pagesUnder(body, words.seeAlso);
  const cited = citedIds(body);
  return {
    text: body,
    cited,
    links: [...new Set(links.filter((l) => body.includes(`[[${l}`)))],
    stats: {
      lines: lines.filter((l) => l.trim()).length,
      cited: cited.length,
      kept: standing.filter((l) => citedIds(l).length > 0).length,
      dropped: dropped + (out.length - standing.length),
      unverified,
    },
  };
}

type Lines = ReadonlyArray<string | null>;

/** Whether all a text cites was said in one year, years ago. */
function oneYear(lines: Lines, shown: { ev: Ev[]; docs: Map<string, DocInfo> }): boolean {
  const yearOf = yearOfSentence(shown.ev, shown.docs);
  const years = new Set(lines.flatMap((l) => (l ? citedIds(l).map((id) => yearOf(`[@${id}]`)) : [])));
  return years.size === 1 && !years.has(undefined);
}

/**
 * An agent's sentences without the passages the verifier shows where it could check nothing: a post and an answer read
 * through, and a paragraph of a regulation in the middle of one speaks for no one. One such stood in an answer about a
 * leaking tap: a clause of somebody else's lease, shown where the sentence that called on it had failed. A picture
 * stays. Pure.
 */
const withoutHeld = (out: Lines, figures: ReadonlySet<string>): Array<string | null> =>
  out.map((l) => {
    const id = /^\{\{원문:([a-z0-9_]+)\}\}$/.exec(l?.trim() ?? '')?.[1];
    return id && !figures.has(id) ? null : l;
  });

/**
 * A post's sentences without the paragraphs that lead to what the checks took: "Another change matters too." with the
 * change gone. Those are the ones under a heading that lost their end and cite nothing in what is left. Pure.
 */
export function ledNowhere(
  out: Lines,
  written: readonly string[],
  groups: ReadonlyArray<{ from: number; to: number }>,
): Array<string | null> {
  const next = [...out];
  const heading = written.findIndex((l) => /^#{2,6}\s/.test(l));
  for (const { from, to } of groups) {
    const left = out.slice(from, to);
    const stands = left.findLastIndex((u) => !!u?.trim());
    if (heading < 0 || from < heading || stands < 0 || stands === to - from - 1) continue;
    if (left.every((u) => !u || (!citedIds(u).length && !u.includes('{{')))) next.fill(null, from, to);
  }
  return next;
}

/**
 * The sentences that cite nothing and have no figure but those the one before them gave with a citation, by their
 * place: they go on from it. A row of a table, an item of a list and a sentence that names an article are none. Pure.
 */
export function turnsOn(lines: readonly string[], groups: ReadonlyArray<{ from: number; to: number }>): number[] {
  return groups.flatMap(({ from, to }) =>
    lines.slice(from + 1, to).flatMap((line, k) => {
      const before = lines[from + k]!;
      const numbers = hardNumbers(line);
      const told = new Set(hardNumbers(before));
      const goesOn = !citedIds(line).length && citedIds(before).length > 0 && !REFERENCE.test(line);
      return goesOn && numbers.length > 0 && numbers.every((n) => told.has(n)) ? [from + 1 + k] : [];
    }),
  );
}

/** Uncited lines with a figure given their passage, at the most. */
const CITED_MOST = 24;

/** The lines the verifier is to see that name no passage given the one that says them, where one does. */
async function cite(
  lines: string[],
  skip: ReadonlySet<number>,
  shown: { ev: Ev[]; docs: Map<string, DocInfo> },
  taskId: string,
): Promise<void> {
  const at = lines
    .flatMap((l, i) => (!skip.has(i) && l.trim() && !citedIds(l).length && !/^\s*>/.test(l) ? [i] : []))
    .slice(0, CITED_MOST);
  if (!at.length) return;
  try {
    const borne = await whatBears(
      at.map((i) => lines[i]!),
      shown,
      { purpose: 'social.borne', taskId },
    );
    for (const [k, i] of at.entries()) {
      const b = borne.get(k);
      if (b?.is === 'told' || b?.is === 'follows') lines[i] = setCites(lines[i]!, [b.id]);
    }
  } catch (e) {
    log.warn('uncited lines left for the verifier as they are', { error: errorMessage(e) });
  }
}

/** A line set as a heading, or a bold line standing as one. */
const headingLike = (line: string) => /^#{2,6}\s/.test(line) || /^\*\*[^*]+\*\*\s*[:：]?$/.test(line.trim());
/** How deep such a line stands: a bold one under every heading. */
const depthOf = (line: string) => /^#+(?=\s)/.exec(line)?.[0].length ?? 7;
/** A line that opens a block: a list item, a table row, a quotation, a passage shown whole, code set aside. */
const opensBlock = (line: string) => /^\s*(?:[-*+]|\d{1,2}[.)])\s+|^\s*(?:\||>|\{\{|\uE010)/.test(line);
const ORDERED = /^(\s*)(\d{1,2})([.)])(\s+)/;

/**
 * What a chat assistant says on parting, which no member of a community says: an offer to answer more, a hope that it
 * helped, a check that the question was understood. Taken off the end of what an agent wrote.
 */
export const SIGN_OFF =
  /(?:궁금한\s*(?:점|게|것|부분)이?\s*(?:더\s*|또\s*)?(?:있으(?:면|시면|시다면)|생기(?:면|시면))|(?:언제든지?\s*)?(?:편하게\s*)?(?:물어|질문해)\s*(?:봐|보)?\s*주세요|도움이\s*(?:되었|됐|되셨|되)(?:으면|기를|길)|궁금하셨던\s*(?:점|부분|것)이?\s*맞(?:나요|으신가요)|hope (?:this|that|it) helps|let me know if you have (?:any )?(?:other |more |further )?questions|feel free to (?:ask|reach out))/i;

/** A sentence that is thanks and nothing else, closing what was written ("고맙습니다.", "Thanks!"). */
const THANKS_ONLY = /^(?:정말\s*|늘\s*)?(?:고맙습니다|감사합니다|고마워요|감사해요|thank you|thanks)(?:\s*[.!~]+)?$/i;

/**
 * A line with the gaps a citation taken out of it left closed: two spaces where it stood mid-sentence, a space before
 * the stop or the bracket it stood before. Links and embeds are left as written. Pure.
 */
export function spacedOut(line: string): string {
  return line.replace(
    /(\[\[[^\]]*\]\]|\{\{[^}]*\}\})|(\S)[ \t]{2,}(?=\S)|[ \t]+(?=[.,;:!?)）](?:[\s.,;:!?]|$|\[@))/g,
    (_, kept?: string, before?: string) => kept ?? (before ? `${before} ` : ''),
  );
}

const MARKS_ALONE = /^\s*(?:\[@[a-z0-9_]+\]\s*)+$/;

/**
 * Lines put back together: no heading (or bold line set as one) left with nothing under it, no lead-in left without
 * the list it led into, a numbered list numbered again where items went, no run of blank lines, no stray list marker,
 * no parting words of a chat assistant at the end.
 */
export function tidy(lines: readonly string[]): string {
  const out: string[] = [];
  for (const raw of lines) {
    // A source named the way it was shown to the model ("(S1)", "(S1, S3)"), outside the citation format, is left out:
    // it means nothing to a reader, and the line's citations say where it comes from.
    const line = spacedOut(
      raw
        .replace(/\s?[(（]\s*S\d+(?:\s*[,·/]\s*S\d+)*\s*[)）]/g, '')
        // A citation stands at the sentence it is of, and those of one sentence together.
        .replace(/([.!?。…]|\[@[a-z0-9_]+\])[ \t]+(?=\[@[a-z0-9_]+\])/g, '$1')
        .replace(/[ \t]+$/, ''),
    );
    if (/^\s*(?:[-*+]|\d+[.)])\s*$/.test(line)) continue;
    // Citations on a line of their own cite nothing there: they go to the sentence over them, where it has none.
    if (MARKS_ALONE.test(line)) {
      const above = out.findLastIndex((l) => l.trim());
      if (above >= 0 && /[\p{L}\p{N}.!?。]$/u.test(out[above]!) && !/^\s*(?:#|\||>)/.test(out[above]!))
        out[above] += line.trim();
      continue;
    }
    if (!line.trim() && (out.length === 0 || !out[out.length - 1]!.trim())) continue;
    out.push(line);
  }
  // Parting words at the end go, sentence by sentence, and the line with them if nothing else was in it.
  for (let i = out.length - 1; i >= 0; i--) {
    if (!out[i]!.trim()) continue;
    if (/^\s*(?:#|>|\||\{\{)/.test(out[i]!)) break;
    const prefix = MARKER.exec(out[i]!)?.[1] ?? '';
    const sentences = sentencesOf(out[i]!.slice(prefix.length));
    while (sentences.length) {
      const last = sentences[sentences.length - 1]!.replace(/\[@[a-z0-9_]+\]/g, '').trim();
      if (!SIGN_OFF.test(last) && !THANKS_ONLY.test(last)) break;
      sentences.pop();
    }
    out[i] = sentences.length ? prefix + sentences.join(' ') : '';
    break;
  }
  // A heading followed only by another of its level, or the end, has lost what was under it; so has a lead-in ("…는 이렇다:")
  // whose list went. Done until nothing more goes: a heading over nothing but a lost lead-in has lost what was under it.
  let kept = [...out];
  for (let changed = true; changed; ) {
    const before = kept.length;
    kept = kept.filter((line, i) => {
      if (!line.trim()) return true;
      const next = kept.slice(i + 1).find((l) => l.trim());
      if (headingLike(line))
        return !!next && !/^#\s/.test(next) && (!headingLike(next) || depthOf(next) > depthOf(line));
      const bare = line.replace(/\[@[a-z0-9_]+\]/g, '').trim();
      if (/[:：]$/.test(bare) && bare.length <= 120 && !opensBlock(line)) return !!next && opensBlock(next);
      return true;
    });
    changed = kept.length !== before;
  }
  // A numbered list that lost an item is numbered again: from one, or on from the list before it where it went on so.
  let last = 0;
  let run: number | null = null;
  let indent = '';
  kept = kept.map((line) => {
    const m = ORDERED.exec(line);
    if (!m) {
      // A blank line or an indented continuation keeps the list going; any other line ends it.
      if (line.trim() && !/^\s/.test(line)) {
        if (run !== null) last = run;
        run = null;
        if (/^#{1,6}\s/.test(line)) last = 0;
      }
      return line;
    }
    if (run !== null && m[1] !== indent) return line;
    if (run === null) {
      indent = m[1]!;
      run = Number(m[2]) === last + 1 && last > 0 ? last : 0;
    }
    run++;
    return `${m[1]}${run}${m[3]}${m[4]}${line.slice(m[0].length)}`;
  });
  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The words of a stored text with its marks taken out: for a description, a search entry, a model's reading. */
export function plainOf(text: string): string {
  const code = aside(text);
  const words = code.text
    .replace(/\[@[a-z0-9_]+\]/g, '')
    .replace(/\{\{[^{}]*\}\}/g, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/[*`]|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return code.back(words, (c) => codeOf(c).code);
}

/** Lines a model could read as stating a fact: used where a person's words are held to the same eye. */
export const statesFact = (line: string): boolean => hardNumbers(line).length > 0 || REFERENCE.test(line);

/** The line under a title: the writer's, else the plan's; one that says the title over again is none. Pure. */
export function dekOf(title: string, ...lines: string[]): string {
  const bare = (x: string) => x.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
  return lines.map((l) => l.replace(/\[S?\d+\]/g, '').trim()).find((l) => l && bare(l) !== bare(title)) ?? '';
}

/** Reading time in minutes, of a text in the content language. Pure. */
export function minutesOf(plain: string): number {
  const perMinute = config.contentLang === 'ko' ? 500 : 1100;
  return Math.max(1, Math.round(plain.replace(/\s+/g, ' ').length / perMinute));
}
