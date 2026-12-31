import { z } from 'zod';
import { config } from '../config.ts';
import { prompts, words } from '../content/index.ts';
import { sql } from '../db.ts';
import { partsNow, SAME_WORDS, setOutAnew } from '../ingest/successors.ts';
import { chatJson, TruncatedError } from '../llm/client.ts';
import { indexArticle } from '../search/indexer.ts';
import { onlyNamed } from '../segment/annex.ts';
import { figureForReader } from '../segment/segmenter.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND, collectionOf, enqueueWrite } from '../tasks/schedule.ts';
import { randomId } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { someOf } from '../util/schema.ts';
import { listingLike, normName } from '../util/text.ts';
import { notOurs } from '../util/tongue.ts';
import { confirmAside, listsWorks, unlessMost } from './aside.ts';
import { ATTACH_REPLY_MAX, attachPassages } from './attach.ts';
import { attachContext } from './context.ts';
import { editionName, settleEditionNames } from './edition-names.ts';
import { relink } from './links.ts';
import { ensureMemo, keepAside, type Memo, namedByMemo } from './memo.ts';
import { scanDocumentForConcepts } from './mentions.ts';
import {
  type Block,
  type Decision,
  fitsOnePage,
  isPage,
  judge,
  KEPT_WITHIN,
  keptPages,
  neededPages,
  recordDecisions,
} from './page-rule.ts';
import { partsKept } from './recut.ts';
import { renameTopic } from './rename.ts';
import { type ConceptProposal, namedAfterSource, resolveConcepts } from './resolve.ts';
import { restatingPassages } from './restated.ts';
import { markCoverageStale } from './stale.ts';
import { untrustedNumbers } from './trust.ts';

/**
 * The planning step: decides which articles a document needs and which segments
 * each one is built from.
 *
 * It runs whenever a document gets a new current version and does three things,
 * in this order, so that as little as possible is redone:
 *   1. Carry evidence forward. A topic that cited a segment which was modified
 *      now cites its successor; a topic that cited a removed segment loses it.
 *      Both become dirty. Topics whose segments all survived are untouched.
 *   2. Place segments that no page holds yet (a new document: all of them; a revision:
 *      only the added ones). Every passage with something to say is carried in full by one
 *      page (page-rule.ts): by the document's overview while the whole fits one page, and
 *      otherwise by section pages, the overview keeping only what is left between them. A
 *      document of a few pages is its overview alone: forty-nine documents had made 436
 *      section pages, and the 34 short ones had made 264 of them, repeating their overview.
 *   3. Check coverage: every segment with something to say belongs to a page.
 *
 * Before any of it the version is read whole (memo.ts), once per version: the planner of a long
 * document is told how the whole is laid out, and after placing, each section is given the
 * passages its own rely on elsewhere in the document (context.ts).
 */

interface Seg {
  id: string;
  ordinal: number;
  kind: string;
  label: string;
  path: string[];
  text: string;
  tokens: number;
  material: boolean;
}

/** The longest a block's title may be: what is longer is cut at a word, as a title that copies a headline whole is. */
export const TITLE_MOST = 120;

/**
 * A text cut to `most` characters at the last word boundary within its last fifth, without a trailing comma or
 * colon: a block's title the planner made too long (it copied a headline whole) is kept shortened, not refused
 * with the rest of the plan. Pure.
 */
export function clipped(text: string, most: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= most) return t;
  const cut = t.slice(0, most);
  const at = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('·'), cut.lastIndexOf(','));
  return (at >= most * 0.8 ? cut.slice(0, at) : cut).replace(/[\s,;:·–—-]+$/, '');
}

const Concept = z.object({
  name: z.string().min(1).max(80),
  aliases: z.array(z.string().max(80)).catch([]),
  summary: z
    .string()
    .catch('')
    .transform((t) => clipped(t, 400)),
  segments: z.array(z.number().int()),
});

const Outline = z.object({
  // Every block the planner considered, each with its judgement (page-rule.ts). A reply without the judgement reads as a page.
  sections: z.array(
    z.object({
      title: z
        .string()
        .min(1)
        .transform((t) => clipped(t, TITLE_MOST)),
      summary: z
        .string()
        .catch('')
        .transform((t) => clipped(t, 400)),
      segments: z.array(z.number().int()),
      page: z.boolean().catch(true),
      aside: z.boolean().catch(false),
      why: z
        .string()
        .catch('')
        .transform((t) => t.slice(0, 300)),
    }),
  ),
  concepts: someOf(Concept).default([]),
  skip: someOf(
    z.object({
      segment: z.number().int(),
      reason: z
        .string()
        .catch('')
        .transform((t) => clipped(t, 200)),
    }),
  ).default([]),
});

const Attach = z.object({
  assign: someOf(
    z.object({
      segment: z.number().int(),
      topic: z.number().int().optional(),
      new: z
        .object({
          title: z
            .string()
            .min(1)
            .transform((t) => clipped(t, TITLE_MOST)),
          summary: z
            .string()
            .catch('')
            .transform((t) => clipped(t, 400)),
        })
        .optional(),
    }),
  ),
  concepts: Outline.shape.concepts,
  skip: Outline.shape.skip,
});

/** How many times a window whose plan did not fit one reply is halved before the plan fails. */
const OUTLINE_HALVINGS = 3;

const Divide = z.object({
  parts: someOf(
    z.object({
      title: z
        .string()
        .min(1)
        .transform((t) => clipped(t, TITLE_MOST)),
      summary: z
        .string()
        .catch('')
        .transform((t) => clipped(t, 400)),
      segments: z.array(z.number().int()),
    }),
  ),
});

/**
 * How much an overview holds of passages that have no page of their own: what one page carries
 * (page-rule.ts, config.compile.pageCarryTokens). The overview writes them out in full, as a page
 * of their own would, so it holds no more than a page can say: beyond that the largest blocks
 * become pages, and a passage in no block goes to the page of its neighbour.
 */
export const overviewHold = (): number => config.compile.pageCarryTokens;

/** Segments as shown to the planner: numbered, with chapter headings as they change, and a mark on those whose numbers were read poorly. */
function render(
  segs: Seg[],
  numberOf: (s: Seg) => number,
  maxChars: number,
  untrusted: Set<string> = new Set(),
): string {
  const out: string[] = [];
  let lastPath = '';
  for (const s of segs) {
    const path = s.path.join(' > ');
    if (path !== lastPath) {
      if (path) out.push(`\n### ${path}`);
      lastPath = path;
    }
    const shown = figureForReader(s.text);
    const text = shown.length > maxChars ? `${shown.slice(0, maxChars)}\n${prompts.outline.cut(s.tokens)}` : shown;
    // A table of contents or an index is marked so: the planner skips it rather than make a page of question titles.
    const marks = [
      untrusted.has(s.id) ? prompts.outline.untrusted : '',
      s.kind === 'tally'
        ? prompts.outline.tally
        : s.kind !== 'figure' && listingLike(s.text)
          ? prompts.outline.listing
          : '',
    ].filter(Boolean);
    out.push(`${prompts.outline.piece(numberOf(s), s.label, s.tokens)}${marks.map((m) => ` ${m}`).join('')}\n${text}`);
  }
  return out.join('\n\n');
}

