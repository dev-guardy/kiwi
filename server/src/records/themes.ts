/**
 * What the cases are about, in few enough names to count by (record_themes, migration 061).
 *
 * "What does she usually ask?" is answered by a count, and a count needs the same thing to have the same name however
 * each paper words it. The names are given by a model, some cases at a time, with the names there are before it; now and
 * then names that came to mean the same are made one.
 *
 * Questions that are all different have a theme each, and nobody is told anything by a count of ones: the themes are put
 * under a handful of areas as well, which say what somebody mostly asks about.
 *
 * A name says what its cases are about, so it belongs to those who read them: each set of readers has its own, made from
 * the cases of the sources they read (or that the wiki works from for them, auth/acl.ts keptAudience), and a source given
 * to other readers takes a name of theirs (`queueDueThemes`).
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';
import { mapLimit } from '../util/concurrency.ts';
import { randomId } from '../util/ids.ts';
import { forgetKept } from '../util/scoped.ts';
import { normName, truncate } from '../util/text.ts';

const PURPOSE = 'ingest.records';
/** Cases named in one call, and names shown with it: the most used ones. */
const CASES_PER_CALL = 40;
const NAMES_SHOWN = 150;
/** So many new names since they were last gone over are worth looking through for the same thing called twice. */
const MERGE_FROM = 6;
/** So many themes are too many to take in, and are put under areas; more areas than this are gone over from the start. */
const AREAS_FROM = 10;
const AREAS_MOST = 14;
const THEMES_PER_CALL = 150;
const LOOKS_AT_ONCE = 4;
/** Cases of one import come in together: named once they are all read. */
const SETTLE_MS = 20_000;
const SETTLE_MOST_MS = 5 * 60_000;

const Themed = z.object({
  themes: z.array(
    z
      .object({ theme: z.string().trim().min(1).max(60), cases: z.array(z.coerce.number().int()) })
      .nullable()
      .catch(null),
  ),
});
/** One line for each theme: told as the lists of each area's themes, one in ten stood in the list beside its own. */
const Sorted = z.object({
  themes: z.array(
    z
      .tuple([z.coerce.number().int(), z.string().trim().min(1).max(40)])
      .nullable()
      .catch(null),
  ),
});
/** A theme by its number, what it is about, and whether it belongs, or the name of where it does. */
const Looked = z.object({
  themes: z.array(
    z
      .tuple([z.coerce.number().int(), z.string(), z.union([z.boolean(), z.string(), z.null()])])
      .nullable()
      .catch(null),
  ),
});
const Merged = z.object({
  groups: z.array(
    z
      .object({ keep: z.string(), same: z.array(z.string()) })
      .nullable()
      .catch(null),
  ),
});

export async function queueThemes(audienceId: string, level: number): Promise<void> {
  await enqueue(
    'themes',
    `${audienceId}@${level}`,
    { audienceId, level },
    { priority: BAND.plan, settleMs: SETTLE_MS, settleMaxMs: SETTLE_MOST_MS },
  );
}

/**
 * Sets of readers with cases that have no name of theirs: new ones, and those of sources whose readers changed. And those
 * whose names have come to be many with no areas over them.
 */
export async function queueDueThemes(): Promise<number> {
  const due = await sql<{ audience_id: string; level: number }[]>`
    select distinct readers_of(d.audience_id) as audience_id, d.level from records r join documents d on d.id = r.document_id and d.current_version_id = r.version_id
    left join record_themes t on t.id = r.theme_id
    where t.id is null or t.audience_id <> readers_of(d.audience_id) or t.level <> d.level
    union
    select t.audience_id, t.level from record_themes t join records r on r.theme_id = t.id
    group by 1, 2 having count(distinct t.id) >= ${AREAS_FROM} and count(t.area) = 0`;
  for (const x of due) await queueThemes(x.audience_id, x.level);
  return due.length;
}

interface Named {
  id: string;
  name: string;
  used: number;
}

export async function themesTask(payload: Record<string, unknown>, task: { id?: string } = {}): Promise<unknown> {
  const [audience, level] = [String(payload.audienceId), Number(payload.level ?? 0)];
  const known = await sql<Named[]>`
    select t.id, t.name, count(r.id)::int as used from record_themes t left join records r on r.theme_id = t.id
    where t.audience_id = ${audience} and t.level = ${level} group by t.id order by used desc, t.created_at`;
  const cases = await sql<Untold[]>`
    select r.id, r.title, r.asked from records r join documents d on d.id = r.document_id and d.current_version_id = r.version_id
    left join record_themes t on t.id = r.theme_id
    where readers_of(d.audience_id) = ${audience} and d.level = ${level} and (t.id is null or t.audience_id <> readers_of(d.audience_id) or t.level <> d.level)
    order by r.raised_on nulls last, r.id`;
  const counts = { made: 0 };
  // Those a reply leaves out are asked about once more, together.
  const left = await namesGiven(cases, known, { audience, level, taskId: task.id }, counts);
  const still = left.length ? await namesGiven(left, known, { audience, level, taskId: task.id }, counts) : [];
  // One named by no reply goes by its own title: left without a name it would be asked about again on every round.
  for (const c of still)
    await sql`update records set theme_id = ${await themeNamed(audience, level, truncate(c.title, 60))} where id = ${c.id}`;
  const { made } = counts;
  const merged = made >= MERGE_FROM ? await mergeThemes(audience, level, task.id) : 0;
  if (cases.length) await oneWordForEach(audience, level, task.id);
  await sql`
    delete from record_themes t where t.audience_id = ${audience} and t.level = ${level}
      and not exists (select 1 from records r where r.theme_id = t.id)`;
  await areasGiven(audience, level, task.id);
  forgetKept();
  return { cases: cases.length, themes: made, merged };
}

