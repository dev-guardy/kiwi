/**
 * What an organisation calls something it has by another name: asked for the "CFO" it has a "Finance Director", and "HR" is
 * its "People Operations".
 *
 * Vectors bring the names that could be meant and do not tell them apart: a finance director is as near to a "CFO" as a
 * chief information officer is. A model does, where it says of each name what it is to the one asked for, and is not
 * asked to pick: the wider unit, the assistant and the neighbour then have a place of their own to go. Asked more than
 * once, since a slip is seldom made twice (Wang et al., "Self-consistency", 2022).
 */
import { z } from 'zod';
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { errorMessage, log } from '../util/log.ts';
import { TtlCache } from '../util/ttl-cache.ts';
import { closest, type Matter, unmet } from './meaning.ts';
import { joins, plain } from './short.ts';
import type { Known } from './store.ts';

const t = prompts.people.otherwise;
/** Names looked through: the one that is meant is seldom far down among the nearest. */
const NAMES_MOST = 40;
/** Places given of a post, so that the chair of a committee is no head of the company. */
const PLACES_TOLD = 3;
const ASKED = 3;
const HELD_MS = 24 * 60 * 60_000;
const settled = new TtlCache<Promise<Said[]>>(HELD_MS, 500);

export interface Otherwise {
  /** Whether these are the same by another name, or only the unit the work lies in. */
  same: boolean;
  matters: Matter[];
  /** The company or body it is asked for in, where nothing here is called so: whoever does that work here is not who was asked for. */
  missing?: string;
}

const Reply = z.object({
  names: z.array(z.object({ n: z.coerce.number(), is: z.string() })).nullish(),
  of: z.string().nullish(),
});
/** What each answer says of the names, by their number on the list; and whose it says the asked one is. */
type Said = ReadonlyMap<number, string> & { of?: string };

/**
 * What a question asks for under the names the organisation has for it; nothing where it has none, or no model is there
 * to tell. `rest`: the words of it that nobody here answers to. `may`: whether the model may be asked, where it has not
 * been asked the same already.
 */
export async function otherwise(
  known: Known,
  question: string,
  rest: readonly string[],
  may: () => boolean = () => true,
): Promise<Otherwise | null> {
  if (!config.llm.baseUrl || !config.llm.model) return null;
  const names = await nearNames(known, question, rest);
  if (!names.length) return null;
  const unmetIn = (of: string) => rest.some((w) => plain(of).includes(plain(w)));
  const list = names.map(nameLine);
  const key = [question.toLowerCase(), ...list].join('\n');
  const had = settled.get(key);
  if (!had && !may()) return null;
  const asking = had ?? saidOf(question, list);
  if (!had) settled.set(key, asking);
  try {
    const said = await asking;
    const missing = mostOf(said, question);
    return missing && unmetIn(missing) ? { same: false, matters: [], missing } : agreed(names, said);
  } catch (e) {
    settled.delete(key);
    log.warn('what the organisation calls something could not be told', { error: errorMessage(e) });
    return null;
  }
}

/** The names nearest to the question, and those nearest to what in it is no name here: "the CEO's phone number" is mostly about a number. */
export async function nearNames(known: Known, question: string, rest: readonly string[]): Promise<Matter[]> {
  const own = (await unmet(rest.filter((w) => !joins(w)))).join(' ');
  const [byAll, byOwn] = await Promise.all(
    [question, own === question ? '' : own].map((x) => closest(known, 'names', x, NAMES_MOST)),
  );
  // What the question says itself is no other name for what it asks: the "팀장" of "HR팀장".
  const said = plain(question);
  const each = byAll!.flatMap((m, i) => [byOwn![i], m]).filter((m) => !!m && !said.includes(plain(m.text)));
  return [...new Set(each as Matter[])].slice(0, NAMES_MOST);
}

async function saidOf(question: string, list: readonly string[]): Promise<Said[]> {
  const ask = () =>
    chatJson(
      { purpose: 'search.table', system: t.system, user: t.user(question, list), maxTokens: 900, temperature: 0.3 },
      Reply,
    );
  const asked = await Promise.allSettled(Array.from({ length: ASKED }, ask));
  const said = asked.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  if (!said.length) throw (asked[0] as PromiseRejectedResult).reason;
  return said.map((x) =>
    Object.assign(new Map((x.names ?? []).map(({ n, is }) => [n, is])), x.of?.trim() ? { of: x.of.trim() } : {}),
  );
}

/** The company or body most of the answers have the question ask about, in the letters of the question. */
function mostOf(said: readonly Said[], question: string): string | null {
  const all = said.flatMap((x) => (x.of && plain(x.of) && plain(question).includes(plain(x.of)) ? [x.of] : []));
  return all.find((of) => all.filter((x) => plain(x) === plain(of)).length * 2 > said.length) ?? null;
}

/**
 * What all the answers have for the same; where they agree on none, what most of them have for it, and the units most of
 * them put that work in: near it, and told of as no more than that.
 */
export function agreed(names: readonly Matter[], said: readonly Said[]): Otherwise | null {
  const votes = names.map((m, i) => {
    const is = said.map((x) => x.get(i + 1));
    return {
      m,
      same: is.filter((x) => x === 'same').length,
      near: is.filter((x) => x === 'same' || (x === 'whole' && m.units.length)).length,
    };
  });
  const same = votes.filter((v) => v.same === said.length);
  if (same.length) return { same: true, matters: same.map((v) => v.m) };
  const near = votes.filter((v) => v.near * 2 > said.length);
  return near.length ? { same: false, matters: near.map((v) => v.m) } : null;
}

/** A name with what it is and where: "Finance Director (post in Finance)". */
export function nameLine({ text, cards, units }: Matter): string {
  const n = new Map<string, number>();
  const at = units.length
    ? units.map((u) => u.parent?.name)
    : cards.flatMap((c) =>
        c.stands.filter((s) => s.when === 'now' && s.place.post === text).map((s) => s.place.unit?.name),
      );
  for (const name of at) if (name) n.set(name, (n.get(name) ?? 0) + 1);
  const places = [...n].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  return t.name(text, !!units.length, places.slice(0, PLACES_TOLD), Math.max(0, places.length - PLACES_TOLD));
}