/** What no page is made of: what the memo found to be about the document itself, the works it cites, and the titles of appendices whose text the file does not have. */
const asideOf = (memo: Memo | null | undefined, segs: readonly Seg[]): Set<string> =>
  new Set([
    ...(memo?.aside ?? []).flatMap((i) => i.segments),
    ...unlessMost(new Set(segs.filter((s) => listsWorks(s.text)).map((s) => s.id)), segs),
    ...segs.filter((s) => onlyNamed(s.text)).map((s) => s.id),
  ]);

function windows(segs: Seg[], budget: number): Seg[][] {
  const out: Seg[][] = [];
  let cur: Seg[] = [];
  let tokens = 0;
  for (const s of segs) {
    if (cur.length && tokens + s.tokens > budget) {
      out.push(cur);
      cur = [];
      tokens = 0;
    }
    cur.push(s);
    tokens += s.tokens;
  }
  if (cur.length) out.push(cur);
  return out;
}

interface SectionPlan {
  title: string;
  summary: string;
  segs: Set<number>; // ordinals
  /** The block it was planned as (page-rule.ts), when its title has since changed (splitOversized). */
  block?: string;
}

/** A block as the planner's windows described it: a page if any window said so, aside if every window did. */
interface BlockPlan extends SectionPlan {
  page: boolean;
  aside: boolean;
  reason: string;
}

/** Give each of these segments (ordinals) to the section that holds its nearest neighbour. */
function placeLeftovers(sections: SectionPlan[], all: Seg[], which: Set<number>): number {
  const owner = new Map<number, SectionPlan>();
  for (const sec of sections) for (const o of sec.segs) if (!owner.has(o)) owner.set(o, sec);
  let placed = 0;
  for (const s of all) {
    if (!which.has(s.ordinal) || owner.has(s.ordinal)) continue;
    let target: SectionPlan | undefined;
    for (let d = 1; d < all.length && !target; d++) target = owner.get(s.ordinal - d) ?? owner.get(s.ordinal + d);
    if (!target) {
      target = { title: words.heading.otherClauses, summary: '', segs: new Set() };
      sections.push(target);
    }
    target.segs.add(s.ordinal);
    owner.set(s.ordinal, target);
    placed++;
  }
  return placed;
}

/** A block of more than this many times what one page carries is divided before it is written. */
export const OVERSIZED = 1.5;

/** A divided block's part: its title, what it covers, and its passages (ordinals). */
export interface Part {
  title: string;
  summary: string;
  segs: Set<number>;
}

/**
 * The parts a model divided a block into, made sound: each passage in one part (the first that names it; one
 * named by none goes with the passage before it, or after it at the start), parts with nothing in them dropped,
 * and parts under one title (or under the block's own) joined. Undefined when fewer than two parts are left:
 * the block is then divided by length (`byLength`). `ordinals` are the block's passages in order; the model
 * numbered them from 1. Pure.
 */
export function soundParts(
  reply: Array<{ title: string; summary: string; segments: number[] }>,
  ordinals: number[],
  blockTitle: string,
): Part[] | undefined {
  const of = new Map<number, number>();
  reply.forEach((p, i) => {
    for (const n of p.segments) {
      const o = ordinals[n - 1];
      if (o !== undefined && !of.has(o)) of.set(o, i);
    }
  });
  if (of.size === 0) return undefined;
  ordinals.forEach((o, k) => {
    if (of.has(o)) return;
    const before = ordinals
      .slice(0, k)
      .reverse()
      .find((x) => of.has(x));
    const after = ordinals.slice(k + 1).find((x) => of.has(x));
    of.set(o, of.get((before ?? after)!)!);
  });
  const byTitle = new Map<string, Part>();
  const parts: Part[] = [];
  const own = normName(blockTitle);
  reply.forEach((p, i) => {
    const segs = ordinals.filter((o) => of.get(o) === i);
    if (segs.length === 0) return;
    const key = normName(p.title);
    const same = byTitle.get(key) ?? (key === own ? parts[0] : undefined);
    if (same) {
      for (const o of segs) same.segs.add(o);
      return;
    }
    const part = { title: p.title.trim(), summary: p.summary.trim(), segs: new Set(segs) };
    byTitle.set(key, part);
    parts.push(part);
  });
  return parts.length >= 2 ? parts : undefined;
}

/** The name byLength gives a part: the block's, and the part's number. */
const NUMBERED = /\s\(\d+\)$/;

/** A block divided by length alone, into runs of about `budget` tokens, numbered: what is left when no model divides it. Pure. */
export function byLength(
  title: string,
  summary: string,
  ordinals: number[],
  tokensOf: (o: number) => number,
  budget: number,
): Part[] {
  const runs: number[][] = [];
  let cur: number[] = [];
  let tokens = 0;
  for (const o of ordinals) {
    const t = tokensOf(o);
    if (cur.length && tokens + t > budget) {
      runs.push(cur);
      cur = [];
      tokens = 0;
    }
    cur.push(o);
    tokens += t;
  }
  if (cur.length) runs.push(cur);
  return runs.map((r, i) => ({ title: runs.length > 1 ? `${title} (${i + 1})` : title, summary, segs: new Set(r) }));
}

/** What a planner is given to read, with a word on the language to answer in where the passages are in another than the wiki's. */
function inOurLanguage(given: string, segs: readonly Seg[]): string {
  // What a picture was read as is in the wiki's language, whatever the document around it is in.
  const text = segs
    .filter((s) => s.kind !== 'figure')
    .map((s) => s.text)
    .join('\n');
  return notOurs(text) ? `${given}\n\n${prompts.outline.foreign}` : given;
}

/** A block longer than one page carries, divided by a model into the parts a reader looks up separately; undefined when it could not be. */
async function divideBlock(
  docTitle: string,
  sec: SectionPlan,
  segs: Seg[],
  budget: number,
  taskId: string,
  untrusted: Set<string>,
): Promise<Part[] | undefined> {
  const local = new Map(segs.map((x, i) => [x.ordinal, i + 1]));
  try {
    const out = await chatJson(
      {
        purpose: 'compile.outline',
        taskId,
        maxTokens: 2000,
        system: prompts.outline.divide.system(budget),
        user: inOurLanguage(
          prompts.outline.divide.user(
            docTitle,
            sec.title,
            sec.summary,
            render(segs, (x) => local.get(x.ordinal)!, 1500, untrusted),
          ),
          segs,
        ),
      },
      Divide,
    );
    return soundParts(
      out.parts,
      segs.map((x) => x.ordinal),
      sec.title,
    );
  } catch (e) {
    log.warn('a block longer than one page carries could not be divided by its subject; divided by length', {
      block: sec.title,
      error: errorMessage(e),
    });
    return undefined;
  }
}

