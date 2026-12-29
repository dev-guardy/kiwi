/**
 * The newest edition first, where a rule is held in several editions as sources of their own.
 *
 * A file that amends a rule joins it as a version when it is read (ingest/relate.ts), and search looks at the edition in
 * force. Two files stay two sources where nobody has yet said that they are one: the pair is kept for a person to
 * decide, or the later file came under another collection. Their articles read much the same, so which came first was
 * chance, and what repeats what stands above it is not given at all (search/given.ts): of 30 articles of a directive held
 * in the editions of 2024 and 2026, 14 were answered from the older alone.
 *
 * Only the order is settled here. Sources are taken for editions of one rule when they have the same title and issuer,
 * or a relation says so that nobody rejected; and their passages change places only under the same heading, where
 * they are articles or say mostly the same. The next report of a series says something else under the same heading, and
 * stays where it was found. A query that names an edition, by its number or its year, gets that one first.
 */
import { asOfDocuments } from '../as-of.ts';
import { sql } from '../db.ts';
import { ARTICLE } from '../segment/grammar.ts';
import { headingOf } from '../segment/special.ts';
import { normName } from '../util/text.ts';
import { Said } from './said.ts';

/** How much of the older passage stands in the newer, at the least, for the two to be one passage in two editions. */
const SAME_SHARE = 0.5;
/** Letters of a rule's number that surely name it in a query. */
const NUMBER_MIN = 5;

export interface Edition {
  /** The sources that are editions of one rule share it. */
  rule: string;
  /** 0 for the one to be read first. */
  turn: number;
  /** They are more than alike by name: a relation says that they are one, or both are rules. */
  sure: boolean;
  as_of: string | null;
}

interface Source {
  id: string;
  title_norm: string;
  issuer: string | null;
  rule_no: string | null;
  doc_type: string;
}

/** Which of `documents` are editions of one rule, and in what order `query` wants them read; nothing for any other. */
export async function editionsAmong(documents: readonly string[], query: string): Promise<Map<string, Edition>> {
  const out = new Map<string, Edition>();
  const ids = [...new Set(documents)];
  if (ids.length < 2) return out;
  const [sources, pairs] = await Promise.all([
    sql<Source[]>`select id, title_norm, issuer, rule_no, doc_type from documents where id = any(${ids})`,
    sql<{ a: string; b: string; one: boolean }[]>`
      select from_document_id as a, to_document_id as b,
             status <> 'rejected' and kind in ('revision_of', 'supersedes') as one
      from document_relations where from_document_id = any(${ids}) and to_document_id = any(${ids})`,
  ]);
  // Each source with the first it is one rule with.
  const head = new Map(sources.map((s) => [s.id, s.id]));
  const root = (id: string): string => (head.get(id) === id ? id : root(head.get(id)!));
  const apart = new Set(pairs.filter((p) => !p.one).flatMap((p) => [`${p.a} ${p.b}`, `${p.b} ${p.a}`]));
  for (const p of pairs) if (p.one) head.set(root(p.a), root(p.b));
  sources.forEach((s, i) => {
    for (const o of sources.slice(0, i))
      if (
        o.title_norm === s.title_norm &&
        (!o.issuer || !s.issuer || o.issuer === s.issuer) &&
        !apart.has(`${o.id} ${s.id}`)
      )
        head.set(root(s.id), root(o.id));
  });
  const rules = new Map<string, Source[]>();
  for (const s of sources) rules.set(root(s.id), [...(rules.get(root(s.id)) ?? []), s]);
  const several = [...rules].filter(([, own]) => own.length > 1);
  if (several.length === 0) return out;
  const dates = await asOfDocuments(several.flatMap(([, own]) => own.map((s) => s.id)));
  for (const [rule, own] of several) {
    const related = pairs.filter((p) => p.one).flatMap((p) => [p.a, p.b]);
    const sure = own.every((s) => s.doc_type === 'regulation' || related.includes(s.id));
    inOrder(
      own.map((s) => ({ id: s.id, number: s.rule_no, as_of: dates.get(s.id) ?? null })),
      query,
    ).forEach((s, turn) => {
      out.set(s.id, { rule, turn, sure, as_of: s.as_of });
    });
  }
  return out;
}

/** Editions in the order a query wants them read: the one it names, then the newest; one without a date last. Pure. */
export function inOrder<T extends { number: string | null; as_of: string | null }>(editions: T[], query: string): T[] {
  const said = normName(query);
  const years = new Set(query.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/g) ?? []);
  const named = (e: T): number => {
    const number = normName(e.number ?? '');
    if (number.length >= NUMBER_MIN && said.includes(number)) return 2;
    return years.has((e.as_of ?? '').slice(0, 4)) ? 1 : 0;
  };
  return [...editions].sort((a, b) => named(b) - named(a) || (b.as_of ?? '').localeCompare(a.as_of ?? ''));
}

/**
 * The list with the passages of one rule's editions under one heading in the order of the editions: they change places
 * among themselves, and every other passage stays where it was. Without a `text` the heading alone says what it is. Pure.
 */
export function newestFirst<T>(
  list: T[],
  of: (x: T) => { edition?: Edition; heading: string; text?: string } | undefined,
): T[] {
  const under = new Map<string, Array<{ at: number; x: T; turn: number; text: string; same: boolean }>>();
  list.forEach((x, at) => {
    const o = of(x);
    if (!o?.edition) return;
    // An article is one with its heading, whatever number an amendment gave it.
    const same = o.text === undefined || ARTICLE.test(o.heading.trim());
    const name = normName(headingOf(o.heading) || o.heading);
    if (!name) return;
    const key = `${o.edition.rule} ${name}`;
    under.set(key, [...(under.get(key) ?? []), { at, x, turn: o.edition.turn, text: o.text ?? '', same }]);
  });
  const out = [...list];
  for (const own of under.values()) {
    const sorted = [...own].sort((a, b) => a.turn - b.turn || a.at - b.at);
    if (sorted[0]!.turn === sorted.at(-1)!.turn) continue;
    const first = new Said();
    for (const o of sorted) if (o.turn === sorted[0]!.turn) first.add(o.text);
    if (!sorted.every((o) => o.same || first.share(o.text) >= SAME_SHARE)) continue;
    own.forEach(({ at }, i) => {
      out[at] = sorted[i]!.x;
    });
  }
  return out;
}
