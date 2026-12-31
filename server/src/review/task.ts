/**
 * A review of a proposal by an agent of another perspective (task kind 'review').
 *
 * The reviewer is shown the sentences the change added or altered, and those it took out, with
 * the passages they cite and, as its dispositions ask (agents/params.ts, reviewParams), passages
 * of other documents found by searching for each claim: by meaning (the passages nearest the
 * claim's own) and by words. It answers in a fixed form, and nothing it says is taken on its word:
 *
 *   - a claim, passage or quote it names must be one it was shown; a counter-passage's quote must
 *     be found in that passage word for word, or the counter-passage is not counted;
 *   - that a sentence is not in its passages, or says more than they do, is put to the same verifier as
 *     every line the writer wrote (compile/write/verify.ts, verify): where it quotes the words that bear the
 *     sentence out, the sentence stands and the remark is dropped. A reviewer with nothing to find finds
 *     fault with wording: before, one sound sentence in six was taken out on such remarks. Where the verifier
 *     does not find it either, the words that bear the sentence out are asked for (social/borne.ts), and it goes only
 *     when there are none: of 168 sentences the two had taken out of one wiki, one in seven stood in its passage;
 *   - a condition a sentence is said to leave out is no remark where the sentence beside it tells it;
 *   - a fix goes through the verifier as well; a fix it drops is not applied.
 *
 * What follows from what stood is decided by review/outcome.ts. A review runs at most as many
 * rounds as the reviewer's profile allows (a later round looks only at what the round before
 * changed), within its tokens per review and REVIEW_MAX_MS, and stops when the text goes back and
 * forth or when passages contradict a claim an earlier review of this page settled: those are left
 * to a person. Every round is stored as it was (proposal_reviews), the proposal is changed only by
 * verified fixes, and the publishing policy has the last word (review/decide.ts).
 *
 * What may be shown: a passage found by search comes only from a document every reader of the
 * proposal may read (its audience is one the proposal requires, its level no higher), and only
 * from the reviewer's scope. So the review adds nothing a reader of the page could not read.
 */
import { z } from 'zod';
import { logDone, report, type Subject } from '../agents/activity.ts';
import { taskTokens, workingAs } from '../agents/current.ts';
import { type MemoryEntry, remember, searchedClean, settledBefore } from '../agents/memory.ts';
import { type ReviewParams, reviewParams } from '../agents/params.ts';
import type { Profile } from '../agents/profiles.ts';
import { inScope } from '../agents/scope.ts';
import { support } from '../compile/amend.ts';
import { baseRevision, loadProposal, type ProposalRow } from '../compile/approve.ts';
import { type Claim, claimChange, claimKey, plain } from '../compile/change.ts';
import { brokenAtQuote } from '../compile/claims.ts';
import { indexNearness } from '../compile/discover.ts';
import { citedIds, resolveIn } from '../compile/markup.ts';
import { fingerprint } from '../compile/proposals.ts';
import { leadFromBody, withoutEmptyHeadings } from '../compile/shape.ts';
import { unspoken } from '../compile/unspoken.ts';
import { passagesAsEvidence, renderEvidence } from '../compile/write/evidence.ts';
import { setCites } from '../compile/write/lines.ts';
import { placeShown } from '../compile/write/place.ts';
import type { DocInfo, Ev } from '../compile/write/types.ts';
import { verify } from '../compile/write/verify.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson, modelFor, TruncatedError } from '../llm/client.ts';
import { stopIfPaused } from '../pause.ts';
import { os } from '../search/os.ts';
import { INDEX } from '../search/schema.ts';
import { whatBears } from '../social/borne.ts';
import type { TaskRow } from '../tasks/queue.ts';
import { randomId } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { someOf } from '../util/schema.ts';
import { afterFix } from './after-fix.ts';
import { approveIfAllowed } from './decide.ts';
import {
  disputedAgain,
  type FixAction,
  type Issue,
  type ItemOutcome,
  itemOutcome,
  pingPong,
  type ReviewOutcome,
  reviewOutcome,
  reviewPassed,
  type Stopped,
} from './outcome.ts';
import {
  asWritten,
  inWords,
  namesPassage,
  placeIn,
  replaceClaim,
  saysSomething,
  toldBeside,
  wordForWord,
} from './sentences.ts';
import { settle } from './settle.ts';