/** Divide blocks whose passages are more than one page carries (OVERSIZED): by their subject where a model can, else by length. */
async function splitOversized(
  docTitle: string,
  sections: SectionPlan[],
  byOrdinal: Map<number, Seg>,
  budget: number,
  taskId: string,
  untrusted: Set<string>,
): Promise<SectionPlan[]> {
  const out: SectionPlan[] = [];
  for (const sec of sections) {
    const ordinals = [...sec.segs].sort((a, b) => a - b);
    const tokensOf = (o: number) => byOrdinal.get(o)?.tokens ?? 0;
    if (ordinals.reduce((n, o) => n + tokensOf(o), 0) <= budget * OVERSIZED) {
      out.push(sec);
      continue;
    }
    const segs = ordinals.map((o) => byOrdinal.get(o)).filter((x): x is Seg => !!x);
    const parts =
      (await divideBlock(docTitle, sec, segs, budget, taskId, untrusted)) ??
      byLength(sec.title, sec.summary, ordinals, tokensOf, budget);
    for (const p of parts)
      out.push({ title: p.title, summary: p.summary, segs: p.segs, block: sec.block ?? sec.title });
  }
  return out;
}

/**
 * How the whole document is laid out, by the labels of its passages, from its memo: what a window
 * of a long document is told of the parts it does not see.
 */
function layoutOf(memo: Memo | undefined, segs: Seg[]): string {
  if (!memo?.parts.length) return '';
  const label = new Map(segs.map((s) => [s.id, s.label]));
  return memo.parts
    .map((p) => {
      const first = label.get(p.segments[0]!) ?? '';
      const last = label.get(p.segments[p.segments.length - 1]!) ?? '';
      return `- ${first === last ? first : `${first} … ${last}`}: ${p.role}`;
    })
    .join('\n');
}

/**
 * Of the passages no page was planned for, those the overview holds: in the document's order, as
 * many as one page carries (`hold`). The rest overflow to their neighbours' pages. What is aside
 * (about the document itself) is always held and takes none of that: the overview reads it last,
 * if there is room (context.ts), owes it no more than a mention, and it is never put on another page.
 */
export function holdForOverview(
  left: Array<{ ordinal: number; tokens: number }>,
  hold: number,
  aside: (ordinal: number) => boolean = () => false,
): { held: number[]; overflow: number[] } {
  const held: number[] = [];
  const overflow: number[] = [];
  let room = hold;
  for (const s of [...left].sort((a, b) => a.ordinal - b.ordinal)) {
    if (aside(s.ordinal)) held.push(s.ordinal);
    else if (s.tokens <= room) {
      held.push(s.ordinal);
      room -= s.tokens;
    } else overflow.push(s.ordinal);
  }
  return { held, overflow };
}

async function fullOutline(
  docTitle: string,
  segs: Seg[],
  taskId: string,
  memo: Memo | undefined,
  untrusted: Set<string>,
): Promise<{
  sections: SectionPlan[];
  concepts: Array<Omit<ConceptProposal, 'segmentIds'> & { ordinals: number[] }>;
  skipped: Set<number>;
  held: Set<number>;
  decisions: Decision[];
  /** Passages it found to be about the document itself which the memo did not mark. */
  about: string[];
}> {
  // A page of its own carries as much as the overview does: more, and it says less of each passage.
  const budget = config.compile.pageCarryTokens;
  const hold = overviewHold();
  const material = segs.filter((s) => s.material);
  const size = prompts.outline.size(
    material.reduce((n, s) => n + s.tokens, 0),
    hold,
  );
  const numberOf = (s: Seg) => s.ordinal + 1;
  const byNumber = new Map(material.map((s) => [numberOf(s), s]));
  const merged = new Map<string, BlockPlan>();
  const concepts = new Map<string, Omit<ConceptProposal, 'segmentIds'> & { ordinals: number[] }>();
  const skipped = new Set<number>();
  const system = prompts.outline.system(budget, hold);

  const wins = windows(material, Math.floor(config.llm.contextTokens * 0.55));
  // A window of a long document sees only its own passages; the memo says how the rest is laid out.
  const layout = wins.length > 1 ? layoutOf(memo, segs) : '';
  const absorb = (out: z.infer<typeof Outline>) => {
    for (const s of out.sections) {
      const key = normName(s.title);
      const seen = merged.get(key);
      const plan = seen ?? {
        title: s.title.trim(),
        summary: s.summary.trim(),
        segs: new Set<number>(),
        page: s.page,
        aside: s.aside,
        reason: s.why.trim(),
      };
      if (seen) {
        plan.page ||= s.page;
        plan.aside &&= s.aside;
        plan.reason ||= s.why.trim();
      }
      for (const n of s.segments) {
        const seg = byNumber.get(n);
        if (seg) plan.segs.add(seg.ordinal);
      }
      if (plan.segs.size) merged.set(key, plan);
    }
    for (const c of out.concepts) {
      const key = normName(c.name);
      const ordinals = c.segments.map((n) => byNumber.get(n)?.ordinal).filter((o): o is number => o !== undefined);
      if (!key || ordinals.length === 0) continue;
      const prev = concepts.get(key);
      if (prev) prev.ordinals.push(...ordinals);
      else
        concepts.set(key, {
          name: c.name.trim(),
          aliases: c.aliases.map((a) => a.trim()).filter(Boolean),
          summary: c.summary.trim(),
          ordinals,
        });
    }
    for (const k of out.skip) {
      const seg = byNumber.get(k.segment);
      if (seg) skipped.add(seg.ordinal);
    }
  };
  // A window whose plan does not fit the reply (a document of many concepts or many short passages) is planned in
  // halves, the second told what the first planned, as a long document's windows are.
  const planWindow = async (win: Seg[], part: number, parts: number, depth: number): Promise<void> => {
    const listed = [...merged.values()].map((s) => `- ${s.title}: ${s.summary}`).join('\n');
    const planned = [layout ? prompts.outline.layout(layout) : '', merged.size ? prompts.outline.planned(listed) : '']
      .filter(Boolean)
      .join('\n\n');
    try {
      absorb(
        await chatJson(
          {
            purpose: 'compile.outline',
            taskId,
            maxTokens: 8000,
            system,
            user: inOurLanguage(
              prompts.outline.user(docTitle, part, parts, size, planned, render(win, numberOf, 6000, untrusted)),
              win,
            ),
          },
          Outline,
        ),
      );
    } catch (e) {
      if (!(e instanceof TruncatedError) || win.length < 2 || depth >= OUTLINE_HALVINGS) throw e;
      log.info('a window of the document was planned in halves: its plan did not fit one reply', {
        document: docTitle,
        passages: win.length,
      });
      const half = Math.ceil(win.length / 2);
      await planWindow(win.slice(0, half), part, parts, depth + 1);
      await planWindow(win.slice(half), part, parts, depth + 1);
    }
  };
  for (let w = 0; w < wins.length; w++) await planWindow(wins[w]!, w + 1, wins.length, 0);
  const byOrdinal = new Map(segs.map((s) => [s.ordinal, s]));
  const tokensOf = (o: number) => byOrdinal.get(o)?.tokens ?? 0;

  // Which blocks become pages (page-rule.ts). What is about the document itself is aside: never a page, held by
  // the overview, read by it last. The memo's marks were confirmed when it was read; the planner's are confirmed
  // here, passage by passage (aside.ts): a block it calls aside that holds a passage of the subject is not one.
  const memoAside = asideOf(memo, segs);
  const plans = [...merged.values()];
  const about: string[] = [];
  const claimed = [...new Set(plans.filter((p) => p.aside).flatMap((p) => [...p.segs]))]
    .map((o) => byOrdinal.get(o)!)
    .filter((x) => !memoAside.has(x.id));
  if (claimed.length) {
    const { confirmed } = await confirmAside(
      docTitle,
      claimed.map((x) => ({ id: x.id, label: x.label, text: x.text })),
      taskId,
    );
    const all = unlessMost(new Set([...memoAside, ...confirmed]), material);
    const added = [...confirmed].filter((id) => all.has(id));
    for (const id of added) memoAside.add(id);
    about.push(...added);
  }
  // A document that fits one page, without what is about itself, is its overview alone (page-rule.ts, 'whole').
  const whole = fitsOnePage(material, memoAside, hold);
  const decisions: Array<Decision & { plan: BlockPlan }> = plans.map((plan) => {
    const block: Block = {
      title: plan.title,
      summary: plan.summary,
      passages: [...plan.segs]
        .sort((a, b) => a - b)
        .map((o) => byOrdinal.get(o)!)
        .map((x) => ({ id: x.id, tokens: x.tokens, figure: x.kind === 'figure' })),
      page: plan.page,
      aside: plan.aside,
      reason: plan.reason,
    };
    return { block, why: judge(block, { aside: memoAside, untrusted, whole }), plan };
  });
  const aside = new Set([
    ...memoAside,
    ...decisions.filter((d) => d.why === 'aside').flatMap((d) => d.block.passages.map((p) => p.id)),
  ]);
  const isAside = (o: number) => aside.has(byOrdinal.get(o)?.id ?? '');

  // A segment that belongs to a block with something to say is not skipped, whatever the model also
  // said; nor is one the memo, written after reading the whole document, says something of (keptFromSkip).
  for (const d of decisions) if (d.why !== 'aside') for (const o of d.plan.segs) skipped.delete(o);
  const kept = keptFromSkip(skipped, (o) => byOrdinal.get(o)?.id, namedByMemo(memo));
  if (kept.length)
    log.info('passages the planner would have skipped are kept: the memo speaks of them', { kept: kept.length });

  // When more is left to the overview than one page carries, the largest blocks left to it become pages.
  const inPages = () => new Set(decisions.filter((d) => isPage(d.why)).flatMap((d) => [...d.plan.segs]));
  let placed = inPages();
  const load = material
    .filter((s) => !skipped.has(s.ordinal) && !placed.has(s.ordinal) && !aside.has(s.id))
    .reduce((n, s) => n + s.tokens, 0);
  const needed = neededPages(
    decisions,
    (d) =>
      [...(d as (typeof decisions)[number]).plan.segs]
        .filter((o) => !placed.has(o) && !isAside(o))
        .reduce((n, o) => n + tokensOf(o), 0),
    load - hold,
  );
  if (needed.length)
    log.info('the overview cannot hold all that was left to it: blocks made pages after all', {
      blocks: needed.length,
    });

  placed = inPages();
  let sections: SectionPlan[] = decisions
    .filter((d) => isPage(d.why))
    .map((d) => ({
      title: d.plan.title,
      summary: d.plan.summary,
      segs: new Set([...d.plan.segs].filter((o) => !isAside(o))),
    }));
  const left = material.filter((s) => !skipped.has(s.ordinal) && !placed.has(s.ordinal));
  const { held, overflow } = holdForOverview(left, hold, isAside);
  if (overflow.length) {
    const moved = placeLeftovers(sections, segs, new Set(overflow));
    log.info('more was left to the overview than one page carries; the rest went to neighbouring pages', {
      held: held.length,
      moved,
    });
  }
  sections = await splitOversized(docTitle, sections, byOrdinal, budget, taskId, untrusted);
  return { sections, concepts: [...concepts.values()], skipped, held: new Set(held), decisions, about };
}