interface Untold {
  id: string;
  title: string;
  asked: string | null;
}

/** Gives cases their themes, some at a time, and adds the new names to those known. Returns the cases no reply named. */
async function namesGiven(
  cases: Untold[],
  known: Named[],
  of: { audience: string; level: number; taskId?: string },
  counts: { made: number },
): Promise<Untold[]> {
  const left: Untold[] = [];
  for (let i = 0; i < cases.length; i += CASES_PER_CALL) {
    const some = cases.slice(i, i + CASES_PER_CALL);
    const shown = known.slice(0, NAMES_SHOWN);
    const reply = await chatJson(
      {
        purpose: PURPOSE,
        system: prompts.records.themes.system,
        user: prompts.records.themes.user({
          known: shown.map((t, k) => `T${k + 1} ${t.name}`).join('\n'),
          cases: some.map((c, k) => `${k + 1}. ${c.title}${c.asked ? ` — ${truncate(c.asked, 160)}` : ''}`).join('\n'),
        }),
        maxTokens: 3000,
        temperature: 0,
        taskId: of.taskId,
      },
      Themed,
    );
    const named = new Set<string>();
    for (const x of reply.themes) {
      const mine = (x?.cases ?? []).flatMap((n) => some[n - 1]?.id ?? []).filter((id) => !named.has(id));
      const by = x && /^T(\d+)$/i.exec(x.theme);
      const said = by ? shown[Number(by[1]) - 1]?.name : x?.theme;
      if (!mine.length || !said || !normName(said)) continue;
      let theme = known.find((t) => normName(t.name) === normName(said));
      if (!theme) {
        theme = { id: await themeNamed(of.audience, of.level, said), name: said, used: 0 };
        known.push(theme);
        counts.made++;
      }
      theme.used += mine.length;
      for (const id of mine) named.add(id);
      await sql`update records set theme_id = ${theme.id} where id = any(${mine})`;
    }
    left.push(...some.filter((c) => !named.has(c.id)));
  }
  return left;
}

/** Kinds of record looked through at once, and examples shown of each. */
const KINDS_MOST = 40;
const EXAMPLES = 3;

/**
 * One word for one sort of record: a register speaks of "requests" where the papers it lists are "questions", and a count
 * of either leaves out the rest.
 */
async function oneWordForEach(audience: string, level: number, taskId?: string): Promise<void> {
  const kinds = await sql<{ kind: string; n: number; examples: string[]; sources: string[] }[]>`
    select r.kind, count(*)::int as n, (array_agg(r.title || coalesce(' (' || r.raised_by || ')', '') order by r.id))[1:${EXAMPLES}] as examples,
           (array_agg(distinct d.title))[1:${EXAMPLES}] as sources
    from records r join documents d on d.id = r.document_id and d.current_version_id = r.version_id
    where readers_of(d.audience_id) = ${audience} and d.level = ${level} and r.kind <> '' group by r.kind order by n desc limit ${KINDS_MOST}`;
  if (kinds.length < 2) return;
  const { groups } = await chatJson(
    {
      purpose: PURPOSE,
      system: prompts.records.themes.kinds,
      user: kinds.map((k) => `- ${k.kind} (${k.n}): ${k.examples.join(' / ')} [${k.sources.join(' / ')}]`).join('\n'),
      maxTokens: 1000,
      temperature: 0,
      taskId,
    },
    Merged,
  );
  const known = new Set(kinds.map((k) => k.kind));
  for (const g of groups) {
    const same = g && known.has(g.keep) ? g.same.filter((s) => known.has(s) && s !== g.keep) : [];
    if (!g || !same.length) continue;
    await sql`
      update records r set kind = ${g.keep} from documents d
      where d.id = r.document_id and readers_of(d.audience_id) = ${audience} and d.level = ${level} and r.kind = any(${same})`;
  }
}

/**
 * Puts themes under areas: those that have none yet, under the areas there are where one fits. All of them from the
 * start where there are no areas, or more than can be taken in.
 */
