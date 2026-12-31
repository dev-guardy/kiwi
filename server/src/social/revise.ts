/**
 * A post brought up to date: a passage it cites says something else now (`revise: 'sources'`), or a person's comment
 * was borne out by the sources (`revise: 'comment'`, with the comment, its claim and the passages that bear it out).
 *
 * Only what the change made wrong is written again. Code tells what changed under the post (shift.ts), and a change
 * that touches nothing it cites costs no model and leaves no trace. The sentences resting on what changed are weighed
 * against it by the wiki's own verifier; those that no longer hold are the blogger's to say again, one by one, and
 * each is weighed once more. A sentence that then says what it said keeps its old words. The post itself never speaks
 * of its upkeep: when it was last changed stands under its title, and what changed in its history.
 */
import { z } from 'zod';
import { logDone, report } from '../agents/activity.ts';
import { speechFor } from '../agents/params.ts';
import type { Profile } from '../agents/profiles.ts';
import { citedIds, citingNow, resolveIn } from '../compile/markup.ts';
import { renderEvidence } from '../compile/write/evidence.ts';
import { hardNumbers, setCites } from '../compile/write/lines.ts';
import { storeRevision } from '../compile/write/publish.ts';
import { verify } from '../compile/write/verify.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson, writerModel } from '../llm/client.ts';
import { stopIfPaused } from '../pause.ts';
import { indexArticle } from '../search/indexer.ts';
import { withoutDashes } from '../util/dashes.ts';
import { sha256 } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { normForHash } from '../util/text.ts';
import { minutesOf, plainOf, tidy } from './ground.ts';
import { mendCuts } from './lean.ts';
import { lensFor } from './lens.ts';
import { citedBy, type Shown, shownPassages } from './material.ts';
import { withOpening } from './mend.ts';
import { bySentence, rejoin, sentencesOf } from './sentences.ts';
import { shiftsUnder } from './shift.ts';
import { keepVoice } from './voice.ts';

/** Passages a post is weighed and corrected with, at most. */
const PASSAGES_MAX = 40;
/** Sentences said again in one pass, at most: more, and it is another post. */
const SENTENCES_MAX = 12;
/** Sentences with a source a post is still a post with. */
const LEAST_CITED = 3;
const MARK = /\[@[a-z0-9_]+\]/g;

const bare = (line: string) => line.replace(MARK, '').replace(/\s+/g, ' ').trim();
const heading = (line: string) => /^#{1,6}\s/.test(line.trim());
const embed = (line: string) => /^\{\{[^{}]*\}\}$/.test(line.trim());
const marker = (line: string) => /^\s*(?:(?:[-*+]|\d{1,2}[.)])\s+|#{1,6}\s+)/.exec(line)?.[0] ?? '';

const Said = z.object({ lines: z.array(z.object({ n: z.coerce.number().int(), text: z.string().default('') })) });
const Weighed = z.object({
  pairs: z.array(z.object({ n: z.coerce.number().int(), is: z.string().default('') })).default([]),
  now: z.string().default(''),
});

/** The figures a change took out of a post: said before in what changed, and in none of it after. Pure. */
export function figuresGone(changes: ReadonlyArray<{ was: string; now: string }>): Set<string> {
  const after = new Set(changes.flatMap((c) => hardNumbers(bare(c.now))));
  return new Set(changes.flatMap((c) => hardNumbers(bare(c.was))).filter((n) => !after.has(n)));
}

/** A sentence in its own words, citing these where it cited. Pure. */
export function recited(sentence: string, ids: string[]): string {
  let placed = false;
  const out = sentence.replace(/(?:\[@[a-z0-9_]+\])+/g, () => {
    if (placed) return '';
    placed = true;
    return ids.map((id) => `[@${id}]`).join('');
  });
  return placed ? out : setCites(sentence, ids);
}

interface Post {
  article_id: string;
  title: string;
  body: string;
  summary: string;
  meta: { post?: Record<string, unknown> };
  revision_id: string;
  required_audiences: string[];
  level: number;
  variant_key: string;
}

interface Work {
  shown: Shown;
  agent: Profile;
  taskId: string;
  title: string;
  pages: string[];
}