/**
 * Skipping takes a passage out of the wiki: no page, not the overview, not the passages searched
 * for what a document mentions. A planner told what deserves a page of its own tends to skip what
 * does not, rules and tables among them, so a skip is not taken for a passage the memo says
 * something of (what the document is, covers or finds, a date, a term, a reliance). Removes those
 * from `skipped` and returns them.
 */
export function keptFromSkip<K>(skipped: Set<K>, idOf: (k: K) => string | undefined, named: Set<string>): K[] {
  const kept = [...skipped].filter((k) => named.has(idOf(k) ?? ''));
  for (const k of kept) skipped.delete(k);
  return kept;
}

async function markDirty(topicId: string, reason: Record<string, unknown>): Promise<void> {
  await sql`update topics set dirty = true, updated_at = now(), dirty_reasons = dirty_reasons || ${sql.json([reason] as never)} where id = ${topicId}`;
}

/**
 * How a document would be planned now, from scratch, changing nothing but its memo (read if the
 * version has none): its blocks with what the rule decides of each, the pages that would be made
 * and the passages the overview would hold. For the review of pages planned under an earlier
 * rule (fold.ts).
 */
export async function planAgain(
  documentId: string,
  taskId?: string,
): Promise<
  | { versionId: string; decisions: Decision[]; pages: Array<{ title: string; segments: string[] }>; held: string[] }
  | undefined
> {
  const [doc] = await sql<
    { title: string; current_version_id: string | null }[]
  >`select title, current_version_id from documents where id = ${documentId}`;
  if (!doc?.current_version_id) return undefined;
  const segs = await sql<Seg[]>`
    select s.id, vs.ordinal, s.kind, vs.label, vs.path, s.text, s.tokens, s.material
    from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${doc.current_version_id} and s.kind <> 'rows' order by vs.ordinal`;
  if (!segs.some((s) => s.material)) return { versionId: doc.current_version_id, decisions: [], pages: [], held: [] };
  const memo = await ensureMemo(documentId, doc.current_version_id, taskId);
  const plan = await fullOutline(doc.title, segs, taskId ?? '', memo, await untrustedNumbers(segs.map((s) => s.id)));
  const idOf = new Map(segs.map((s) => [s.ordinal, s.id]));
  return {
    versionId: doc.current_version_id,
    decisions: plan.decisions.map(({ block, why }) => ({ block, why })),
    pages: plan.sections.map((sec) => ({
      title: sec.title,
      segments: [...sec.segs].sort((a, b) => a - b).map((o) => idOf.get(o)!),
    })),
    held: [...plan.held].map((o) => idOf.get(o)!),
  };
}

/**
 * A document's section pages, each with its own passages, and whether it stays as it is when the document is
 * planned again (`fixed`): a person wrote in it, locked it, or locked a section of it.
 */