/** The longest one review may take, whatever the reviewer's profile says. */
export const REVIEW_MAX_MS = 10 * 60_000;
/** Rounds a review can have at most: past two, rounds have not settled what the first two did not. */
export const REVIEW_MAX_ROUNDS = 3;
/** Sentences a change took out that one review looks at. */
const REMOVED_SHOWN = 10;
const REPLY_MAX = 6000;
/** Remarks that say a sentence is not in its passages, or not so: the verifier's question, put to it again. */
const DOUBTS: ReadonlySet<Issue> = new Set(['unsupported', 'overstated']);
/** How much of a sentence the words found for it say, at the least. */
const BORNE_MIN = 0.5;
/** What the verifier leaves in place of a line it could not bear out: the passage itself. */
const SHOWN_WHOLE = /^\{\{원문:/;

const ISSUES = ['unsupported', 'contradicted', 'missing_condition', 'overstated', 'removal_unjustified'] as const;
const ACTIONS = ['remove', 'replace', 'both', 'none', 'ask'] as const;

const Reply = z.object({
  items: someOf(
    z.object({
      claim: z.string(),
      issue: z.enum(ISSUES),
      severity: z.enum(['major', 'minor']).catch('minor'),
      evidence: z.array(z.string()).catch([]),
      counter: z.array(z.string()).catch([]),
      quote: z.string().catch(''),
      condition: z.string().catch(''),
      fix: z
        .object({ action: z.enum(ACTIONS).catch('none'), text: z.string().catch('') })
        .catch({ action: 'none', text: '' }),
      why: z.string().catch(''),
    }),
  ),
});

/**
 * A question of many sentences whose answer does not fit one reply is asked again in halves, down to one sentence: a
 * reviewer that finds something in most of them says so at length, and a cut answer had the whole review thrown away.
 * The sentences keep their numbers, so the halves' answers are one answer.
 */
export async function askHalving<L, T>(lines: L[], ask: (lines: L[], calls: number) => Promise<T[]>): Promise<T[]> {
  const inHalves = async (asked: L[], calls: number): Promise<T[]> => {
    try {
      return await ask(asked, calls);
    } catch (e) {
      if (!(e instanceof TruncatedError) || asked.length < 2) throw e;
      const half = Math.ceil(asked.length / 2);
      const answers = await Promise.all([inHalves(asked.slice(0, half), 2), inHalves(asked.slice(half), 2)]);
      return answers.flat();
    }
  };
  return inHalves(lines, 1);
}

/** One problem as stored and shown (proposal_reviews.items). Segment ids, never passage text. */
export interface ReviewItem {
  id: string;
  claim: string;
  claim_key: string;
  /** A sentence the change took out, not one it added. */
  removed: boolean;
  issue: Issue;
  severity: 'major' | 'minor';
  evidence: string[];
  counter: string[];
  /** The counter-passage's words as found in it (checked by code). */
  quote: string | null;
  missing_condition: string | null;
  fix: { action: FixAction; text: string | null; applied: boolean };
  outcome: ItemOutcome | null;
  resolved: boolean;
  why: string;
}

interface Shown {
  ev: Ev[];
  docs: Map<string, DocInfo>;
  /** Ids of passages found by search, not cited by the page. */
  found: Set<string>;
}

const normal = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Documents every reader of the proposal may read, in the reviewer's scope: where counter-evidence may come from. */
async function searchable(p: Pick<ProposalRow, 'required_audiences' | 'level'>, reviewer: Profile): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    select d.id from documents d
    where d.current_version_id is not null and readers_of(d.audience_id) = any(${p.required_audiences}) and d.level <= ${p.level} ${inScope(reviewer.scope)}`;
  return rows.map((r) => r.id);
}

/** Passages of other documents that may bear on a claim: nearest its own passages by meaning, and (a second search) by its words. */
async function searchCounter(claim: Claim, own: Ev[], allowed: string[], params: ReviewParams): Promise<string[]> {
  if (allowed.length === 0 || params.searchesPerClaim === 0) return [];
  const ownDocs = [...new Set(own.map((e) => e.document_id))];
  const only = allowed.filter((d) => !ownDocs.includes(d));
  if (only.length === 0) return [];
  const out = new Set<string>();
  const vectors = [...(await indexNearness.vectorsOf(claim.cites)).values()];
  if (vectors.length) {
    const near = await indexNearness.nearest(vectors.slice(0, 2), { exclude: ownDocs, only, k: params.perSearch });
    for (const hits of near) for (const h of hits.slice(0, params.perSearch)) out.add(h.segment_id);
  }
  if (params.searchesPerClaim >= 2) {
    const res = await os<{ hits: { hits: Array<{ _source: { segment_id: string } }> } }>(
      'POST',
      `/${INDEX.passages}/_search`,
      {
        size: params.perSearch,
        _source: ['segment_id'],
        query: {
          bool: {
            must: [{ match: { text: claim.text } }],
            filter: [{ term: { type: 'segment' } }, { terms: { document_id: only } }],
          },
        },
      },
    );
    for (const h of res.hits.hits) out.add(h._source.segment_id);
  }
  return [...out].slice(0, params.perSearch * 2);
}

/** What the verifier makes of a reviewer's remarks and fixes, by the ids of the remarks. */
interface Weighed {
  /** The sentence stands: its words were found in its passages. */
  sound: Set<string>;
  /** The sentence is not in its passages by the verifier's reading either. */
  unfounded: Set<string>;
  /** The verifier gave no verdict on the sentence (a broken reply): it stays, and the remark waits for a person. */
  unanswered: Set<string>;
  /** What to put in the sentence's place: the reviewer's fix where it passed, else the verifier's own wording. */
  wording: Map<string, string>;
}

/**
 * The remarks that say a sentence is not in its passages, and the fixes, put to the verifier in one go. Null when it
 * could not be asked: nothing is then changed on a reviewer's word alone.
 */
async function weigh(
  items: Array<ReviewItem & { claimObj: Claim }>,
  text: { summary: string; body: string },
  shown: Shown,
  title: string,
  taskId: string,
): Promise<Weighed | null> {
  const out: Weighed = { sound: new Set(), unfounded: new Set(), unanswered: new Set(), wording: new Map() };
  const words = new Map(shown.ev.map((e) => [e.id, e.text]));
  const doubted = items.flatMap((i) => {
    const line = !i.removed && DOUBTS.has(i.issue) ? asWritten(text, i.claimObj) : null;
    if (!line) return [];
    // A contents list copied item by item was taken out whole in one review of five: "the passage only names it".
    if (wordForWord(line, words)) {
      out.sound.add(i.id);
      return [];
    }
    return [{ id: i.id, line, place: placeIn(text, i.claimObj) }];
  });
  const fixes = items
    .filter((i) => !out.sound.has(i.id) && (i.fix.action === 'replace' || i.fix.action === 'both') && i.fix.text)
    .map((i) => ({
      id: i.id,
      line: resolveIn(i.fix.text!, shown.ev).text.trim(),
      before: i.claim,
      place: placeIn(text, i.claimObj),
    }))
    .filter((f) => !namesPassage(f.line, f.before) && !brokenAtQuote(f.line, f.before));
  const asked = [...doubted, ...fixes];
  if (asked.length === 0) return out;
  // The page's own passages, where a wrong citation is put right, and of those found by search the ones a fix cites.
  const cites = new Set(asked.flatMap((a) => citedIds(a.line)));
  const ev = shown.ev.filter((e) => !shown.found.has(e.id) || cites.has(e.id));
  const checked = await verify(
    asked.map((a) => a.line),
    '',
    ev,
    shown.docs,
    new Set(),
    taskId,
    false,
    asked.map((a) => a.place),
  );
  if (checked.stats.failed) return null;
  const stands = (k: number): string | null => {
    const line = checked.lines[k];
    return line && !SHOWN_WHOLE.test(line) && citedIds(line).length > 0 ? line : null;
  };
  doubted.forEach(({ id, line }, k) => {
    const now = stands(k);
    if (checked.unanswered.has(k)) out.unanswered.add(id);
    else if (!now) out.unfounded.add(id);
    else if (claimKey(now) !== claimKey(line)) out.wording.set(id, now);
    // The words stand; where they stood on the wrong passage, they are given the right one.
    else if (citedIds(now).some((s) => !citedIds(line).includes(s))) out.wording.set(id, now);
    else out.sound.add(id);
  });
  // Neither finds the sentence in its passages. Asked for the words it stands on, a small model finds some it had passed
  // over, and code finds them in the passage or does not.
  const lost = doubted.filter((d) => out.unfounded.has(d.id));
  if (lost.length) {
    const borne = await whatBears(
      lost.map((d) => plain(d.line)),
      { ev, docs: shown.docs },
      { purpose: 'review.borne', taskId },
    ).catch((e) => {
      log.warn('review: the words a sentence stands on could not be asked for', { error: errorMessage(e) });
      return null;
    });
    lost.forEach(({ id, line }, k) => {
      const by = borne?.get(k);
      if (by?.is !== 'told' || support(plain(line), by.quote) < BORNE_MIN) return;
      out.unfounded.delete(id);
      if (citedIds(line).includes(by.id)) out.sound.add(id);
      else out.wording.set(id, setCites(line, [...citedIds(line), by.id]));
    });
  }
  fixes.forEach(({ id }, k) => {
    const now = stands(doubted.length + k);
    if (now && !out.sound.has(id)) out.wording.set(id, now);
  });
  // A reviewer reads the passages, and mends a line in their words: "the places in section 3(1)".
  const mended = [...out.wording.keys()];
  if (mended.length && [...shown.docs.values()].some((d) => d.kept)) {
    const said = await unspoken(
      mended.map((id) => out.wording.get(id)!),
      { documents: [...shown.docs.keys()], name: title },
      taskId,
    );
    mended.forEach((id, k) => {
      if (said.texts[k]) out.wording.set(id, said.texts[k]);
      else out.wording.delete(id);
    });
  }
  return out;
}

/** The sources as the reviewer reads them: the cited passages as the writer was shown them, then those found by search, marked so. */
function renderShown(s: Shown): string {
  const cited = s.ev.filter((e) => !s.found.has(e.id));
  const found = s.ev.filter((e) => s.found.has(e.id));
  // Numbered in one sequence: cited first, then found, as the reviewer's [S] numbers.
  const parts = [renderEvidence(cited, s.docs)];
  found.forEach((e, k) => {
    const title = s.docs.get(e.document_id)?.title || prompts.evidence.unnamed;
    parts.push(`[S${cited.length + k + 1}] (${prompts.review.found}) ${title} — ${e.label}\n${e.shown}`);
  });
  return parts.filter(Boolean).join('\n\n');
}

export async function reviewTask(payload: Record<string, unknown>, task: TaskRow): Promise<unknown> {
  const id = String(payload.proposal ?? task.key);
  const p = await loadProposal(id);
  if (p?.status !== 'pending') return { skipped: 'decided' };
  const [meta] = await sql<{ review_stage: string; review_rounds: number; author_profile_id: string | null }[]>`
    select review_stage, review_rounds, author_profile_id from proposals where id = ${id}`;
  if (meta?.review_stage !== 'in_review') return { skipped: 'not in review' };
  const reviewer = await workingAs();
  const subject: Subject = {
    type: 'article',
    id: p.article_id,
    title: p.title,
    required: p.required_audiences,
    level: p.level,
  };
  report('verifying', { subject });
  // Never one's own work, and only an agent allowed to review (the command line works as the default agent).
  if (reviewer.id === meta.author_profile_id || !reviewer.roles.includes('review')) {
    await storeRound(p, reviewer, task, 1, {
      outcome: 'unreviewed',
      stopped: null,
      items: [],
      stats: { why: reviewer.id === meta.author_profile_id ? 'own_work' : 'not_a_reviewer' },
    });
    await sql`update proposals set review_stage = 'held' where id = ${id} and review_stage = 'in_review'`;
    const left = await settle(id);
    return { proposal: id, outcome: 'unreviewed', published: left.published, why: left.why ?? 'settled' };
  }

  const r = await runReview(p, reviewer, task, {
    authorProfileId: meta.author_profile_id,
    roundsBefore: meta.review_rounds ?? 0,
    dry: false,
  });
  const { outcome, text, cited, all, memory, round, stopped, totals } = r;
  const changed = text.summary !== p.summary || text.body !== p.body;
  if (changed) {
    const segs = [...cited].filter((s) => `${text.summary}\n${text.body}`.includes(`[@${s}]`));
    const docRows = await sql<
      { id: string; document_id: string }[]
    >`select id, document_id from segments where id = any(${segs})`;
    const docs = [...new Set(docRows.map((x) => x.document_id))].sort();
    const sources = await sql<
      { document_id: string; version_id: string | null }[]
    >`select id as document_id, current_version_id as version_id from documents where id = any(${docs}) order by title`;
    // Its links and what its record says about its lines follow the new words: they are published with them.
    const { links, meta: kept } = afterFix(p, text);
    await sql`
      update proposals set summary = ${text.summary}, body = ${text.body}, evidence_segment_ids = ${segs}, evidence_document_ids = ${docs},
                           fingerprint = ${fingerprint({ title: p.title, summary: text.summary, body: text.body })}, sources = ${sql.json(sources as never)},
                           links = ${sql.json(links as never)}, meta = ${sql.json(kept as never)}
      where id = ${id} and status = 'pending'`;
  }
  await sql`
    update proposals set review_rounds = review_rounds + ${round}, review_stage = ${outcome === 'held' || outcome === 'ask_person' || outcome === 'unreviewed' ? 'held' : 'reviewed'},
                         stats = stats || ${sql.json({ review: { outcome, rounds: round, stopped, ...totals } } as never)}
    where id = ${id}`;
  try {
    await remember(memory);
  } catch (e) {
    log.warn('review: memory not kept', { proposal: id, error: errorMessage(e) });
  }
  const fresh = (await loadProposal(id))!;
  const decision =
    fresh.status === 'pending'
      ? await approveIfAllowed(fresh, {
          authorProfileId: meta.author_profile_id,
          reviewer,
          passed: reviewPassed(outcome),
        })
      : { published: null, why: 'decided' };
  // A review that did not pass, with nobody having asked to see the change: the policy settles it (review/settle.ts).
  const left =
    !decision.published && fresh.status === 'pending' && !reviewPassed(outcome)
      ? await settle(id).catch((e) => {
          log.warn('review: the proposal was not settled', { proposal: id, error: errorMessage(e) });
          return null;
        })
      : null;
  logDone('verified', { subject, facts: [['evidence', all.length]] });
  return {
    proposal: id,
    outcome,
    rounds: round,
    stopped,
    items: all.length,
    published: decision.published ?? left?.published ?? null,
    why: left?.published ? 'settled' : decision.why,
    ...(left ? { taken: left.taken, ...(left.why ? { not_settled: left.why } : {}) } : {}),
    ...totals,
  };
}

export interface ReviewRun {
  outcome: ReviewOutcome;
  text: { summary: string; body: string };
  cited: Set<string>;
  all: ReviewItem[];
  memory: MemoryEntry[];
  round: number;
  stopped: Stopped | null;
  totals: {
    searched: number;
    found: number;
    skipped_known: number;
    discarded: number;
    claims: number;
    claims_changed: number;
  };
}

/**
 * The rounds of one review. `dry` (a trial, agents/trial.ts): the same reading, searches and
 * checks, and nothing written: no round stored, no memory, nothing taken as already searched.
 */
export async function runReview(
  p: ProposalRow,
  reviewer: Profile,
  task: Pick<TaskRow, 'id'>,
  o: { authorProfileId: string | null; roundsBefore: number; dry: boolean },
): Promise<ReviewRun> {
  const id = p.id;
  const meta = { author_profile_id: o.authorProfileId, review_rounds: o.roundsBefore };
  const params = reviewParams(reviewer.dispositions);
  const maxRounds = Math.min(REVIEW_MAX_ROUNDS, reviewer.limits.reviewRounds);
  const base = await baseRevision(p.base_revision_id);
  const allowed = await searchable(p, reviewer);
  const settled = await settledBefore(p.topic_id);
  const started = Date.now();
  let text = { summary: p.summary, body: p.body };
  const cited = new Set(p.evidence_segment_ids);
  const takenOut = new Set<string>();
  const all: ReviewItem[] = [];
  const memory: MemoryEntry[] = [];
  const perm = { required_audiences: p.required_audiences, level: p.level };
  let focus: Set<string> | null = null;
  let stopped: Stopped | null = null;
  let reviewed = false;
  let complete = true;
  let round = 0;
  const totals = { searched: 0, found: 0, skipped_known: 0, discarded: 0, claims: 0, claims_changed: 0 };

  while (round < maxRounds) {
    round++;
    if (Date.now() - started > REVIEW_MAX_MS) {
      stopped = 'time';
      complete = false;
      break;
    }
    if (reviewer.limits.reviewTokens > 0 && (await taskTokens(task.id)) >= reviewer.limits.reviewTokens) {
      stopped = 'cost';
      complete = false;
      break;
    }
    const earlier = new Set(takenOut);
    const change = claimChange(base, text);
    const reading = text;
    const added = change.added.filter((c) => (!focus || focus.has(c.key)) && saysSomething(reading, c));
    const chosen = added.slice(0, params.claims);
    const removed = round === 1 ? change.removed.filter((c) => c.cites.length > 0).slice(0, REMOVED_SHOWN) : [];
    if (round === 1) totals.claims_changed = change.added.length;
    if (chosen.length === 0 && removed.length === 0) break;
    totals.claims += chosen.length;

    // The passages: what the claims cite, then what the searches find.
    const own = await passagesAsEvidence([...new Set([...chosen, ...removed].flatMap((c) => c.cites))]);
    const known = o.dry
      ? new Set<string>()
      : await searchedClean(
          reviewer.id,
          chosen.map((c) => c.key),
        );
    const found: string[] = [];
    for (const c of chosen.slice(0, params.searchedClaims)) {
      if (known.has(c.key)) {
        totals.skipped_known++;
        continue;
      }
      let hits: string[] = [];
      try {
        hits = await searchCounter(
          c,
          own.ev.filter((e) => c.cites.includes(e.id)),
          allowed,
          params,
        );
      } catch (e) {
        log.warn('review: counter-evidence search failed', { proposal: id, error: errorMessage(e) });
      }
      totals.searched++;
      totals.found += hits.length;
      memory.push({
        profile_id: reviewer.id,
        kind: 'checked',
        topic_id: p.topic_id,
        proposal_id: id,
        claim_key: c.key,
        segment_ids: hits,
        document_ids: [],
        data: { found: hits.length },
        source: 'review',
        task_id: task.id,
        ...perm,
      });
      found.push(...hits.filter((h) => !own.ev.some((e) => e.id === h)));
    }
    const extra = await passagesAsEvidence([...new Set(found)]);
    // A passage found by search is checked again here against the permission rule, whatever the index said.
    const fit = new Set(allowed);
    const shown: Shown = {
      ev: [...own.ev, ...extra.ev.filter((e) => fit.has(e.document_id))],
      docs: new Map([...own.docs, ...extra.docs]),
      found: new Set(extra.ev.filter((e) => fit.has(e.document_id)).map((e) => e.id)),
    };
    const numberOf = new Map(shown.ev.map((e, i) => [e.id, i + 1]));
    const label = (c: Claim) =>
      c.cites
        .map((s) => numberOf.get(s))
        .filter(Boolean)
        .map((n) => `S${n}`)
        .join(', ');
    // A row is read with its columns' names (inWords); what its table is of, and a list, stands above it on the page.
    const lines = [
      ...chosen.map((c, i) => ({
        gone: false,
        text: prompts.review.claim(i + 1, inWords(reading, c), label(c)),
        at: placeShown({ under: placeIn(reading, c)?.under ?? [], columns: [] }),
      })),
      ...removed.map((c, i) => ({
        gone: true,
        text: prompts.review.gone(i + 1, c.text, label(c)),
        at: placeShown({ under: (base && placeIn(base, c)?.under) || [], columns: [] }),
      })),
    ];
    const sources = renderShown(shown);
    const ask = (asked: typeof lines, calls: number): Promise<z.infer<typeof Reply>> => {
      const said = (gone: boolean) =>
        asked
          .filter((l) => l.gone === gone)
          .flatMap((l, i, all) => (l.at && l.at !== all[i - 1]?.at ? [l.at, l.text] : [l.text]));
      const user = prompts.review.user(
        sources,
        prompts.review.page(p.title),
        prompts.review.claims(said(false)),
        said(true).length ? prompts.review.removed(said(true)) : '',
      );
      // The reviewer's own model, else the verifier's (often a stronger one than the writer's): another reader, where the install has one.
      return chatJson(
        {
          purpose: 'review.check',
          taskId: task.id,
          model: reviewer.model ?? modelFor('verify'),
          system: prompts.review.system,
          user,
          // Halves of one question begin with the same passages: they are read once for both (llm/ahead.ts).
          ahead: calls > 1 ? { opening: user.slice(0, user.indexOf(sources) + sources.length), calls } : undefined,
          maxTokens: REPLY_MAX,
        },
        Reply,
      );
    };

    await stopIfPaused();
    let reply: z.infer<typeof Reply>;
    try {
      reply = { items: await askHalving(lines, async (asked, calls) => (await ask(asked, calls)).items) };
    } catch (e) {
      log.warn('review: the reviewer could not be read', { proposal: id, round, error: errorMessage(e) });
      complete = false;
      break;
    }
    reviewed = true;

    // What the reply names, checked against what it was shown.
    const byNumber = (ref: string) => shown.ev[Number(ref.replace(/\D/g, '')) - 1];
    let items: Array<ReviewItem & { claimObj: Claim }> = [];
    for (const r of reply.items) {
      const n = Number(r.claim.replace(/\D/g, ''));
      const isRemoved = /^\s*R/i.test(r.claim);
      const claim = isRemoved ? removed[n - 1] : chosen[n - 1];
      if (!claim || isRemoved !== (r.issue === 'removal_unjustified')) {
        totals.discarded++;
        continue;
      }
      const evidence = r.evidence
        .map(byNumber)
        .filter((e): e is Ev => !!e)
        .map((e) => e.id);
      let counter = r.counter.map(byNumber).filter((e): e is Ev => !!e && !claim.cites.includes(e.id));
      const quote = normal(r.quote);
      const quoted = quote.length >= 4 ? counter.filter((e) => normal(e.text).includes(quote)) : [];
      counter = quoted;
      // A contradiction with no passage that says otherwise, in its own words, is not a finding: unless it is the
      // sentence's own passage that does, and then the sentence is not what its passage says ("shall" where it has "may").
      const own = [...r.counter, ...r.evidence].map(byNumber).filter((e): e is Ev => !!e && claim.cites.includes(e.id));
      if (r.issue === 'contradicted' && counter.length === 0 && own.length === 0) {
        totals.discarded++;
        continue;
      }
      const issue = r.issue === 'contradicted' && counter.length === 0 ? 'unsupported' : r.issue;
      if (issue === 'missing_condition' && toldBeside(reading, claim, r.condition)) {
        totals.discarded++;
        continue;
      }
      items.push({
        id: randomId('rvi'),
        claim: claim.text,
        claim_key: claim.key,
        removed: isRemoved,
        issue,
        severity: r.severity,
        evidence,
        counter: counter.map((e) => e.id),
        quote: counter.length ? quote.slice(0, 300) : null,
        missing_condition: r.condition.trim() ? r.condition.trim().slice(0, 300) : null,
        // A removed sentence is not put back by an agent: a person decides.
        fix: {
          action: isRemoved ? 'none' : r.fix.action,
          text: isRemoved ? null : r.fix.text.trim() || null,
          applied: false,
        },
        outcome: null,
        resolved: false,
        why: r.why.trim().slice(0, 300),
        claimObj: claim,
      });
    }

    const weighed = await weigh(items, reading, shown, p.title, task.id);
    if (!weighed) {
      log.warn('review: what the reviewer said could not be checked', { proposal: id, round });
      complete = false;
      break;
    }
    items = items.filter((i) => !weighed.sound.has(i.id));
    totals.discarded += weighed.sound.size;
    for (const { id: itemId, fix } of items)
      if (fix.action === 'none' || fix.action === 'remove') {
        // It says a little more than its passages: the verifier's wording of it, rather than nothing.
        if (weighed.wording.has(itemId)) fix.action = 'replace';
        // Neither of them finds it there: it goes, also where the reviewer only made a note of it.
        else if (weighed.unfounded.has(itemId)) fix.action = 'remove';
        else if (weighed.unanswered.has(itemId)) fix.action = 'none';
      }

    // Passages contradict a claim again that an earlier review of this page settled: a person decides. A sentence that is
    // written again without its condition is given it again: taken for a dispute, it was lost to the page.
    const again = disputedAgain(
      items.filter((i) => !i.removed && i.issue === 'contradicted').map((i) => i.claim_key),
      settled,
    );
    const open = items.filter((i) => !again.includes(i.claim_key));

    const broughtIn: string[] = [];
    for (const item of open) {
      const by = weighed.wording.get(item.id);
      const next = by && replaceClaim(text, item.claim_key, by);
      if (!next) continue;
      text = { summary: next.summary, body: next.body };
      for (const s of citedIds(by)) cited.add(s);
      item.fix.text = by;
      item.fix.applied = true;
      takenOut.add(item.claim_key);
      broughtIn.push(claimKey(by));
    }
    for (const item of open.filter(
      (i) => i.fix.action === 'remove' && !i.removed && ['unsupported', 'contradicted', 'overstated'].includes(i.issue),
    )) {
      const next = replaceClaim(text, item.claim_key, null);
      if (!next) continue;
      text = { summary: next.summary, body: next.body };
      item.fix.applied = true;
      takenOut.add(item.claim_key);
    }
    // What the fixes left behind: no heading over nothing, and a lead where the lead itself was taken out.
    if (items.some((i) => i.fix.applied)) {
      const body = withoutEmptyHeadings(text.body);
      text = { summary: text.summary.trim() || leadFromBody(body), body };
    }
    // A fix that brings back what an earlier round of this review took out: the text is going back and forth.
    if (pingPong(earlier, broughtIn)) stopped = 'ping_pong';
    if (again.length) stopped = 'repeat_dispute';

    for (const item of items) {
      const ownIds = item.claimObj.cites;
      const citesBoth =
        item.fix.applied &&
        !!item.fix.text &&
        citedIds(item.fix.text).some((s) => item.counter.includes(s) || shown.found.has(s)) &&
        citedIds(item.fix.text).some((s) => ownIds.includes(s));
      const settledItem = again.includes(item.claim_key)
        ? { outcome: 'ask_person' as const, resolved: false }
        : itemOutcome(
            {
              issue: item.issue,
              severity: item.severity,
              counterShown: item.counter.length > 0,
              fix: { action: item.fix.action, applied: item.fix.applied, citesBoth },
            },
            params.holdOnMinor,
          );
      item.outcome = settledItem.outcome;
      item.resolved = settledItem.resolved;
      // The writer is told what a review took out or changed, and why, so that it is not written again.
      if (item.fix.applied && meta.author_profile_id) {
        memory.push({
          profile_id: meta.author_profile_id,
          kind: 'rejected',
          topic_id: p.topic_id,
          proposal_id: id,
          claim_key: item.claim_key,
          data: { claim: item.claim.slice(0, 300), issue: item.issue, outcome: item.outcome },
          note: item.why,
          source: 'review',
          task_id: task.id,
          ...perm,
        });
      }
    }
    const kept = items.map(({ claimObj: _, ...rest }) => rest);
    all.push(...kept);
    if (!o.dry)
      await storeRound(p, reviewer, task, (meta.review_rounds ?? 0) + round, {
        outcome: reviewOutcome(kept, { reviewed: true, complete: true, stopped }),
        stopped,
        items: kept,
        stats: {
          round,
          claims: chosen.length,
          removed: removed.length,
          shown: shown.ev.length,
          found: shown.found.size,
          discarded: totals.discarded,
        },
      });
    if (stopped || !items.some((i) => i.fix.applied)) break;
    if (round === maxRounds) {
      stopped = 'rounds';
      break;
    }
    // The next round looks only at what this one changed.
    focus = new Set(broughtIn);
  }

  const outcome = reviewOutcome(
    all.map((i) => ({ outcome: i.outcome, resolved: i.resolved })),
    { reviewed, complete, stopped },
  );
  return { outcome, text, cited, all, memory, round, stopped, totals };
}

/** One round of a review, as it was. */
async function storeRound(
  p: ProposalRow,
  reviewer: Profile,
  task: Pick<TaskRow, 'id'>,
  round: number,
  r: { outcome: ReviewOutcome; stopped: Stopped | null; items: ReviewItem[]; stats: Record<string, unknown> },
): Promise<void> {
  const [author] = await sql<
    { author_profile_id: string | null }[]
  >`select author_profile_id from proposals where id = ${p.id}`;
  // The model the review actually ran on, as its calls recorded it: a review on the author's own model is not an independent reading, and says so.
  const [used] = await sql<
    { model: string }[]
  >`select model from llm_calls where task_id = ${task.id} and purpose = 'review.check' order by id desc limit 1`;
  const model = used?.model ?? null;
  await sql`
    insert into proposal_reviews (id, proposal_id, topic_id, round, reviewer_profile_id, reviewer_version, reviewer_model, author_profile_id,
                                  same_model, same_sources, outcome, stopped, items, stats, required_audiences, level, task_id)
    values (${randomId('prv')}, ${p.id}, ${p.topic_id}, ${round}, ${reviewer.id}, ${reviewer.version}, ${model}, ${author?.author_profile_id ?? null},
            ${model !== null && model === p.model}, ${!(Number(r.stats.found ?? 0) > 0)},
            ${r.outcome}, ${r.stopped}, ${sql.json(r.items as never)}, ${sql.json(r.stats as never)}, ${p.required_audiences}, ${p.level}, ${task.id})`;
}
