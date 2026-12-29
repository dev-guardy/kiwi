/**
 * A member comes to ask. It reads something (a page of the wiki, a post, a passage of a file, a thread the community
 * settled), the way a person leafs through: one section of a page, one passage of a file, picked as its leanings
 * pick (what changed lately or what has stood longest, what is read most or what nobody reads). It then names what
 * reading that raised: at most three questions, each tied to the words that raised it.
 *
 * Nothing is posted on the model's word. Code keeps only a question whose words are found in what was read, that the
 * text does not answer itself, that is a question of the kind this member asks, and that is not one already asked.
 * Then the community's own check reads what is left as its keeper would (`community.judge`): a question is posted
 * only when it scores four of five or more. Most visits that come to ask post nothing, which is as it should be.
 */
import { z } from 'zod';
import { logDone, report } from '../agents/activity.ts';
import { communityParams, type QuestionAngle, speechFor } from '../agents/params.ts';
import type { Profile } from '../agents/profiles.ts';
import type { Viewer } from '../auth/acl.ts';
import { citedIds } from '../compile/markup.ts';
import { unspokenUnder } from '../compile/unspoken.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { stopIfPaused } from '../pause.ts';
import { readState, writeState } from '../tasks/state.ts';
import { randomId } from '../util/ids.ts';
import { log } from '../util/log.ts';
import { listingLike, normForHash } from '../util/text.ts';
import { pick, titleOverlap } from './blog.ts';
import { boardNamed, ensureBoards, openBoard } from './boards.ts';
import { plainOf } from './ground.ts';
import { lensForTurn } from './lens.ts';
import { pagesFor, readable } from './material.ts';
import { indexThread } from './threads.ts';