async function standingSections(
  documentId: string,
): Promise<Array<{ id: string; name: string; fixed: boolean; own: string[] }>> {
  return sql<Array<{ id: string; name: string; fixed: boolean; own: string[] }>>`
    select t.id, t.name,
           exists (select 1 from articles a join revisions r on r.id = a.current_revision_id
                   where a.topic_id = t.id and a.status <> 'retired'
                     and ((r.meta ? 'human') or a.ai_mode = 'locked' or exists (select 1 from section_locks l where l.article_id = a.id))) as fixed,
           coalesce(array_agg(te.segment_id order by te.segment_id) filter (where te.origin <> 'context' and te.segment_id is not null), '{}') as own
    from topics t left join topic_evidence te on te.topic_id = t.id
    where t.kind = 'section' and t.status = 'active' and t.document_id = ${documentId}
    group by t.id, t.name order by t.created_at, t.id`;
}

export async function planTask(
  payload: Record<string, unknown>,
  task: { id: string; priority?: number },
): Promise<unknown> {
  const documentId = String(payload.documentId);
  const [doc] = await sql<{ id: string; title: string; current_version_id: string | null }[]>`
    select id, title, current_version_id from documents where id = ${documentId}`;
  if (!doc?.current_version_id) return { skipped: 'no current version' };
  const versionId = doc.current_version_id;

  const all = await sql<Seg[]>`
    select s.id, vs.ordinal, s.kind, vs.label, vs.path, s.text, s.tokens, s.material
    from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${versionId} order by vs.ordinal`;
  // The entries of a long sheet are in the edition, and a page may cite one, but no page is planned from them.
  const current = new Set(all.map((s) => s.id));
  const segs = all.filter((s) => s.kind !== 'rows');
  const byId = new Map(segs.map((s) => [s.id, s]));
  const byOrdinal = new Map(segs.map((s) => [s.ordinal, s]));
  const stats = {
    carried: 0,
    reread: 0,
    dropped: 0,
    cited: 0,
    restated: 0,
    placed: 0,
    held: 0,
    blocks: 0,
    newTopics: 0,
    concepts: 0,
    mentions: 0,
    context: 0,
    // Passages found to hold nothing to learn from: a picture among them leaves the index (search/indexer.ts).
    skipped: 0,
  };

  // The whole version, read once before anything is planned or written from it. Without it
  // (no model, or the reading failed) the document is planned and written as before.
  const memo = await ensureMemo(documentId, versionId, task.id);
  // Passages whose numbers were read poorly: no page is planned on them alone (trust.ts).
  const untrusted = await untrustedNumbers(segs.map((s) => s.id));

  // The document's own page.
  let [docTopic] = await sql<
    { id: string }[]
  >`select id from topics where kind = 'doc' and document_id = ${documentId} and status = 'active'`;
  if (!docTopic) {
    docTopic = { id: randomId('top') };
    await sql`insert into topics (id, kind, document_id, name, name_norm, descriptor) values (${docTopic.id}, 'doc', ${documentId}, ${doc.title}, ${normName(doc.title)}, '')`;
  }

  // 1. Carry evidence forward along the lineage of each segment.
  const stale = await sql<{ topic_id: string; segment_id: string; origin: string }[]>`
    select topic_id, segment_id, origin from topic_evidence where document_id = ${documentId} and not (segment_id = any(${[...current]}))`;
  // A page may cite a passage it holds no evidence for (one search found for it, one an editor gave it, one its
  // evidence moved on from while its rewrite waits for review): what it says of the passage is as out of date.
  // Not a page of changes, which cites earlier wording on purpose.
  const carried = new Set(stale.map((e) => `${e.topic_id} ${e.segment_id}`));
  const citing = (
    await sql<{ topic_id: string; segment_id: string }[]>`
      select distinct a.topic_id, c.segment_id
      from citations c join segments s on s.id = c.segment_id
      join articles a on a.current_revision_id = c.revision_id join topics t on t.id = a.topic_id
      join revisions r on r.id = c.revision_id
      where s.document_id = ${documentId} and not (c.segment_id = any(${[...current]}))
        and a.status <> 'retired' and t.status = 'active' and t.kind <> 'changes'
        -- A clause cited for the value it gave before an amendment is meant as it was (compile/write/amend.ts, earlier).
        and not (coalesce(r.meta->'earlier', '[]'::jsonb) ? c.segment_id)`
  ).filter((c) => !carried.has(`${c.topic_id} ${c.segment_id}`));
  const lineage =
    stale.length || citing.length
      ? await sql<{ prev: string; next: string }[]>`
        select vs.prev_segment_id as prev, vs.segment_id as next
        from version_segments vs join document_versions v on v.id = vs.version_id
        where v.document_id = ${documentId} and vs.prev_segment_id is not null
        order by v.version_seq`
      : [];
  const next = new Map<string, string>();
  for (const l of lineage) if (l.prev !== l.next) next.set(l.prev, l.next);
  const successor = (id: string): string | undefined => {
    let x: string | undefined = id;
    for (let hops = 0; x && !current.has(x) && hops < 50; hops++) x = next.get(x);
    return x && current.has(x) ? x : undefined;
  };
  // A passage of an earlier reading of this same edition has no lineage: the file was read again and cut anew.
  // Where it went is on record (ingest/successors.ts). Its page follows it there, and is written again only when
  // the passage it went to says something else: the same words in another cut are no reason to rewrite a page.
  // (Every reading of fifty files used to mark two thousand lines of evidence as removed, and their pages with them.)
  const gone = [...new Set([...stale, ...citing].map((e) => e.segment_id))].filter((id) => !successor(id));
  const reread = new Map(
    (gone.length
      ? await sql<
          { segment_id: string; successor_id: string; share: number; text: string }[]
        >`select p.segment_id, p.successor_id, p.share, s.text from passage_successors p join segments s on s.id = p.segment_id
          where p.segment_id = any(${gone})`
      : []
    )
      .filter((r) => current.has(r.successor_id))
      .map((r) => [r.segment_id, r]),
  );
  // What its page is told of it: other words, the same words in a table that was none or under other columns, or nothing.
  const newsOf = (from: string): Record<string, unknown> | undefined => {
    const went = reread.get(from);
    if (!went) return undefined;
    const to = { to: went.successor_id, version_id: versionId };
    if (went.share < SAME_WORDS) return { type: 'modified', from, ...to };
    const now = all.find((s) => s.id === went.successor_id);
    const type = now && setOutAnew(went.text, now.text);
    return type ? { type, ...to } : undefined;
  };
  // One cut in several: a page across documents keeps the parts it tells of (compile/recut.ts). The document's own pages
  // are given their passages below, where the new reading is placed.
  const cut = await partsNow(gone);
  const across = new Map(
    (cut.size
      ? await sql<{ id: string; names: string[]; text: string }[]>`
          select t.id, array[t.name] || array(select n.name from topic_names n where n.topic_id = t.id) as names,
                 coalesce((select string_agg(concat_ws(E'\n', r.summary, r.body), E'\n') from articles a join revisions r on r.id = a.current_revision_id
                           where a.topic_id = t.id and a.status <> 'retired'), '') as text
          from topics t
          where t.id = any(${[...new Set(stale.filter((e) => cut.has(e.segment_id)).map((e) => e.topic_id))]})
            and t.kind not in ('doc', 'section', 'changes')`
      : []
    ).map((t) => [t.id, t]),
  );
  if (stale.length) {
    for (const e of stale) {
      const page = across.get(e.topic_id);
      const into = page && cut.get(e.segment_id);
      const parts = into ? partsKept(e.segment_id, into, page) : [];
      for (const p of parts)
        await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values (${e.topic_id}, ${p.id}, ${documentId}, ${e.origin}) on conflict do nothing`;
      if (parts.length) {
        await sql`delete from topic_evidence where topic_id = ${e.topic_id} and segment_id = ${e.segment_id}`;
        for (const p of parts)
          await markDirty(e.topic_id, { type: 'modified', from: e.segment_id, to: p.id, version_id: versionId });
        stats.carried++;
        continue;
      }
      const to = successor(e.segment_id);
      const went = to ? undefined : reread.get(e.segment_id);
      await sql`delete from topic_evidence where topic_id = ${e.topic_id} and segment_id = ${e.segment_id}`;
      if (went) {
        await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values (${e.topic_id}, ${went.successor_id}, ${documentId}, ${e.origin}) on conflict do nothing`;
        const news = newsOf(e.segment_id);
        if (news) await markDirty(e.topic_id, news);
        else stats.reread++;
        stats.carried++;
        continue;
      }
      if (to) {
        // A passage relied on from elsewhere stays that when it is amended: its page owes it no coverage.
        await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values (${e.topic_id}, ${to}, ${documentId}, ${e.origin === 'context' ? 'context' : 'carried'}) on conflict do nothing`;
        await markDirty(e.topic_id, { type: 'modified', from: e.segment_id, to, version_id: versionId });
        stats.carried++;
      } else {
        await markDirty(e.topic_id, { type: 'removed', from: e.segment_id, version_id: versionId });
        stats.dropped++;
      }
    }
  }
  // (The page's writer follows the citation to its successor itself: no evidence is added for it here.)
  for (const c of citing) {
    const to = successor(c.segment_id);
    const went = to ? undefined : reread.get(c.segment_id);
    const news = went && newsOf(c.segment_id);
    // The same words read again: the citation is shown where the passage went (passage_now), and the line stands.
    if (went && !news) continue;
    await markDirty(
      c.topic_id,
      news ??
        (to
          ? { type: 'modified', from: c.segment_id, to, version_id: versionId }
          : { type: 'removed', from: c.segment_id, version_id: versionId }),
    );
  }
  stats.cited = new Set(citing.map((c) => c.topic_id)).size;
  // Passages of other documents that repeat what a clause said before this document's amendments
  // (compile/restated.ts): a page citing one says what the clause no longer does.
  const restating = await restatingPassages(documentId);
  // A page already written with the clause as it now reads beside the passage has taken it in.
  const repeating = (
    restating.length
      ? await sql<{ topic_id: string; segment_id: string; evidence: string[] }[]>`
          select distinct a.topic_id, c.segment_id, r.evidence_segment_ids as evidence
          from citations c join articles a on a.current_revision_id = c.revision_id join topics t on t.id = a.topic_id
          join revisions r on r.id = c.revision_id
          where c.segment_id = any(${[...new Set(restating.map((x) => x.passage))]})
            and a.status <> 'retired' and t.status = 'active' and t.kind <> 'changes'`
      : []
  ).flatMap((c) =>
    restating
      .filter((x) => x.passage === c.segment_id && !c.evidence.includes(x.clause.now.id))
      .map((x) => ({ topic_id: c.topic_id, r: x })),
  );
  for (const { topic_id, r } of repeating) {
    await markDirty(topic_id, {
      type: 'modified',
      from: r.passage,
      to: r.clause.now.id,
      version_id: r.taken[0]!.version_id,
      restated: true,
    });
  }
  stats.restated = new Set(repeating.map((c) => c.topic_id)).size;
  // A section left with pictures only, in a document that has text, has lost its subject: a page written from
  // what remains would be about a photograph. Its pictures go back to be placed with the text they sit in.
  if (segs.some((s) => s.kind !== 'figure' && s.material)) {
    await sql`
      delete from topic_evidence te using topics t
      where t.id = te.topic_id and t.kind = 'section' and t.document_id = ${documentId} and t.status = 'active'
        and not exists (select 1 from topic_evidence x join segments s on s.id = x.segment_id where x.topic_id = t.id and x.origin <> 'context' and s.kind <> 'figure')`;
  }

  // 2. Place segments that no section topic covers.
  const sectionTopics = await sql<{ id: string; name: string; descriptor: string; tokens: number }[]>`
    select t.id, t.name, t.descriptor,
           coalesce((select sum(s.tokens) from topic_evidence te join segments s on s.id = te.segment_id where te.topic_id = t.id and te.origin <> 'context'), 0)::int as tokens
    from topics t where t.kind = 'section' and t.document_id = ${documentId} and t.status = 'active' order by t.created_at, t.id`;
  // Held by a section page, or by the overview (a passage left to it by an earlier plan).
  const covered = new Set(
    (
      await sql<{ segment_id: string }[]>`
        select te.segment_id from topic_evidence te join topics t on t.id = te.topic_id
        where t.kind in ('section', 'doc') and t.document_id = ${documentId} and t.status = 'active' and te.origin <> 'context'`
    ).map((r) => r.segment_id),
  );
  const holdByOverview = async (ids: string[]) => {
    if (ids.length)
      await sql`insert into topic_evidence ${sql(ids.map((segment_id) => ({ topic_id: docTopic!.id, segment_id, document_id: documentId, origin: 'outline' })))} on conflict do nothing`;
  };
  const unplaced = segs.filter((s) => s.material && !covered.has(s.id));
  let proposals: ConceptProposal[] = [];

  const createSection = async (title: string, summary: string, ids: string[]): Promise<string | undefined> => {
    if (ids.length === 0) return undefined;
    const id = randomId('top');
    await sql`insert into topics (id, kind, document_id, name, name_norm, descriptor) values (${id}, 'section', ${documentId}, ${title}, ${normName(title)}, ${summary})`;
    await sql`insert into topic_evidence ${sql(ids.map((segment_id) => ({ topic_id: id, segment_id, document_id: documentId, origin: 'outline' })))} on conflict do nothing`;
    stats.newTopics++;
    stats.placed += ids.length;
    return id;
  };

  // Planned whole the first time, and when it is planned again (replan.ts); otherwise only what a new edition adds
  // is placed, among the pages there are.
  const replanning = payload.replan === true;
  if ((covered.size === 0 && unplaced.length) || replanning) {
    // Planning again, the section pages there are: one a person wrote in or locked stays as it is, with its
    // passages; the others are planned again with the rest of the document, and each new block keeps the page
    // it shares most with (page-rule.ts, keptPages), so that a page keeps its address, its history and its links.
    const standing = replanning ? await standingSections(documentId) : [];
    const fixed = new Set(standing.filter((x) => x.fixed).flatMap((x) => x.own));
    const plan = await fullOutline(
      doc.title,
      fixed.size ? segs.filter((x) => !fixed.has(x.id)) : segs,
      task.id,
      memo,
      untrusted,
    );
    const idsOf = (sec: SectionPlan) => [...sec.segs].sort((a, b) => a - b).map((o) => byOrdinal.get(o)!.id);
    const open = standing.filter((x) => !x.fixed);
    const tokensOfId = (id: string) => byId.get(id)?.tokens ?? 0;
    const keep = keptPages(
      plan.sections.map((sec, i) => ({ key: String(i), passages: idsOf(sec), name: normName(sec.title) })),
      open.map((x) => ({ key: x.id, passages: x.own, name: normName(x.name) })),
      tokensOfId,
    );
    // A page the new plan does not keep is not withdrawn by the agents (fold.ts): it stays as it is, and its passages with it.
    const keptIds = new Set(keep.values());
    const stays = new Set(open.filter((x) => !keptIds.has(x.id)).flatMap((x) => x.own));
    if (replanning) {
      // What the overview held, and the blocks it was told of, are the new plan's to say.
      await sql`delete from topic_evidence where topic_id = ${docTopic.id} and origin <> 'context'`;
      await sql`delete from plan_decisions where document_id = ${documentId}`;
    }
    const made = new Map<string, string>();
    const renamed: string[] = [];
    const names = new Set(standing.map((x) => normName(x.name)));
    for (const [i, sec] of plan.sections.entries()) {
      const ids = idsOf(sec).filter((id) => !stays.has(id));
      if (ids.length === 0) continue;
      const pageId = keep.get(String(i));
      const page = pageId ? open.find((x) => x.id === pageId) : undefined;
      let id: string | undefined;
      if (page) {
        id = page.id;
        const before = new Set(page.own);
        const now = new Set(ids);
        if (before.size !== now.size || ids.some((x) => !before.has(x))) {
          await sql`delete from topic_evidence where topic_id = ${page.id} and origin <> 'context' and not (segment_id = any(${ids}))`;
          await sql`insert into topic_evidence ${sql(ids.map((segment_id) => ({ topic_id: page.id, segment_id, document_id: documentId, origin: 'outline' })))} on conflict do nothing`;
          await sql`update topics set descriptor = ${sec.summary} where id = ${page.id}`;
          await markDirty(page.id, { type: 'replanned', version_id: versionId });
          stats.placed += ids.filter((x) => !before.has(x)).length;
          // A page divided keeps the part that shares most with it, under the name of that part: its old name said
          // more than it now holds. So does a page named by its number in a block divided by length (byLength), a name
          // that says nothing of what it holds. The old name stays one it answers to (rename.ts).
          const share =
            [...before].filter((x) => now.has(x)).reduce((n, x) => n + tokensOfId(x), 0) /
            Math.max(
              1,
              [...before].reduce((n, x) => n + tokensOfId(x), 0),
            );
          const name = normName(sec.title);
          if ((share < KEPT_WITHIN || NUMBERED.test(page.name)) && name !== normName(page.name) && !names.has(name)) {
            renamed.push(...(await renameTopic(page.id, page.name, sec.title)));
            names.add(name);
          }
        }
      } else id = await createSection(sec.title, sec.summary, ids);
      if (id && !made.has(sec.block ?? sec.title)) made.set(sec.block ?? sec.title, id);
    }
    await holdByOverview([...plan.held].map((o) => byOrdinal.get(o)!.id).filter((id) => !stays.has(id)));
    await recordDecisions({ documentId, versionId, taskId: task.id, decisions: plan.decisions, topics: made });
    await keepAside(versionId, plan.about);
    stats.held = plan.held.size;
    stats.blocks = plan.decisions.length;
    for (const o of plan.skipped)
      if (!stays.has(byOrdinal.get(o)!.id)) {
        await sql`update segments set material = false where id = ${byOrdinal.get(o)!.id}`;
        stats.skipped++;
      }
    // The concepts of a document are found when it comes in. Planning it again places its passages, and finds none anew.
    if (!replanning)
      proposals = plan.concepts.map((c) => ({
        name: c.name,
        aliases: c.aliases,
        summary: c.summary,
        segmentIds: [...new Set(c.ordinals)].map((o) => byOrdinal.get(o)!.id),
      }));
    if (renamed.length) {
      try {
        await relink({ articleIds: renamed });
        for (const id of renamed) await indexArticle(id, { refresh: false });
      } catch (e) {
        // The names stand; links and the index catch up when the pages are written again, as they are about to be.
        log.warn('pages renamed by planning again not relinked', { document: documentId, error: errorMessage(e) });
      }
    }
  } else if (unplaced.length) {
    const numberOf = (s: Seg) => s.ordinal + 1;
    const byNumber = new Map(unplaced.map((s) => [numberOf(s), s]));
    const out = await attachPassages({
      passages: unplaced,
      numberOf,
      pages: sectionTopics,
      windowTokens: Math.floor(config.llm.contextTokens * 0.55),
      ask: (passages, pages) =>
        chatJson(
          {
            purpose: 'compile.attach',
            taskId: task.id,
            maxTokens: ATTACH_REPLY_MAX,
            system: prompts.attach.system(config.compile.pageCarryTokens),
            user: inOurLanguage(
              prompts.attach.user(
                doc.title,
                pages.map((p, i) => prompts.attach.page(i + 1, p.name, p.descriptor, p.tokens)).join('\n'),
                render(passages, numberOf, 6000, untrusted),
              ),
              passages,
            ),
          },
          Attach,
        ),
    });
    const fresh = new Map<string, { title: string; summary: string; ids: string[] }>();
    const done = new Set<string>();
    const claimed = new Set<string>();
    for (const a of out.assign) {
      const seg = byNumber.get(a.segment);
      if (!seg || claimed.has(seg.id)) continue;
      claimed.add(seg.id);
      const topic = a.topic ? sectionTopics[a.topic - 1] : undefined;
      if (topic) {
        await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values (${topic.id}, ${seg.id}, ${documentId}, 'outline') on conflict do nothing`;
        await markDirty(topic.id, { type: 'added', to: seg.id, version_id: versionId });
        stats.placed++;
        done.add(seg.id);
      } else if (a.new) {
        const key = normName(a.new.title);
        const f = fresh.get(key) ?? { title: a.new.title.trim(), summary: a.new.summary.trim(), ids: [] };
        f.ids.push(seg.id);
        fresh.set(key, f);
      }
    }
    // A new page proposed for the new edition is held to the same rule as a document's first plan
    // (page-rule.ts): aside, on poorly read numbers alone, or short, its passages go to the overview with the rest.
    const memoAside = asideOf(memo, segs);
    const blocks: Decision[] = [];
    const made = new Map<string, string>();
    for (const f of fresh.values()) {
      const block: Block = {
        title: f.title,
        summary: f.summary,
        passages: f.ids.map((id) => ({ id, tokens: byId.get(id)!.tokens, figure: byId.get(id)!.kind === 'figure' })),
        page: true,
        aside: false,
        reason: '',
      };
      const why = judge(block, { aside: memoAside, untrusted });
      blocks.push({ block, why });
      if (!isPage(why)) continue;
      const topicId = await createSection(f.title, f.summary, f.ids);
      if (topicId) made.set(f.title, topicId);
      for (const id of f.ids) done.add(id);
    }
    await recordDecisions({ documentId, versionId, taskId: task.id, decisions: blocks, topics: made });
    stats.blocks = blocks.length;
    const asked = new Set(
      out.skip.map((k) => byNumber.get(k.segment)?.id).filter((id): id is string => !!id && !done.has(id)),
    );
    keptFromSkip(asked, (id) => id, namedByMemo(memo));
    for (const id of asked) {
      await sql`update segments set material = false where id = ${id}`;
      done.add(id);
      stats.skipped++;
    }
    // Anything the model neither placed nor skipped is the overview's, as far as the overview reads;
    // beyond that it goes to the page of its neighbour.
    const [{ tokens: alreadyHeld } = { tokens: 0 }] = await sql<{ tokens: number }[]>`
      select coalesce(sum(s.tokens), 0)::int as tokens from topic_evidence te join segments s on s.id = te.segment_id
      where te.topic_id = ${docTopic.id} and te.origin <> 'context' and te.segment_id = any(${[...current]}) and not (te.segment_id = any(${[...memoAside]}))`;
    const left = unplaced.filter((s) => !done.has(s.id));
    const asideOrdinals = new Set(left.filter((s) => memoAside.has(s.id)).map((s) => s.ordinal));
    const { held } = holdForOverview(left, overviewHold() - alreadyHeld, (o) => asideOrdinals.has(o));
    const toOverview = left.filter((s) => held.includes(s.ordinal));
    await holdByOverview(toOverview.map((s) => s.id));
    for (const s of toOverview) {
      await markDirty(docTopic.id, { type: 'added', to: s.id, version_id: versionId });
      done.add(s.id);
    }
    stats.held = toOverview.length;
    const owner = new Map(
      (
        await sql<{ segment_id: string; topic_id: string }[]>`
          select te.segment_id, te.topic_id from topic_evidence te join topics t on t.id = te.topic_id
          where t.kind = 'section' and t.document_id = ${documentId} and t.status = 'active' and te.origin <> 'context'`
      ).map((r) => [r.segment_id, r.topic_id]),
    );
    for (const s of unplaced) {
      if (done.has(s.id)) continue;
      let target: string | undefined;
      for (let d = 1; d < segs.length && !target; d++) {
        target = owner.get(byOrdinal.get(s.ordinal - d)?.id ?? '') ?? owner.get(byOrdinal.get(s.ordinal + d)?.id ?? '');
      }
      if (!target) continue;
      await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values (${target}, ${s.id}, ${documentId}, 'outline') on conflict do nothing`;
      await markDirty(target, { type: 'added', to: s.id, version_id: versionId });
      stats.placed++;
    }
    proposals = out.concepts
      .map((c) => ({
        name: c.name.trim(),
        aliases: c.aliases,
        summary: c.summary,
        segmentIds: c.segments.map((n) => byNumber.get(n)?.id).filter((x): x is string => !!x),
      }))
      .filter((c) => c.segmentIds.length);
  }

  // Each section is given what its passages rely on elsewhere in the document, as the memo of this version says.
  if (memo) stats.context = (await attachContext(documentId, versionId, memo)).topics.length;

  // Section topics left without evidence of their own have nothing to say any more.
  const emptied = await sql<{ id: string }[]>`
    update topics t set status = 'retired', dirty = true, updated_at = now()
    where t.kind = 'section' and t.document_id = ${documentId} and t.status = 'active'
      and not exists (select 1 from topic_evidence te where te.topic_id = t.id and te.origin <> 'context')
    returning t.id`;

  // 3. Concepts shared with other documents.
  if (proposals.length) {
    const r = await resolveConcepts(
      documentId,
      proposals.filter((p) => p.segmentIds.every((id) => byId.has(id))),
      task.id,
    );
    stats.concepts = r.topicIds.length;
  }
  // A concept made from other documents before this one came in, under this one's title.
  await namedAfterSource(documentId, task.id);
  // Concepts defined by other documents that this one talks about.
  stats.mentions = (await scanDocumentForConcepts(documentId)).length;

  // A page describing what each revision changed. Every version after the first gets
  // one, not only the newest: when several versions arrive together their plan
  // tasks collapse into one, and the amendments in between are still history.
  const revised = await sql<{ id: string; issued: string | null; rule_no: string | null; seq: number }[]>`
    select v.id, coalesce(v.issued_date, v.effective_date)::text as issued, v.meta->'header'->>'rule_no' as rule_no, v.version_seq as seq
    from document_versions v
    where v.document_id = ${documentId} and (v.status = 'linked' or v.id = ${versionId})
      and exists (select 1 from document_versions p where p.document_id = v.document_id and p.status = 'linked' and p.version_seq < v.version_seq)
      and not exists (select 1 from topics t where t.kind = 'changes' and t.version_id = v.id)
    order by v.version_seq`;
  // Named after its edition, and never after another such page of this document (compile/edition-names.ts).
  if (revised.length) await settleEditionNames([documentId]);
  const taken = new Set(
    revised.length
      ? (
          await sql<
            { name_norm: string }[]
          >`select name_norm from topics where kind = 'changes' and status = 'active' and document_id = ${documentId}`
        ).map((r) => r.name_norm)
      : [],
  );
  for (const ver of revised) {
    const name = editionName({ date: ver.issued, ruleNo: ver.rule_no, seq: ver.seq }, taken);
    taken.add(normName(name));
    await sql`insert into topics (id, kind, document_id, version_id, name, name_norm, descriptor)
              values (${randomId('top')}, 'changes', ${documentId}, ${ver.id}, ${name}, ${normName(name)}, '')`;
  }
  await markDirty(docTopic.id, { type: 'replanned', version_id: versionId });
  await sql`update document_versions set status = 'linked' where id = ${versionId}`;

  // Everything dirty that depends on this document is rebuilt. Concept topics
  // touched through carried evidence are included by the dirty flag.
  const dirty = await sql<{ id: string; kind: string }[]>`
    select distinct t.id, t.kind from topics t
    where t.dirty and (t.document_id = ${documentId} or exists (select 1 from topic_evidence te where te.topic_id = t.id and te.document_id = ${documentId})
                       or t.id = any(${[...emptied.map((e) => e.id), ...citing.map((c) => c.topic_id), ...repeating.map((c) => c.topic_id)]}))`;
  // A plan run as upkeep (a document read whole after the fact, context.ts) queues the document's
  // own pages as upkeep too. Pages across documents keep their own rules for when to be written.
  const upkeep = (task.priority ?? 0) >= BAND.upkeep;
  for (const t of dirty) await enqueueWrite(t.id, {}, upkeep && t.kind !== 'concept' ? { band: BAND.upkeep } : {});

  // Which page holds which passage has changed: what is carried of the document is measured again (coverage.ts).
  await markCoverageStale([documentId]);
  // The passages are indexed with the names of the sections written from them (search/indexer.ts, aboutOf): again, now that those are settled.
  if (stats.placed || stats.newTopics || stats.carried || stats.skipped)
    await enqueue(
      'index_document',
      documentId,
      { documentId },
      { priority: BAND.index, scope: await collectionOf(documentId) },
    );
  return { ...stats, segments: segs.length, unplaced: unplaced.length, queued: dirty.length };
}