/** Sentences said again by the blogger, by their place: those asked for, or whichever a remark it was told of bears on. */
async function saidAgain(
  units: readonly string[],
  o: Work & { why: string; only?: ReadonlySet<number> },
): Promise<Map<number, string>> {
  const { revise } = prompts.social.blog;
  const numberOf = new Map(o.shown.ev.map((e, i) => [e.id, i + 1]));
  const local = (line: string) =>
    line.replace(/\[@([a-z0-9_]+)\]/g, (_, id: string) => (numberOf.has(id) ? `[S${numberOf.get(id)}]` : ''));
  const reply = await chatJson(
    {
      purpose: 'blog.revise',
      taskId: o.taskId,
      maxTokens: 3000,
      temperature: 0.2,
      system: revise.system({ name: o.agent.name, voice: speechFor(o.agent, 'post') }),
      user: revise.user({
        why: o.why,
        only: o.only ? [...o.only].map((i) => i + 1) : [],
        title: o.title,
        lines: units.flatMap((u, i) => (u.trim() ? [`${i + 1}. ${local(u).trim()}`] : [])).join('\n'),
        pages: o.pages.map((p) => `[[${p}]]`).join('\n'),
        passages: renderEvidence(o.shown.ev, o.shown.docs),
      }),
    },
    Said,
  );
  const out = new Map<number, string>();
  for (const { n, text } of reply.lines) {
    const was = units[n - 1];
    if (was === undefined || !was.trim() || embed(was) || (o.only && !o.only.has(n - 1))) continue;
    const said = resolveIn(text.replace(/\s+/g, ' ').trim(), o.shown.ev).text;
    // A heading stays one, an item an item; the number of a list is the list's.
    const words = withoutDashes(said.slice(marker(said).length).trim());
    out.set(n - 1, words ? marker(was) + words : '');
  }
  return out;
}

/** The sentences at `at`, weighed against what is shown: each as it stands, as the verifier put it right, or null. */
async function weigh(units: readonly string[], at: ReadonlySet<number>, o: Work): Promise<Map<number, string | null>> {
  if (!at.size) return new Map();
  const skip = new Set([...units.keys()].filter((i) => !at.has(i)));
  const { lines, stats } = await verify([...units], '', o.shown.ev, o.shown.docs, skip, o.taskId, false);
  // Unanswered, every line comes back as it was, which is not to say that it holds.
  if (stats.failed) throw new Error('the sentences of a post could not be weighed');
  // One that could not be checked comes back as its passage shown whole: here, it did not hold.
  return new Map([...at].map((i) => [i, lines[i] && !embed(lines[i]!) ? lines[i]! : null]));
}

/** Which of these changes a reader would know of, and the change in one sentence for the post's history. */
async function changesOf(
  pairs: ReadonlyArray<{ was: string; now: string }>,
  taskId: string,
): Promise<{ other: Set<number>; note: string }> {
  const { weighed } = prompts.social.blog.revise;
  const reply = await chatJson(
    {
      purpose: 'blog.revise',
      taskId,
      maxTokens: 700,
      temperature: 0,
      system: weighed.system,
      user: weighed.user(pairs.map((p) => ({ was: bare(p.was), now: bare(p.now) }))),
    },
    Weighed,
  );
  const same = new Set(reply.pairs.filter((p) => /same/i.test(p.is)).map((p) => p.n - 1));
  // A figure that changed is a change, whatever is said of it.
  const other = new Set(pairs.flatMap((p, i) => (!same.has(i) || figuresGone([p]).size ? [i] : [])));
  return { other, note: reply.now.replace(/\s+/g, ' ').trim().slice(0, 200) };
}

/**
 * The post `payload.topicId` brought up to date, by its author where it still writes, else by another blogger. What
 * comes of it is told in the result; a comment that asked for it is settled with it.
 */
