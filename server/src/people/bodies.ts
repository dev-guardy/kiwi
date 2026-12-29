/**
 * Which names a source gives for units are the name of one body (people/).
 *
 * A heading reads "Subsidiaries", a rule speaks of "each division" and "the department concerned", and a reader that looks for
 * units writes them down as some. One of them taken for a unit puts all it is said of under it, and a whole company hangs
 * from "Subsidiaries". By itself such a word is told at once: a model is shown nothing but the names, twice, and what it says both
 * times is no name of a body is left out. So is what a source calls the organisation it is written in, "the Company": who
wrote it is known from elsewhere, and two companies are not one for calling themselves alike.
 *
 * And which of the places a list names belong to the organisation it is of (`withoutOutsiders`).
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { mapLimit } from '../util/concurrency.ts';
import type { Said } from './said.ts';
import { plain } from './short.ts';

const PURPOSE = 'ingest.people';
const AT_ONCE = 4;
const BATCH = 100;
const REPLY_TOKENS = 4000;

const Reply = z.object({
  names: z.array(z.object({ name: z.string(), is: z.string() }).nullable().catch(null)).catch([]),
});
const UNNAMED = 'unnamed';
const NO_BODY = ['several', 'any', UNNAMED, 'other'];
const Owned = z.object({
  names: z.array(z.object({ name: z.string(), own: z.string().nullish() }).nullable().catch(null)).catch([]),
});

export async function withBodies(title: string, said: Said, taskId?: string): Promise<Said> {
  const names = new Map<string, string>();
  const see = (name: string | null) => name && !names.has(plain(name)) && names.set(plain(name), name);
  for (const s of said.seats) s.units.forEach(see);
  for (const u of said.units) [u.under, u.name].forEach(see);
  const all = [...names.values()];
  if (!all.length) return said;
  const [one, two] = await Promise.all([noBody(title, all, taskId), noBody(title, [...all].reverse(), taskId)]);
  const both = [...one].filter(([n]) => two.has(n));
  const unnamed = both.filter(([n, is]) => is === UNNAMED || two.get(n) === UNNAMED).map(([n]) => names.get(n)!);
  const called = unnamed.length ? await named(unnamed, taskId) : new Set<string>();
  const not = new Set(both.map(([n]) => n).filter((n) => !called.has(n)));
  if (!not.size) return said;
  const is = (name: string) => !not.has(plain(name));
  return {
    ...said,
    seats: said.seats.map((s) => ({ ...s, units: s.units.filter(is) })),
    units: said.units.flatMap((u) => {
      const under = u.under && is(u.under) ? u.under : null;
      return is(u.name) && (under || u.short.length || u.was.length) ? [{ ...u, under }] : [];
    }),
  };
}

/** A list whose lines lie in one body names so many places before any of them is asked about. */
const PLACES_LEAST = 3;
const ELSEWHERE = ['over', 'outside'];
/**
 * A list "of Gaon Trading" has all its lines lie in Gaon Trading, and somebody seconded to the trade association stands
 * among them: the association came to hang from the company, and with it everybody other sources have there. What belongs to
 * whom is not said in the list; it is known, or it is not. So a model is asked for each place twice, and one that is another
 * organisation's both times stands by itself, wherever other sources have it. What stands over the organisation has an answer
 * of its own: asked only whether a parent company "belongs", a model has it in the group, and so in its own subsidiary.
 */
export async function withoutOutsiders(title: string, said: Said, taskId?: string): Promise<Said> {
  const bodies = new Map<string, { body: string; places: Map<string, string> }>();
  for (const s of said.seats) {
    const [body, place] = s.units;
    if (!s.listed || !body || !place) continue;
    const at = bodies.get(plain(body)) ?? { body, places: new Map<string, string>() };
    at.places.set(plain(place), place);
    bodies.set(plain(body), at);
  }
  const outside = new Set<string>();
  for (const [key, { body, places }] of bodies) {
    if (places.size < PLACES_LEAST) continue;
    const names = [...places.values()];
    const [one, two] = await Promise.all([
      outsiders(title, body, names, taskId),
      outsiders(title, body, [...names].reverse(), taskId),
    ]);
    for (const n of one) if (two.has(n) && places.has(n)) outside.add(`${key}>${n}`);
  }
  if (!outside.size) return said;
  const apart = (body: string | null | undefined, place: string | undefined) =>
    !!body && !!place && outside.has(`${plain(body)}>${plain(place)}`);
  return {
    ...said,
    seats: said.seats.map((s) => (apart(s.units[0], s.units[1]) ? { ...s, units: s.units.slice(1) } : s)),
    units: said.units.flatMap((u) =>
      !apart(u.under, u.name) ? [u] : u.short.length || u.was.length ? [{ ...u, under: null }] : [],
    ),
  };
}

async function outsiders(title: string, body: string, names: readonly string[], taskId?: string): Promise<Set<string>> {
  const batches: string[][] = [];
  for (let i = 0; i < names.length; i += BATCH) batches.push(names.slice(i, i + BATCH));
  const u = prompts.people.bodies.outside;
  const told = await mapLimit(batches, AT_ONCE, async (batch) => {
    const { names: told } = await chatJson(
      {
        purpose: PURPOSE,
        system: u.system,
        user: u.user({ title, body, names: batch }),
        maxTokens: REPLY_TOKENS,
        temperature: 0,
        taskId,
      },
      Reply,
    );
    return told.flatMap((x) => (x && ELSEWHERE.includes(x.is) ? [plain(x.name)] : []));
  });
  return new Set(told.flat());
}

async function noBody(title: string, names: readonly string[], taskId?: string): Promise<Map<string, string>> {
  const batches: string[][] = [];
  for (let i = 0; i < names.length; i += BATCH) batches.push(names.slice(i, i + BATCH));
  const u = prompts.people.bodies;
  const told = await mapLimit(batches, AT_ONCE, async (batch) => {
    const { names: told } = await chatJson(
      {
        purpose: PURPOSE,
        system: u.system,
        user: u.user({ title, names: batch }),
        maxTokens: REPLY_TOKENS,
        temperature: 0,
        taskId,
      },
      Reply,
    );
    return told.flatMap((x): Array<[string, string]> => (x && NO_BODY.includes(x.is) ? [[plain(x.name), x.is]] : []));
  });
  return new Map(told.flat());
}

/**
 * Of names taken for what an organisation calls itself, those that do have a name of its own in them. The company a list is
 * of is what its rows lie in, and is not lost for being whose list it is.
 */
async function named(names: readonly string[], taskId?: string): Promise<Set<string>> {
  const { names: told } = await chatJson(
    {
      purpose: PURPOSE,
      system: prompts.people.bodies.ownName,
      user: names.map((n) => `- ${n}`).join('\n'),
      maxTokens: REPLY_TOKENS,
      temperature: 0,
      taskId,
    },
    Owned,
  );
  const own = told.filter((x) => x?.own && plain(x.name).includes(plain(x.own)));
  // One left out of the answer is kept as well.
  const seen = new Set(told.map((x) => plain(x?.name ?? '')));
  return new Set([...own.map((x) => plain(x!.name)), ...names.map(plain).filter((n) => !seen.has(n))]);
}
