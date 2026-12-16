/**
 * Claims: what the wiki, the blog and the community state, one checkable fact at a time (claims, claim_sources,
 * claim_occurrences: migration 050).
 *
 * A piece of content is read for its claims after it is published (a page or a post) or posted (an answer), by the
 * patrol (knowledge/upkeep.ts). Only lines that cite a source can hold one: a claim is what a source can bear out. A
 * model takes each such line apart ("14 days, renewable once" is two claims), says what each is about, its value and
 * scope, and which of the line's passages bear it out; it is shown the claims already resting on those passages, and
 * one that states the same fact is the same claim, wherever it is stated. That is what makes a change countable: the
 * pages, posts and answers that state a claim are its occurrences, and new material that bears on one passage reaches
 * every one of them (knowledge/reconsider.ts).
 *
 * A new revision is read only where its lines changed: a line keeps its claims as long as its words stand (lineKey).
 * Nothing here is evidence. A claim is shown to a model only beside the passages it rests on.
 */
import { z } from 'zod';
import { report } from '../agents/activity.ts';
import { lineKey } from '../compile/human.ts';
import { citedIds, localizeCitations } from '../compile/markup.ts';
import { passagesAsEvidence, renderEvidence } from '../compile/write/evidence.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson, TruncatedError } from '../llm/client.ts';
import { permissionOf } from '../social/lens.ts';
import { randomId } from '../util/ids.ts';
import { log } from '../util/log.ts';
import { normForHash } from '../util/text.ts';
import { type ContentType, linesOf, readContent } from './content.ts';

/** Lines read in one call: enough for a long page in a few calls, few enough for the model to keep each apart. */
const LINES_PER_CALL = 10;
/** What a call may answer: a dense line holds several claims, each with its parts. */
const EXTRACT_TOKENS = 6000;
/** Known claims shown beside them, at the most. */
const KNOWN_SHOWN = 40;
/** The longest statement kept: a sentence, not a paragraph. */
const STATEMENT_MOST = 300;

const Extracted = z.object({
  claims: z
    .array(
      z.object({
        // The lines that state it: a fact said again in a summary and a body is one claim.
        lines: z.array(z.number().int()).catch([]),
        line: z.number().int().optional().catch(undefined),
        statement: z.string().catch(''),
        subject: z.string().catch(''),
        predicate: z.string().catch(''),
        object: z.string().catch(''),
        scope: z.string().catch(''),
        valid_from: z.string().nullable().catch(null),
        valid_until: z.string().nullable().catch(null),
        sources: z.array(z.number().int()).catch([]),
        same_as: z.string().nullable().catch(null),
      }),
    )
    .catch([]),
});
type ExtractedClaim = z.infer<typeof Extracted>['claims'][number];

/** A date as kept: YYYY-MM-DD, or nothing. Pure. */
export const dateOf = (s: string | null | undefined): string | null =>
  s && /^\d{4}-\d{2}-\d{2}$/.test(s.trim()) && !Number.isNaN(Date.parse(s.trim())) ? s.trim() : null;

/**
 * Whether a line can hold a claim: it cites a source and says something in words. Headings, quotations of a passage,
 * sources shown in place and table rules hold none. Pure.
 */