async function areasGiven(audience: string, level: number, taskId?: string): Promise<void> {
  const themes = await sql<{ id: string; name: string; area: string | null; used: number }[]>`
    select t.id, t.name, t.area, count(r.id)::int as used from record_themes t join records r on r.theme_id = t.id
    where t.audience_id = ${audience} and t.level = ${level} group by t.id order by t.name`;
  if (themes.length < AREAS_FROM) return;
  const kept = new Set(themes.flatMap((t) => t.area ?? []));
  const afresh = kept.size > AREAS_MOST || themes.filter((t) => !t.area).length * 2 > themes.length;
  const areas = new Set(afresh ? [] : kept);
  const left = afresh ? themes : themes.filter((t) => !t.area);
  for (let i = 0; i < left.length; i += THEMES_PER_CALL) {
    const some = left.slice(i, i + THEMES_PER_CALL);
    const reply = await chatJson(
      {
        purpose: PURPOSE,
        system: prompts.records.themes.areas.system,
        user: prompts.records.themes.areas.user({
          known: [...areas].map((a) => `- ${a}`).join('\n'),
          themes: some.map((t, k) => `${k + 1}. ${t.name} (${t.used})`).join('\n'),
        }),
        maxTokens: 5000,
        temperature: 0,
        taskId,
      },
      Sorted,
    );
    const under = new Map<string, Placed[]>();
    for (const [n, said] of reply.themes.flatMap((x) => (x ? [x] : []))) {
      const theme = some[n - 1];
      if (!theme) continue;
      const area = [...areas].find((a) => normName(a) === normName(said)) ?? said;
      areas.add(area);
      under.set(area, [...(under.get(area) ?? []), theme]);
    }
    const moved = await misplaced(under, [...areas], taskId);
    const isMoved = new Set([...moved.values()].flat().map((t) => t.id));
    for (const [area, placed] of under) {
      const ids = placed.map((t) => t.id).filter((id) => !isMoved.has(id));
      await sql`update record_themes set area = ${area} where id = any(${ids})`;
    }
    for (const [area, placed] of moved)
      await sql`update record_themes set area = ${area} where id = any(${placed.map((t) => t.id)})`;
  }
}

interface Placed {
  id: string;
  name: string;
}

/**
 * The themes put under an area they are no matter of, by where they do belong (null for none of the areas). A long list
 * sorted in one go has one in the wrong place now and then, and that one makes the count of its area wrong: a rumour
 * about the porters stood among complaints about noise. Asked of one area at a time, such a theme is seen; asked of all
 * the areas at once, a model writes the list out again.
 */
async function misplaced(
  under: ReadonlyMap<string, Placed[]>,
  areas: readonly string[],
  taskId?: string,
): Promise<Map<string | null, Placed[]>> {
  const { belongs, where, list } = prompts.records.themes.areas.look;
  const look = async (system: string, about: readonly string[], themes: readonly Placed[]) => {
    const user = list({
      areas: about.map((a) => `- ${a}`).join('\n'),
      themes: themes.map((t, k) => `${k + 1}. ${t.name}`).join('\n'),
    });
    const reply = await chatJson({ purpose: PURPOSE, system, user, maxTokens: 5000, temperature: 0, taskId }, Looked);
    return reply.themes.flatMap((x) => {
      const theme = x && themes[x[0] - 1];
      return theme ? [{ theme, said: x[2] }] : [];
    });
  };
  const odd = (
    await mapLimit([...under], LOOKS_AT_ONCE, async ([area, themes]) =>
      (await look(belongs, [area], themes)).flatMap(({ theme, said }) => (said === false ? [theme] : [])),
    )
  ).flat();
  const to = new Map<string | null, Placed[]>();
  if (!odd.length) return to;
  for (const { theme, said } of await look(where, areas, odd)) {
    const area = areas.find((a) => typeof said === 'string' && normName(a) === normName(said)) ?? null;
    to.set(area, [...(to.get(area) ?? []), theme]);
  }
  return to;
}

async function themeNamed(audience: string, level: number, name: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into record_themes (id, audience_id, level, name, name_norm)
    values (${randomId('thm')}, ${audience}, ${level}, ${name}, ${normName(name)})
    on conflict (audience_id, level, name_norm) do update set name = record_themes.name returning id`;
  return row!.id;
}

/** Names that mean the same made one: the one kept is the one the model picks among those there are. */
async function mergeThemes(audience: string, level: number, taskId?: string): Promise<number> {
  const all = await sql<{ id: string; name: string; name_norm: string }[]>`
    select id, name, name_norm from record_themes where audience_id = ${audience} and level = ${level} order by name limit 300`;
  if (all.length < 2) return 0;
  const { groups } = await chatJson(
    {
      purpose: PURPOSE,
      system: prompts.records.themes.merge,
      user: all.map((t) => `- ${t.name}`).join('\n'),
      maxTokens: 2000,
      temperature: 0,
      taskId,
    },
    Merged,
  );
  const by = new Map(all.map((t) => [t.name_norm, t]));
  let n = 0;
  for (const g of groups) {
    const keep = g && by.get(normName(g.keep));
    if (!keep) continue;
    for (const s of g.same) {
      const other = by.get(normName(s));
      if (!other || other.id === keep.id) continue;
      await sql`update records set theme_id = ${keep.id} where theme_id = ${other.id}`;
      await sql`delete from record_themes where id = ${other.id}`;
      by.delete(other.name_norm);
      n++;
    }
  }
  return n;
}