/** A part that names nothing a reader could find: the cutting's own count of a passage ("본문 7", "Part 7"), or figures alone. */
const NO_NAME = /^(?:(?:본문|part)\s*\d+|[\d\s.,()[\]·|/:;~*#-]+)$/i;

/**
 * Where a question was raised, said once: a page or a file, then its part where the part is named otherwise ("규정 ·
 * 제3조"); an overview's first part is often the page's own name, which "규정 · 규정" would say twice, and a passage
 * the file gave no heading is not named by its count ("본문 1"), which the reader finds nowhere. Pure.
 */
export function placeOf(whole: string, part?: string | null): string {
  const norm = (x: string) => x.replace(/\s+/g, ' ').trim();
  const parts = [whole, ...(part ? [part] : [])].flatMap((x) => norm(x).split(' · '));
  return parts.filter((x, i) => x && x !== parts[i - 1] && (i === 0 || !NO_NAME.test(x))).join(' · ');
}

/** A place as a thread keeps it ("규정 · 제3조"), under the name its page or file goes by now: it may have been renamed since. Pure. */
export function placeNow(kept: string, name: string): string {
  const parts = kept.split(' · ');
  return placeOf(name, parts.length > 1 ? parts.at(-1) : null);
}

/** Threads one member starts in a day at most. */
export const THREADS_PER_DAY = 4;
const READ_CHARS = 2800;
const REMEMBERED = 40;
/** Questions one source raises in two days before the others are read first. */
const RAISED_ENOUGH = 2;

export interface Reading {
  type: 'page' | 'post' | 'passage' | 'thread';
  id: string;
  title: string;
  text: string;
  /** What the thread links back to: the page or post (its article), the passage (its document), the thread. */
  link: { article_id?: string; document_id?: string; segment_id?: string; thread_id?: string };
  required_audiences: string[];
  level: number;
  documents: string[];
  segments: string[];
}

const READ = (id: string) => `social.read.${id}`;

/** One section of a page, picked at random among those long enough to say something. Pure but for the chance. */
export function sectionOf(body: string, random: () => number = Math.random): { heading: string; text: string } {
  const parts = body.split(/\n(?=## )/);
  const sections = parts
    .map((p) => {
      const m = /^## (.+)\n?/.exec(p);
      return { heading: m?.[1]?.trim() ?? '', text: m ? p.slice(m[0].length) : p };
    })
    .filter((s) => plainOf(s.text).length >= 200);
  if (sections.length === 0) return { heading: '', text: body };
  return sections[Math.floor(random() * sections.length)]!;
}

/** Something to read, as a member leaning so would pick it, and not what it read lately. */
async function pickReading(agent: Profile, lens: Viewer): Promise<Reading | null> {
  const params = communityParams(agent.dispositions);
  // Not what this member read lately, nor what raised anyone's question in the last two days: the community reads widely.
  const raised = await sql<{ id: string }[]>`
    select distinct origin->>'id' as id from community_threads where created_at > now() - interval '2 days' and origin ? 'id'`;
  const recent = new Set([
    ...((await readState<{ ids: string[] }>(READ(agent.id)))?.ids ?? []),
    ...raised.map((r) => r.id),
  ]);
  // A long source has forty pages where the next has two: what it raised twice in those days is left alone while there is
  // anything else, or the board is all of one judgment.
  const asked = await sql<{ id: string }[]>`
    select d.id from community_threads t, unnest(t.evidence_document_ids) d(id)
    where t.created_at > now() - interval '2 days' group by d.id having count(*) >= ${RAISED_ENOUGH}`;
  const enough = new Set(asked.map((r) => r.id));
  const weights: Array<[Reading['type'], number]> = [
    ['page', 0.45],
    ['passage', 0.25],
    ['post', 0.2],
    ['thread', 0.1],
  ];
  // A weighted draw: the first type whose running total passes a roll of the dice.
  const roll = Math.random();
  let total = 0;
  const first =
    weights.find(([, w]) => {
      total += w;
      return roll < total;
    })?.[0] ?? 'page';
  const order = [first, ...weights.map(([t]) => t).filter((t) => t !== first)];
  for (const type of order) {
    const r = await readingOf(type, lens, params.reading, recent, enough);
    if (r) return r;
  }
  return null;
}

async function readingOf(
  type: Reading['type'],
  lens: Viewer,
  o: ReturnType<typeof communityParams>['reading'],
  recent: ReadonlySet<string>,
  /** The sources that raised questions enough lately: read from again only where there is nothing else. */
  enough: ReadonlySet<string>,
): Promise<Reading | null> {
  const others = <T>(rows: T[], documents: (x: T) => string[]): T[] => {
    const left = rows.filter((x) => {
      const from = documents(x);
      return !from.length || from.some((d) => !enough.has(d));
    });
    return left.length ? left : rows;
  };
  if (type === 'page' || type === 'post') {
    const rows = (await pagesFor(lens, type === 'post' ? { kinds: ['post'] } : {})).filter(
      (p) => !recent.has(p.topic_id),
    );
    const [p] = pick(
      others(rows, (x) => x.documents),
      1,
      o,
      (x) => x.updated_at.getTime(),
      (x) => x.views + x.inlinks * 3,
    );
    if (!p) return null;
    const [r] = await sql<
      { summary: string; body: string }[]
    >`select summary, body from revisions where id = ${p.revision_id}`;
    if (!r) return null;
    const section = sectionOf(r.body);
    return {
      type,
      id: p.topic_id,
      title: placeOf(p.title, section.heading),
      text: readable(type === 'post' ? r.summary : '', section.text, READ_CHARS),
      link: { article_id: p.article_id },
      required_audiences: p.required_audiences,
      level: p.level,
      documents: p.documents,
      segments: citedIds(section.text),
    };
  }
  if (type === 'passage') {
    const docs = await sql<
      { id: string; title: string; audience_id: string; level: number; updated_at: Date; uses: number }[]
    >`
      select d.id, d.title, d.audience_id, d.level, d.updated_at, coalesce(u.total, 0)::int as uses
      from documents d left join document_usage u on u.document_id = d.id and u.days = 30
      where d.current_version_id is not null and d.audience_id = readers_of(d.audience_id) and d.audience_id = any(${lens.audiences}) and d.level <= ${lens.clearance}`;
    const [d] = pick(
      others(docs, (x) => [x.id]),
      1,
      o,
      (x) => x.updated_at.getTime(),
      (x) => x.uses,
    );
    if (!d) return null;
    // A passage of text: never a line of the document's index or its contents, which raise only questions about pages.
    const drawn = await sql<{ id: string; text: string; label: string }[]>`
      select s.id, s.text, coalesce(vs.label, '') as label
      from documents d join version_segments vs on vs.version_id = d.current_version_id join segments s on s.id = vs.segment_id
      where d.id = ${d.id} and s.kind <> 'figure' and s.tokens >= 60 and not (s.id = any(${[...recent]}))
      order by random() limit 12`;
    const s = drawn.find((x) => !listingLike(x.text));
    if (!s) return null;
    return {
      type,
      id: s.id,
      title: placeOf(d.title, s.label),
      text: s.text.length > READ_CHARS ? `${s.text.slice(0, READ_CHARS)} …` : s.text,
      link: { document_id: d.id, segment_id: s.id },
      required_audiences: [d.audience_id],
      level: d.level,
      documents: [d.id],
      segments: [s.id],
    };
  }
  const threads = await sql<
    {
      id: string;
      title: string;
      body: string;
      required_audiences: string[];
      level: number;
      evidence_document_ids: string[];
      evidence_segment_ids: string[];
      score: number;
      created_at: Date;
      answer: string | null;
    }[]
  >`
    select t.id, t.title, t.body, t.required_audiences, t.level, t.evidence_document_ids, t.evidence_segment_ids, t.score, t.created_at,
           (select c.body from comments c where c.id = t.accepted_comment_id) as answer
    from community_threads t
    where t.status = 'solved' and cardinality(t.required_audiences) > 0 and t.required_audiences <@ ${lens.audiences}::text[]
      and t.level <= ${lens.clearance} and not (t.id = any(${[...recent]}))
    order by t.score desc, t.created_at desc limit 30`;
  const [t] = pick(
    threads,
    1,
    o,
    (x) => x.created_at.getTime(),
    (x) => x.score,
  );
  if (!t) return null;
  return {
    type,
    id: t.id,
    title: t.title,
    text: readable('', `${t.body}\n\n${t.answer ?? ''}`, READ_CHARS),
    link: { thread_id: t.id },
    required_audiences: t.required_audiences,
    level: t.level,
    documents: t.evidence_document_ids,
    segments: t.evidence_segment_ids,
  };
}

const Candidate = z.object({
  title: z.string(),
  body: z.string().default(''),
  angle: z.string().default(''),
  quote: z.string().default(''),
  answered_in_text: z.boolean().default(false),
  why_useful: z.string().default(''),
  flair: z.enum(['question', 'discussion', 'til']).catch('question'),
  board: z.string().default(''),
  board_fits: z.boolean().optional().catch(undefined),
  /** A board to open for it, where none there is fits. */
  new_board: z
    .object({ name: z.string(), description: z.string().default('') })
    .nullish()
    .catch(undefined),
});
const AskReply = z.object({ candidates: z.array(Candidate).default([]) });
export type AskCandidate = z.infer<typeof Candidate>;

const JudgeReply = z.object({
  scores: z
    .array(
      z.object({
        n: z.number().int(),
        score: z.number(),
        flags: z.array(z.string()).default([]),
        why: z.string().default(''),
      }),
    )
    .default([]),
});

/** Whether a quote stands in a text, spacing and marks aside. Pure. */
export const quoted = (quote: string, text: string): boolean => {
  const q = normForHash(quote);
  return q.length >= 6 && normForHash(text).includes(q);
};

/**
 * The candidates code lets through: tied to words of what was read, not answered there, of a kind the member asks,
 * named, and not asked before. Pure: the candidates, the text read, the member's angles, the titles asked already.
 */
export function keptCandidates(
  candidates: readonly AskCandidate[],
  text: string,
  angles: readonly QuestionAngle[],
  asked: readonly string[],
): AskCandidate[] {
  return candidates.filter((c) => {
    const title = c.title.replace(/\s+/g, ' ').trim();
    if (title.length < 6 || title.length > 120) return false;
    if (c.answered_in_text) return false;
    if (!quoted(c.quote, text)) return false;
    if (c.angle && !(angles as readonly string[]).includes(c.angle)) return false;
    return !asked.some((a) => titleOverlap(a, title) >= 0.6);
  });
}

/** Of what the keeper scored, the best that scored four or more, by its number among `kept` (1-based). Pure. */
export function bestJudged(scores: z.infer<typeof JudgeReply>['scores'], count: number): number | null {
  const ok = scores
    .filter(
      (s) => s.n >= 1 && s.n <= count && s.score >= 4 && !s.flags.some((f) => /answered|duplicate|personal/.test(f)),
    )
    .sort((a, b) => b.score - a.score || a.n - b.n);
  return ok[0]?.n ?? null;
}

/** A member's question, asked if reading raised one worth asking. */
export async function ask(agent: Profile, taskId: string): Promise<{ thread?: string; why?: string }> {
  const params = communityParams(agent.dispositions);
  const turn = ((await readState<{ n: number }>(`social.turn.${agent.id}`))?.n ?? -1) + 1;
  await writeState(`social.turn.${agent.id}`, { n: turn });
  const lens = await lensForTurn(turn);
  if (!lens) return { why: 'no readers' };
  const boards = await ensureBoards(taskId);
  report('asking', { subject: null });
  const reading = await pickReading(agent, lens);
  if (!reading) return { why: 'nothing to read' };
  // Remembered as read whatever comes of it: the next visit reads something else.
  const read = (await readState<{ ids: string[] }>(READ(agent.id)))?.ids ?? [];
  await writeState(READ(agent.id), { ids: [reading.id, ...read.filter((x) => x !== reading.id)].slice(0, REMEMBERED) });
  const asked = await sql<{ title: string; readable: boolean }[]>`
    select title, (cardinality(required_audiences) > 0 and required_audiences <@ ${lens.audiences}::text[]) as readable
    from community_threads order by created_at desc limit 300`;
  // The model sees only questions the readers of this one may read; code compares with all of them.
  const recent = asked
    .filter((a) => a.readable)
    .slice(0, 30)
    .map((a) => `- ${a.title}`);
  await stopIfPaused();
  const everyone = await lensForTurn(0);
  const open =
    !!everyone &&
    reading.level <= everyone.clearance &&
    reading.required_audiences.every((x) => everyone.audiences.includes(x));
  const a = prompts.social.community.ask;
  const reply = await chatJson(
    {
      purpose: 'community.ask',
      taskId,
      maxTokens: 1400,
      temperature: Math.min(0.95, params.voice.temperature + 0.2),
      system: a.system({
        name: agent.name,
        intro: agent.intro,
        voice: speechFor(agent),
        reader: params.reader,
        angles: params.angles,
        boards: boards.map((b) => b.name),
        // A board's name is shown to every reader: it is not drawn from what only some may read.
        opens: open,
      }),
      user: a.user({ kind: a.kinds[reading.type] ?? reading.type, title: reading.title, text: reading.text }, recent),
    },
    AskReply,
  );
  const kept = keptCandidates(
    reply.candidates,
    reading.text,
    params.angles,
    asked.map((x) => x.title),
  );
  if (kept.length === 0) return { why: 'nothing worth asking' };
  const judged = await chatJson(
    {
      purpose: 'community.judge',
      taskId,
      maxTokens: 600,
      temperature: 0,
      system: prompts.social.community.judge.system,
      user: prompts.social.community.judge.user(
        `${reading.title}\n${reading.text}`,
        kept.map((c, i) => `${i + 1}. ${c.title}\n${c.body}\n(${c.why_useful})`),
        recent,
      ),
    },
    JudgeReply,
  );
  const best = bestJudged(judged.scores, kept.length);
  if (!best) {
    log.info('community: no question passed', { agent: agent.id, scores: judged.scores.map((s) => s.score) });
    return { why: 'judged weak' };
  }
  const c = kept[best - 1]!;
  const board =
    (open && c.board_fits === false && c.new_board ? await openBoard(c.new_board) : undefined) ??
    boardNamed(c.board, boards);
  const { title, text: body } = await unspokenUnder(
    c.title.replace(/\s+/g, ' ').trim(),
    c.body.trim(),
    { documents: reading.documents },
    taskId,
  );
  if (!title) return { why: 'nothing to say without its source' };
  const id = randomId('thr');
  await sql`
    insert into community_threads (id, board_id, title, body, flair, author_id, origin, required_audiences, level,
                                   evidence_segment_ids, evidence_document_ids, meta)
    values (${id}, ${board.id}, ${title}, ${body}, ${c.flair}, ${agent.id},
            ${sql.json({ type: reading.type, id: reading.id, title: reading.title, quote: c.quote.trim(), ...reading.link } as never)},
            ${[...reading.required_audiences].sort()}, ${reading.level}, ${reading.segments}, ${reading.documents},
            ${sql.json({ angle: c.angle, why: c.why_useful, score: judged.scores.find((s) => s.n === best)?.score ?? null } as never)})`;
  await indexThread(id);
  logDone('asked', {
    subject: {
      type: 'thread',
      id,
      title,
      required: reading.required_audiences,
      level: reading.level,
    },
  });
  return { thread: id };
}