export function claimLine(line: string): boolean {
  const s = line.trim();
  if (!s || /^#{1,6}\s/.test(s) || /^>/.test(s) || /^\|?\s*:?-{2,}/.test(s)) return false;
  if (citedIds(s).filter((id) => s.includes(`[@${id}]`)).length === 0) return false;
  return lineKey(s) !== '';
}

/**
 * The claims a model gave for some lines, kept to what the lines allow: a line that exists, a statement of
 * sensible length, sources the line cites (all of them, when it named none it may), and a known claim only where it
 * shares a passage. Duplicates within the answer are one. Pure.
 */
export function keptClaims(
  found: readonly ExtractedClaim[],
  lines: ReadonlyArray<{ cites: readonly number[] }>,
  known: ReadonlyArray<{ id: string; sources: readonly number[] }>,
): Array<ExtractedClaim & { lines: number[]; known: string | null }> {
  const out: Array<ExtractedClaim & { lines: number[]; known: string | null }> = [];
  const byStatement = new Map<string, (typeof out)[number]>();
  for (const c of found) {
    const at = [...new Set(c.lines.length ? c.lines : c.line !== undefined ? [c.line] : [])].filter(
      (n) => lines[n - 1],
    );
    const statement = c.statement.trim();
    if (at.length === 0 || statement.length < 4 || statement.length > STATEMENT_MOST) continue;
    const cited = [...new Set(at.flatMap((n) => lines[n - 1]!.cites))];
    const sources = c.sources.filter((n) => cited.includes(n));
    const resting = sources.length ? sources : cited;
    const k = c.same_as ? known[Number(/^K?(\d+)$/i.exec(c.same_as.trim())?.[1] ?? 0) - 1] : undefined;
    const knownId = k?.sources.some((n) => resting.includes(n)) ? k.id : null;
    // The same claim given twice is one, stated in every line either gave.
    const same = byStatement.get(normForHash(statement));
    if (same) {
      same.lines = [...new Set([...same.lines, ...at])];
      same.sources = [...new Set([...same.sources, ...resting])];
      continue;
    }
    const kept = { ...c, statement, lines: at, sources: resting, known: knownId };
    byStatement.set(normForHash(statement), kept);
    out.push(kept);
  }
  return out;
}

interface KnownClaim {
  id: string;
  statement: string;
  segment_ids: string[];
}

/** The claims resting on any of these passages, with the passages each rests on. */
async function claimsOn(segmentIds: readonly string[]): Promise<KnownClaim[]> {
  if (segmentIds.length === 0) return [];
  return sql<KnownClaim[]>`
    select c.id, c.statement, array_agg(distinct s.segment_id) as segment_ids
    from claims c join claim_sources s on s.claim_id = c.id and s.relation = 'rests_on'
    where c.id in (select claim_id from claim_sources where relation = 'rests_on' and segment_id = any(${segmentIds as string[]}))
      and c.status <> 'withdrawn'
    group by c.id order by max(c.updated_at) desc limit ${KNOWN_SHOWN}`;
}

/** What a page's verifier quoted from each passage for a line (compile/claims.ts, claim_support), where it did. */
async function quotesFor(keys: readonly string[]): Promise<Map<string, string>> {
  if (keys.length === 0) return new Map();
  const rows = await sql<{ claim_key: string; segment_id: string; quotes: Array<{ quote: string }> }[]>`
    select claim_key, segment_id, quotes from claim_support where claim_key = any(${keys as string[]})`;
  return new Map(rows.map((r) => [`${r.claim_key}\n${r.segment_id}`, r.quotes.map((q) => q.quote).join(' … ')]));
}

export interface ReadResult {
  lines: number;
  read: number;
  claims: number;
  reused: number;
}

/**
 * Read a piece of content for its claims, where its lines changed since it was last read. Its occurrences follow its
 * text: a line gone takes its claims' occurrences with it; a claim stated nowhere any more is withdrawn.
 */
export async function readClaims(type: ContentType, id: string, taskId?: string): Promise<ReadResult> {
  const c = await readContent(type, id);
  const result: ReadResult = { lines: 0, read: 0, claims: 0, reused: 0 };
  if (!c) {
    await forgetContent(type, id);
    return result;
  }
  const lines = linesOf(c).filter(claimLine);
  const keyed = new Map(lines.map((l) => [lineKey(l), l]));
  result.lines = keyed.size;
  const [prior] = await sql<{ lines: string[] }[]>`
    select lines from claim_reads where content_type = ${type} and content_id = ${id}`;
  const before = new Set(prior?.lines ?? []);
  const fresh = [...keyed].filter(([k]) => !before.has(k));
  // Lines gone: their occurrences go. Lines that stand: their occurrences are of this revision now.
  await sql`
    delete from claim_occurrences where content_type = ${type} and content_id = ${id} and not (block = any(${[...keyed.keys()]}))`;
  await sql`
    update claim_occurrences set revision_id = ${c.revision_id} where content_type = ${type} and content_id = ${id}`;

  for (let i = 0; i < fresh.length; i += LINES_PER_CALL) {
    const batch = fresh.slice(i, i + LINES_PER_CALL);
    const r = await readHalving(c, batch, taskId);
    result.read += batch.length;
    result.claims += r.claims;
    result.reused += r.reused;
  }
  await sql`
    insert into claim_reads (content_type, content_id, revision_id, lines, claims)
    values (${type}, ${id}, ${c.revision_id}, ${[...keyed.keys()]},
            (select count(*)::int from claim_occurrences where content_type = ${type} and content_id = ${id}))
    on conflict (content_type, content_id) do update set revision_id = excluded.revision_id, lines = excluded.lines,
      claims = excluded.claims, read_at = now()`;
  await withdrawOrphans();
  return result;
}

/** Lines read in one call; where the answer would not fit, in two halves, down to a line at a time. */
async function readHalving(
  c: NonNullable<Awaited<ReturnType<typeof readContent>>>,
  batch: Array<[string, string]>,
  taskId?: string,
): Promise<{ claims: number; reused: number }> {
  try {
    return await readBatch(c, batch, taskId);
  } catch (e) {
    if (!(e instanceof TruncatedError) || batch.length === 1) {
      if (e instanceof TruncatedError) {
        log.warn('a line holds more claims than one answer carries: left unread', { type: c.type, id: c.id });
        return { claims: 0, reused: 0 };
      }
      throw e;
    }
    const half = Math.ceil(batch.length / 2);
    const a = await readHalving(c, batch.slice(0, half), taskId);
    const b = await readHalving(c, batch.slice(half), taskId);
    return { claims: a.claims + b.claims, reused: a.reused + b.reused };
  }
}

/** One call: some lines of a piece of content, their passages, and the claims already resting there. */
async function readBatch(
  c: NonNullable<Awaited<ReturnType<typeof readContent>>>,
  batch: Array<[string, string]>,
  taskId?: string,
): Promise<{ claims: number; reused: number }> {
  const cited = [...new Set(batch.flatMap(([, line]) => citedIds(line)))];
  const { ev, docs } = await passagesAsEvidence(cited);
  if (ev.length === 0) return { claims: 0, reused: 0 };
  const numberOf = new Map(ev.map((e, i) => [e.id, i + 1]));
  // A page's verifier quoted what bears each line out: that is shown in place of the whole passage, where there is one.
  const quotes = await quotesFor(batch.map(([k]) => k));
  const shown = ev.map((e) => {
    const quoted = batch.map(([k]) => quotes.get(`${k}\n${e.id}`)).find(Boolean);
    return quoted ? { ...e, shown: quoted } : e;
  });
  const known = await claimsOn(cited);
  const knownNumbered = known.map((k) => ({
    id: k.id,
    sources: k.segment_ids.map((s) => numberOf.get(s)).filter((n): n is number => n !== undefined),
  }));
  const lines = batch.map(([, line]) => ({
    text: localizeCitations(line, (id) => numberOf.get(id)),
    cites: citedIds(line)
      .map((id) => numberOf.get(id))
      .filter((n): n is number => n !== undefined),
  }));
  report('reading');
  const say = prompts.knowledge.extract;
  const out = await chatJson(
    {
      purpose: 'knowledge.extract',
      taskId,
      maxTokens: EXTRACT_TOKENS,
      temperature: 0,
      system: say.system,
      user: say.user({
        kind: c.type,
        title: c.title,
        lines: lines.map((l) => l.text),
        sources: renderEvidence(shown, docs),
        known: known.map(
          (k, i) => `${k.statement} (${knownNumbered[i]!.sources.map((n) => `S${n}`).join(', ') || '—'})`,
        ),
      }),
    },
    Extracted,
  );
  const kept = keptClaims(out.claims, lines, knownNumbered);
  let made = 0;
  let reused = 0;
  for (const k of kept) {
    const segmentIds = k.sources.map((n) => ev[n - 1]!.id);
    const claimId = k.known ?? (await sameStatement(k.statement, segmentIds)) ?? null;
    let id: string;
    if (claimId) {
      id = claimId;
      reused++;
    } else {
      const perm = permissionOf(
        [...docs.values()].filter((d) => segmentIds.some((s) => ev.find((e) => e.id === s)?.document_id === d.id)),
      );
      id = randomId('clm');
      await sql`
        insert into claims (id, statement, subject, predicate, object, scope, valid_from, valid_until, checked_at,
                            required_audiences, level)
        values (${id}, ${k.statement}, ${k.subject.trim()}, ${k.predicate.trim()}, ${k.object.trim()}, ${k.scope.trim()},
                ${dateOf(k.valid_from)}, ${dateOf(k.valid_until)}, now(), ${perm.required_audiences}, ${perm.level})`;
      made++;
    }
    const keys = k.lines.map((n) => batch[n - 1]![0]);
    for (const s of segmentIds) {
      const quoted = keys.map((key) => quotes.get(`${key}\n${s}`)).find(Boolean) ?? '';
      await sql`
        insert into claim_sources (claim_id, segment_id, relation, evidence)
        values (${id}, ${s}, 'rests_on', ${quoted.slice(0, 1000)})
        on conflict do nothing`;
    }
    for (const n of k.lines) {
      const [key, sentence] = batch[n - 1]!;
      await sql`
        insert into claim_occurrences (claim_id, content_type, content_id, revision_id, block, sentence)
        values (${id}, ${c.type}, ${c.id}, ${c.revision_id}, ${key}, ${sentence.slice(0, 2000)})
        on conflict (claim_id, content_type, content_id, block) do update set revision_id = excluded.revision_id,
          sentence = excluded.sentence`;
    }
    // Stated again where it was stated nowhere: it stands once more.
    await sql`update claims set status = 'current', status_at = now(), updated_at = now() where id = ${id} and status = 'withdrawn'`;
  }
  log.info('claims read', { type: c.type, id: c.id, lines: batch.length, made, reused });
  return { claims: made, reused };
}

/** A claim already known by the same words, resting on one of the same passages. */
async function sameStatement(statement: string, segmentIds: readonly string[]): Promise<string | undefined> {
  const norm = normForHash(statement);
  const near = await claimsOn(segmentIds);
  return near.find((k) => normForHash(k.statement) === norm)?.id;
}

/** A piece of content gone: what it stated is stated there no more. */
export async function forgetContent(type: ContentType, id: string): Promise<void> {
  await sql`delete from claim_occurrences where content_type = ${type} and content_id = ${id}`;
  await sql`delete from claim_reads where content_type = ${type} and content_id = ${id}`;
  await withdrawOrphans();
}

/** Claims stated nowhere any more are withdrawn: kept, with their history, and no longer anyone's. */
async function withdrawOrphans(): Promise<void> {
  await sql`
    update claims c set status = 'withdrawn', status_at = now(), updated_at = now()
    where c.status <> 'withdrawn' and not exists (select 1 from claim_occurrences o where o.claim_id = c.id)
      and c.updated_at < now() - interval '1 minute'`;
}

/** The task: one piece of content read for its claims (queued by the patrol, knowledge/upkeep.ts). */
export async function claimsTask(payload: Record<string, unknown>, task: { id: string }): Promise<unknown> {
  const type = String(payload.type) as ContentType;
  if (!['page', 'post', 'answer'].includes(type)) return { skipped: 'type' };
  return readClaims(type, String(payload.id), task.id);
}