export async function revisePost(
  payload: Record<string, unknown>,
  task: { id: string },
  agent: Profile,
): Promise<unknown> {
  const topicId = String(payload.topicId);
  const [post] = await sql<Post[]>`
    select a.id as article_id, a.title, r.body, r.summary, r.meta, r.id as revision_id, a.required_audiences, a.level, a.variant_key
    from articles a join revisions r on r.id = a.current_revision_id join topics t on t.id = a.topic_id
    where a.topic_id = ${topicId} and t.kind = 'post' and a.status <> 'retired' order by a.updated_at desc limit 1`;
  if (!post) return { skipped: 'gone' };
  const lens = await lensFor(post);
  if (!lens) return { skipped: 'no readers' };
  // Why the post was due, as it stood when its blogger began: once they have weighed it, those reasons are answered,
  // whatever they decide. Left standing, the patrol would hand the same post back every round (compile/patrol.ts, sweep).
  const [due] = await sql<{ reasons: Array<Record<string, unknown>> | null }[]>`
    select dirty_reasons as reasons from topics where id = ${topicId}`;
  const comment = payload.revise === 'comment';
  // A comment answers nothing the sources are waiting with.
  const answered = async () => {
    if (!comment)
      await sql`update topics set dirty = false, dirty_reasons = '[]', updated_at = now()
                where id = ${topicId} and dirty_reasons = ${sql.json((due?.reasons ?? []) as never)}`;
  };
  const stands = async (why: string, outcome: Record<string, unknown> = { fixed: false }) => {
    await settle(payload, outcome);
    await answered();
    return { revised: false, why };
  };
  const cites = citedIds(post.body);
  const { same, shifts } = await shiftsUnder(cites, due?.reasons ?? []);
  if (!comment && !shifts.length) return stands('nothing it cites changed');
  const subject = {
    type: 'article' as const,
    id: post.article_id,
    title: post.title,
    required: post.required_audiences,
    level: post.level,
  };
  report('amending', { subject });

  const given = Array.isArray(payload.passages) ? (payload.passages as string[]) : [];
  const pages = await sql<{ title: string }[]>`
    select distinct target_text as title from links where from_article_id = ${post.article_id} and not named`;
  await stopIfPaused();
  const work: Work = {
    shown: await shownPassages(
      lens,
      [...given, ...shifts.flatMap((s) => s.now), ...(await citedBy([post.revision_id], 60))],
      PASSAGES_MAX,
    ),
    agent,
    taskId: task.id,
    title: post.title,
    pages: pages.map((p) => p.title),
  };
  // Each passage cited as the one that says it now; one with nothing in its place keeps its mark until its sentence is weighed.
  const shifted = new Set(shifts.map((s) => s.id));
  const moved = new Map([
    ...same,
    ...(comment ? [] : shifts).flatMap((s) => (s.now[0] ? [[s.id, s.now[0]] as const] : [])),
  ]);
  const { units: old, groups } = bySentence(post.body.split('\n'));
  const units = old.map((u) => citingNow(u, moved));

  let next = new Map<number, string | null>();
  if (comment) next = await saidAgain(units, { ...work, why: String(payload.claim ?? '') });
  else {
    const resting = new Set([...old.keys()].filter((i) => citedIds(old[i]!).some((id) => shifted.has(id))));
    const held = await weigh(units, resting, work);
    const fell = new Set<number>();
    for (const [i, line] of held) {
      if (line === null && !embed(units[i]!)) fell.add(i);
      else if (line !== null) next.set(i, line);
    }
    if (fell.size > SENTENCES_MAX) return stands('too much of it changed');
    if (fell.size) {
      const said = await saidAgain(units, { ...work, why: '', only: fell });
      for (const i of fell) next.set(i, said.get(i) ?? null);
    }
  }
  // What was said again is weighed like anything an agent writes: what its passages do not bear out goes. A sentence a
  // comment was about keeps its old words instead, since nothing says those are wrong but the comment.
  const again = new Set([...next].flatMap(([i, t]) => (t && bare(t) !== bare(units[i]!) ? [i] : [])));
  const draft = units.map((u, i) => next.get(i) ?? u);
  const checked = await weigh(draft, new Set([...again].filter((i) => !heading(draft[i]!))), work);
  for (const [i, line] of checked) {
    if (line !== null) next.set(i, line);
    else if (comment) next.delete(i);
    else next.set(i, null);
  }

  const place = [...next].flatMap(([i, t]) => (t && bare(t) !== bare(units[i]!) ? [i] : []));
  let note = '';
  if (place.length) {
    const told = await changesOf(
      place.map((i) => ({ was: units[i]!, now: next.get(i)! })),
      task.id,
    ).catch((e) => {
      log.warn('blog: changes to a post not weighed', { error: errorMessage(e) });
      return { other: new Set(place.keys()), note: '' };
    });
    note = told.note;
    // Said in other words only: the post keeps its own, with the citation as it stands now.
    place.forEach((i, k) => {
      if (!told.other.has(k)) next.set(i, recited(units[i]!, citedIds(next.get(i)!)));
    });
  }
  const changes = [...next].flatMap(([i, t]) =>
    bare(t ?? '') !== bare(units[i]!) ? [{ i, was: units[i]!, now: t ?? '' }] : [],
  );
  if (comment && !changes.length) return stands('nothing to correct');

  // A figure that is no longer so, in the line under the title, a heading or a sentence that cites nothing, goes with
  // the ones that did.
  const gone = figuresGone(changes);
  const dek = units.length;
  const lines = [...units, post.summary];
  const others = new Set(
    lines.flatMap((u, i) =>
      !next.has(i) && !citedIds(u).length && hardNumbers(u).some((n) => gone.has(n)) ? [i] : [],
    ),
  );
  if (others.size && others.size <= SENTENCES_MAX) {
    const why = changes.map((c) => `${bare(c.was)}\n→ ${bare(c.now) || '(—)'}`).join('\n');
    const said = await saidAgain(
      lines.map((u, i) => next.get(i) ?? u),
      { ...work, why, only: others },
    );
    const known = new Set(changes.flatMap((c) => hardNumbers(bare(c.now))));
    for (const [i, text] of said) {
      const had = new Set(hardNumbers(lines[i]!));
      if (text && hardNumbers(bare(text)).every((n) => known.has(n) || had.has(n))) next.set(i, text);
    }
  }

  const texts = units.map((u, i) => (next.has(i) ? next.get(i) || null : u));
  const whole = await mendCuts(units, texts, groups, { title: post.title, taskId: task.id });
  let body = tidy(rejoin(whole, groups).filter((l): l is string => l !== null));
  const summary = next.get(dek) ?? post.summary;
  const changed = normForHash(body.replace(MARK, '')) !== normForHash(post.body.replace(MARK, ''));
  if (!changed && normForHash(body) === normForHash(post.body)) return stands('it still holds');
  if (changed) {
    body = (await keepVoice(body, agent.dispositions.voice, task.id)).text;
    body = await withOpening(body, {
      title: post.title,
      dek: plainOf(summary),
      voice: agent.dispositions.voice,
      taskId: task.id,
      shown: work.shown,
    });
  }
  const cited = citedIds(body);
  if (
    body
      .split('\n')
      .flatMap((l) => sentencesOf(l))
      .filter((s) => citedIds(s).length).length < LEAST_CITED
  )
    return stands('did not hold', { fixed: false, held: true });

  const rests = await sql<{ id: string; document_id: string }[]>`
    select id, document_id from segments where id = any(${cited})`;
  const stored = await storeRevision({
    topic: { id: topicId, kind: 'post', name: post.title },
    variant: { variant_key: post.variant_key, required_audiences: post.required_audiences, level: post.level },
    title: post.title,
    summary,
    body,
    meta: { ...post.meta, post: { ...(post.meta.post ?? {}), minutes: minutesOf(plainOf(body)) } },
    evidenceIds: rests.map((r) => r.id),
    documentIds: [...new Set(rests.map((r) => r.document_id))],
    inputHash: sha256(JSON.stringify([post.revision_id, String(payload.claim ?? ''), cited])),
    // Citations brought to where their words stand now are no change a reader sees.
    changeKind: !changed ? 'links' : comment ? 'comment' : 'source_revision',
    note: changed ? note : '',
    author: { type: 'agent', id: null, name: agent.name },
    model: writerModel(),
    stats: { post: { lines: units.filter((u) => u.trim()).length, cited: cited.length, changed: changes.length } },
    links: work.pages.filter((p) => body.includes(`[[${p}`)).map((target) => ({ target })),
    aliases: [],
    ifCurrent: post.revision_id,
  });
  if (!stored) return { revised: false, why: 'moved on' };
  await answered();
  await indexArticle(stored.articleId).catch((e) => log.warn('post not indexed', { error: errorMessage(e) }));
  await settle(payload, { fixed: changed, revision_id: stored.revisionId, seq: stored.seq });
  if (!changed) return { revised: false, why: 'it still holds', revision: stored.revisionId };
  logDone('amended', { subject });
  return { revised: true, revision: stored.revisionId, sentences: changes.length };
}

/** The comment a correction was asked by, told what came of it. */
async function settle(payload: Record<string, unknown>, outcome: Record<string, unknown>): Promise<void> {
  if (typeof payload.comment !== 'string') return;
  await sql`update comments set state = 'settled', outcome = coalesce(outcome, '{}'::jsonb) || ${sql.json(outcome as never)}
            where id = ${payload.comment}`;
}
