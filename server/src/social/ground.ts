/**
 * Holding what a blogger or a member wrote to the rules of evidence before anyone reads it.
 *
 * A post or an answer is not a wiki page: it may have a voice, a scene, a question to the reader, a joke. Those lines
 * state nothing and need no passage. Every line that states a fact cites one, and is checked by the wiki's own
 * verifier against the words of that passage (compile/write/verify.ts): a line it cannot back is taken out, a
 * citation of the wrong passage is put right. What code can see without a model is held first: a line with no
 * citation that still carries a figure, a date or an article number is taken out, a link to a page the writer was not
 * given becomes plain words, a picture only stands where a picture passage was given, and a line of general knowledge
 * ("[일반]") may carry no figure of this organisation. The rows of a table are such lines, each on its own; one that
 * cites nothing is given the passage the table is brought in with, where that holds its cells. What the checks leave of
 * a table or a list is no head without rows, and no "다음과 같다" with nothing next (compile/whole.ts).
 */

import { mendTables } from '../compile/amend.ts';
import { rowSupport } from '../compile/claims.ts';
import { citedIds, resolveCitations } from '../compile/markup.ts';
import { withWhole } from '../compile/whole.ts';
import { exempt, hardNumbers, inheritCites, isTableRow, isTableRule } from '../compile/write/lines.ts';
import type { DocInfo, Ev } from '../compile/write/types.ts';
import { verify } from '../compile/write/verify.ts';
import { LOCAL_EMBED } from '../content/index.ts';
import { normName } from '../util/text.ts';
import { agentNames } from './names.ts';
import { MARKER, sentencesOf, unaddressed } from './sentences.ts';
import { keepVoice } from './voice.ts';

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
/** A line of general knowledge, as an answer marks it. */
export const GENERAL = /^\s*(?:[-*]\s+)?\[(?:일반|general)\]\s*/i;
/** The same mark anywhere in a line. */
const GENERAL_MARK = /\[(?:일반|general)\]/i;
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
  stats: { lines: number; cited: number; kept: number; dropped: number; unverified: number; general: number };
}

/**
 * A text's lines with each paragraph broken into its sentences, and how to put them back: the checks then weigh one
 * sentence at a time, and a sentence its passage does not bear out goes alone, not with the paragraph around it. A
 * heading, a table, a quotation, a passage shown whole and a line of general knowledge stay whole. Pure.
 */
export function bySentence(lines: readonly string[]): {
  units: string[];
  groups: Array<{ from: number; to: number; prefix: string }>;
} {
  const units: string[] = [];
  const groups: Array<{ from: number; to: number; prefix: string }> = [];
  for (const line of lines) {
    const bare = line.trim();
    const whole =
      !bare ||
      /^#{1,6}\s/.test(bare) ||
      /^\|/.test(bare) ||
      /^>/.test(bare) ||
      /^\{\{/.test(bare) ||
      GENERAL.test(line) ||
      /^\*\*[^*]+\*\*\s*[:：]?$/.test(bare);
    const prefix = whole ? '' : (MARKER.exec(line)?.[1] ?? '');
    const sentences = whole ? [line] : sentencesOf(line.slice(prefix.length));
    if (sentences.length <= 1) {
      groups.push({ from: units.length, to: units.length + 1, prefix: '' });
      units.push(line);
    } else {
      groups.push({ from: units.length, to: units.length + sentences.length, prefix });
      units.push(...sentences);
    }
  }
  return { units, groups };
}

/**
 * The lines again from their checked sentences: a paragraph keeps what stood of it, a passage shown whole in place of a
 * sentence stands on a line of its own, and a paragraph none of whose sentences stood is gone (null). Pure.
 */
export function rejoin(
  checked: ReadonlyArray<string | null>,
  groups: ReadonlyArray<{ from: number; to: number; prefix: string }>,
): Array<string | null> {
  const out: Array<string | null> = [];
  for (const g of groups) {
    if (g.to - g.from === 1 && !g.prefix) {
      out.push(checked[g.from] ?? null);
      continue;
    }
    const kept = checked.slice(g.from, g.to).filter((s): s is string => !!s?.trim());
    if (kept.length === 0) {
      out.push(null);
      continue;
    }
    let run: string[] = [];
    let first = true;
    const flush = () => {
      if (!run.length) return;
      out.push((first ? g.prefix : '') + run.join(' '));
      first = false;
      run = [];
    };
    for (const s of kept) {
      if (/^\{\{원문:[a-z0-9_]+\}\}$/.test(s.trim())) {
        flush();
        out.push(s.trim());
      } else run.push(s.trim());
    }
    flush();
  }
  return out;
}

/**
 * The checks, and the verifier's call. `pages` are the titles the writer was allowed to link to. `taskId` names the
 * calls for their cost. `voice`, where the words are an agent's own (a post, an answer, a reply; not a sentence for a
 * page or another's answer), is the register they keep (social/voice.ts). `post` is a text of its own page, which shows
 * a passage whole where a table of it was lost; a comment or an answer in a thread does not.
 */
export async function ground(
  written: string,
  shown: { ev: Ev[]; docs: Map<string, DocInfo> },
  o: { pages: readonly string[]; taskId: string; voice?: string; post?: boolean },
): Promise<Grounded> {
  const { ev, docs } = shown;
  const figures = new Set(ev.filter((e) => e.kind === 'figure').map((e) => e.id));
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
  const resolved = resolveCitations(text, (n) => ev[n - 1]?.id);
  text = resolved.text;
  // Links: only to a page the writer was given, by its title as given.
  const allowed = new Map(o.pages.map((t) => [normName(t), t]));
  const links: string[] = [];
  text = text.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target: string, shownAs?: string) => {
    const title = allowed.get(normName(target));
    if (!title) return shownAs ?? target;
    links.push(title);
    return shownAs ? `[[${title}|${shownAs}]]` : `[[${title}]]`;
  });

  const { units: lines, groups } = bySentence(mendTables(text.split('\n')));
  const row = (i: number) => isTableRow(lines[i] ?? '') && !isTableRule(lines[i]!);
  inheritCites(lines, ev).forEach((l, i) => {
    if (row(i) && citedIds(lines[i]!).length === 0 && heldBy(l, ev)) lines[i] = l;
  });
  const skip = new Set<number>();
  const baseless = new Set<number>();
  let dropped = 0;
  let general = 0;
  lines.forEach((line, i) => {
    const bare = line.trim();
    if (!bare || /^#{1,6}\s/.test(bare) || /^\|?\s*:?-{2,}/.test(bare) || /^\{\{원문:[a-z0-9_]+\}\}$/.test(bare)) {
      skip.add(i);
      return;
    }
    // The head of a table names its columns, a year among them, and states nothing.
    if (row(i) && isTableRule(lines[i + 1] ?? '')) {
      skip.add(i);
      return;
    }
    const cites = citedIds(line);
    // A line marked as general knowledge, or a sentence marked so where it stands in its paragraph.
    if (GENERAL.test(line) || GENERAL_MARK.test(line)) {
      // General knowledge says nothing of this organisation's figures or articles, and cites nothing.
      if (cites.length || hardNumbers(bare.replace(/\[(?:일반|general)\]/gi, '')).length || REFERENCE.test(bare)) {
        lines[i] = '';
        dropped++;
      } else general++;
      skip.add(i);
      return;
    }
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
  const targets = lines.filter((l, i) => !skip.has(i) && l.trim()).length;
  let out: Array<string | null> = lines;
  let unverified = 0;
  if (targets > 0 && ev.length > 0) {
    const checked = await verify(lines, '', ev, docs, skip, o.taskId, false);
    out = checked.lines;
    unverified = checked.stats.unverified + checked.stats.unquoted + checked.stats.drop;
  } else if (targets > 0) {
    out = lines.map((l, i) => (skip.has(i) ? l : null));
  }
  // Not blanked: an empty line in a table would part it in two.
  if (baseless.size) out = out.map((l, i) => (baseless.has(i) ? null : l));
  const standing = out.filter((l): l is string => l !== null);
  // A sentence that could not be checked shows its passage in its place (compile/write/verify.ts): two such at most,
  // so that what an agent says is not buried under what it quotes.
  let held = 0;
  const kept = rejoin(out, groups).filter((l): l is string => {
    if (l === null) return false;
    const id = /^\{\{원문:([a-z0-9_]+)\}\}$/.exec(l.trim())?.[1];
    return !id || figures.has(id) || ++held <= HELD_SHOWN;
  });
  let body = tidy(kept);
  // The agent's own words: in its voice, and addressing no one by a name it was not given.
  if (o.voice) body = unaddressed((await keepVoice(body, o.voice, o.taskId)).text, await agentNames());
  const texts = new Map(ev.map((e) => [e.id, e.text]));
  body = withWhole(mendTables(body.split('\n')).join('\n'), { textOf: (id) => texts.get(id), embeds: !!o.post }).body;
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
      general,
    },
  };
}

/** A line set as a heading, or a bold line standing as one. */
const headingLike = (line: string) => /^#{2,6}\s/.test(line) || /^\*\*[^*]+\*\*\s*[:：]?$/.test(line.trim());
/** A line that opens a block: a list item, a table row, a quotation, a passage shown whole. */
const opensBlock = (line: string) => /^\s*(?:[-*+]|\d{1,2}[.)])\s+|^\s*\||^\s*>|^\s*\{\{/.test(line);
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
 * Lines put back together: no heading (or bold line set as one) left with nothing under it, no lead-in left without
 * the list it led into, a numbered list numbered again where items went, no run of blank lines, no stray list marker,
 * no parting words of a chat assistant at the end.
 */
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

export function tidy(lines: readonly string[]): string {
  const out: string[] = [];
  for (const raw of lines) {
    // A source named the way it was shown to the model ("(S1)", "(S1, S3)"), outside the citation format, is left out:
    // it means nothing to a reader, and the line's citations say where it comes from.
    const line = spacedOut(raw.replace(/\s?[(（]\s*S\d+(?:\s*[,·/]\s*S\d+)*\s*[)）]/g, '').replace(/[ \t]+$/, ''));
    if (/^\s*(?:[-*+]|\d+[.)])\s*$/.test(line)) continue;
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
  // A heading followed only by another heading or the end has lost what was under it; so has a lead-in ("…는 이렇다:")
  // whose list went. Done until nothing more goes: a heading over nothing but a lost lead-in has lost what was under it.
  let kept = [...out];
  for (let changed = true; changed; ) {
    const before = kept.length;
    kept = kept.filter((line, i) => {
      if (!line.trim()) return true;
      const next = kept.slice(i + 1).find((l) => l.trim());
      if (headingLike(line)) return !!next && !headingLike(next) && !/^#\s/.test(next);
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
  return text
    .replace(/\[@[a-z0-9_]+\]/g, '')
    .replace(/\{\{[^{}]*\}\}/g, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(GENERAL, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/[*_`]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Lines a model could read as stating a fact: used where a person's words are held to the same eye. */
export const statesFact = (line: string): boolean => hardNumbers(line).length > 0 || REFERENCE.test(line);

/** The line under a title: the writer's, else the plan's; one that says the title over again is none. Pure. */
export function dekOf(title: string, ...lines: string[]): string {
  const bare = (x: string) => x.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
  return lines.map((l) => l.replace(/\[S?\d+\]/g, '').trim()).find((l) => l && bare(l) !== bare(title)) ?? '';
}
