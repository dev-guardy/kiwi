/**
 * Passages that repeat what a clause of another document said before that clause was amended.
 *
 * A newsletter that reported 「가람시 … 규정」's "신고 뒤 50분이 지나면 견인" did not change when
 * the regulation went from 50분 to 35분, and a page citing the newsletter would go on saying 50분
 * as if it held. Such a passage is told by three things, none of them a guess: it names the
 * document; it states a quantity the clause stated and states no longer (the number with its
 * unit: "50분", not the "50미터" of another clause); and it does not state the quantity the
 * amendment brought in (a passage saying "50분에서 35분으로" already speaks of the change).
 *
 * The page is then written with the clause as it now reads beside the passage (compile/write/task.ts),
 * and states the value in force, with the reported value as the earlier one and the date of the
 * amendment; a line that still gives the reported value as if it held is taken out, and the clause
 * shown in its place (`outdatedRestatements`). When the amendment arrives, the pages that cite such
 * a passage are marked to be written again (compile/plan.ts).
 */
import { sql } from '../db.ts';
import { normName } from '../util/text.ts';

/** A clause in force whose earlier wording stated quantities it no longer states. */
export interface AmendedClause {
  document_id: string;
  title: string;
  /** The clause as the edition in force has it. */
  now: { id: string; label: string; text: string };
  /** Quantities an earlier wording stated and this one does not ("50분"), each with the edition that took it out. */
  taken: Array<{ quantity: string; version_id: string; date: string | null; rule_no: string | null }>;
  /** Quantities this wording states that an earlier one did not. */
  brought: string[];
}

export interface Restatement {
  /** The passage that repeats the earlier wording. */
  passage: string;
  clause: AmendedClause;
  /** What of the earlier wording it repeats, with the edition that changed it. */
  taken: AmendedClause['taken'];
}

/**
 * The quantities of a text, each a number with the first letter of its unit ("50분", "12000원",
 * "50m" for "50 minutes"): the same number of another unit is another quantity. Ordinals of
 * clauses ("제5조") are not quantities, nor are full dates: an amendment marks the clauses it
 * touched with its date ("<개정 2026. 11. 16.>"), and a passage dates what it reports.
 */
export function quantities(text: string): Set<string> {
  const out = new Set<string>();
  const cleaned = text
    .replace(/제\s*\d+\s*(?:조(?:의\s*\d+)?|항|호|장|절)/g, ' ')
    .replace(/\d{4}\s*(?:[.\-/]|년)\s*\d{1,2}\s*(?:[.\-/]|월)\s*\d{1,2}\s*(?:일|\.(?!\d))?/g, ' ');
  for (const m of cleaned.matchAll(/(?<![\d.,])(\d[\d,]*(?:\.\d+)?)(?![\d])\s?([\p{L}%])?/gu))
    out.add(`${m[1]!.replace(/,/g, '')}${m[2] ?? ''}`);
  return out;
}

/** Whether a passage repeats an earlier wording of the clause: names its document, states what was taken out, not what came in. */
export function restates(passage: string, clause: AmendedClause): AmendedClause['taken'] {
  if (!normName(passage).includes(normName(clause.title))) return [];
  const has = quantities(passage);
  if (clause.brought.some((q) => has.has(q))) return [];
  return clause.taken.filter((t) => has.has(t.quantity));
}

/** The amended clauses in force of the given documents (those with more than one edition), with what their earlier wordings stated. */
export async function amendedClauses(documentIds: string[]): Promise<AmendedClause[]> {
  if (documentIds.length === 0) return [];
  const steps = await sql<
    {
      document_id: string;
      title: string;
      current: boolean;
      segment_id: string;
      prev: string;
      version_id: string;
      seq: number;
      date: string | null;
      rule_no: string | null;
    }[]
  >`
    select v.document_id, d.title, v.id = d.current_version_id as current, vs.segment_id, vs.prev_segment_id as prev, v.id as version_id, v.version_seq as seq,
           -- An edition that does not state its date is dated by its arrival.
           coalesce(v.issued_date, v.effective_date, v.created_at::date)::text as date, v.meta->'header'->>'rule_no' as rule_no
    from version_segments vs join document_versions v on v.id = vs.version_id join documents d on d.id = v.document_id
    where v.document_id = any(${documentIds}) and v.status = 'linked' and vs.change = 'modified' and vs.prev_segment_id is not null and vs.prev_segment_id <> vs.segment_id
    order by v.version_seq`;
  if (steps.length === 0) return [];
  // The wording each modified clause replaced, and the edition that replaced it.
  const replaced = new Map(steps.map((s) => [s.segment_id, s]));
  const inForce = await sql<{ segment_id: string; label: string }[]>`
    select vs.segment_id, vs.label from version_segments vs join documents d on d.current_version_id = vs.version_id
    where d.id = any(${documentIds}) and vs.segment_id = any(${steps.map((s) => s.segment_id)})`;
  const ids = new Set<string>(inForce.map((r) => r.segment_id));
  const chains = new Map<string, Array<{ id: string; step: (typeof steps)[number] }>>();
  for (const r of inForce) {
    // Newest first: each wording, with the step that replaced it by the one after it.
    const chain: Array<{ id: string; step: (typeof steps)[number] }> = [];
    let at = replaced.get(r.segment_id);
    for (let hops = 0; at && hops < 50; hops++) {
      chain.push({ id: at.prev, step: at });
      ids.add(at.prev);
      at = replaced.get(at.prev);
    }
    chains.set(r.segment_id, chain);
  }
  const texts = new Map(
    (await sql<{ id: string; text: string }[]>`select id, text from segments where id = any(${[...ids]})`).map((r) => [
      r.id,
      r.text,
    ]),
  );
  const out: AmendedClause[] = [];
  for (const r of inForce) {
    const chain = chains.get(r.segment_id)!;
    const nowText = texts.get(r.segment_id) ?? '';
    const now = quantities(nowText);
    const taken = new Map<string, AmendedClause['taken'][number]>();
    // A quantity is dated by the edition that took it out: the latest step whose earlier wording still had it.
    for (const { id, step } of chain) {
      for (const q of quantities(texts.get(id) ?? ''))
        if (!now.has(q) && !taken.has(q))
          taken.set(q, { quantity: q, version_id: step.version_id, date: step.date, rule_no: step.rule_no });
    }
    if (taken.size === 0) continue;
    const before = new Set(chain.flatMap(({ id }) => [...quantities(texts.get(id) ?? '')]));
    const head = chain[0]!.step;
    out.push({
      document_id: head.document_id,
      title: head.title,
      now: { id: r.segment_id, label: r.label, text: nowText },
      taken: [...taken.values()],
      brought: [...now].filter((q) => !before.has(q)),
    });
  }
  return out;
}

/** Documents named in these texts that have been amended, other than `except`: of the wiki, or of the space `beside` is in. */
async function amendedDocumentsNamed(texts: string[], except: Set<string>, beside: string): Promise<string[]> {
  const docs = await sql<{ id: string; title: string }[]>`
    select d.id, d.title from documents d
    where exists (select 1 from document_versions v where v.document_id = d.id and v.status = 'linked' and v.version_seq > 1)
      -- What a space holds speaks for that space alone (spaces/store.ts).
      and d.space_id is not distinct from (select x.space_id from documents x where x.id = ${beside})`;
  const all = normName(texts.join('\n'));
  return docs
    .filter((d) => !except.has(d.id) && normName(d.title).length >= 4 && all.includes(normName(d.title)))
    .map((d) => d.id);
}

/** Of these passages, those that repeat an earlier wording of a clause of another document. */
export async function restatementsIn(
  passages: Array<{ id: string; document_id: string; text: string }>,
): Promise<Restatement[]> {
  if (passages.length === 0) return [];
  const named = await amendedDocumentsNamed(
    passages.map((p) => p.text),
    new Set(),
    passages[0]!.document_id,
  );
  if (named.length === 0) return [];
  const clauses = await amendedClauses(named);
  const out: Restatement[] = [];
  for (const p of passages) {
    for (const c of clauses) {
      if (c.document_id === p.document_id) continue;
      const taken = restates(p.text, c);
      if (taken.length) out.push({ passage: p.id, clause: c, taken });
    }
  }
  return out;
}

/**
 * The passages in force of other documents that repeat an earlier wording of a clause this
 * document's edition in force has amended: what the planner follows to the pages citing them.
 */
export async function restatingPassages(documentId: string): Promise<Restatement[]> {
  const clauses = (await amendedClauses([documentId])).filter((c) => c.taken.length > 0);
  if (clauses.length === 0) return [];
  const title = clauses[0]!.title.replace(/\s+/g, '');
  // Candidates by the document's name, spaces aside; restates() decides.
  const rows = await sql<{ id: string; document_id: string; text: string }[]>`
    select s.id, s.document_id, s.text from segments s
    join documents d on d.id = s.document_id join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
    where s.document_id <> ${documentId} and d.space_id is not distinct from (select x.space_id from documents x where x.id = ${documentId})
      and position(${title} in regexp_replace(s.text, '\\s', '', 'g')) > 0`;
  const out: Restatement[] = [];
  for (const p of rows) {
    for (const c of clauses) {
      const taken = restates(p.text, c);
      if (taken.length) out.push({ passage: p.id, clause: c, taken });
    }
  }
  return out;
}

/** A passage of a page that repeats an earlier wording of a clause: the quantities it repeats, and those the clause now gives. */
export interface Repeating {
  passage: string;
  clause: string;
  taken: string[];
  brought: string[];
}

const cites = (line: string, id: string) => line.includes(`[@${id}]`);
const isRow = (line: string) => /^\s*\|/.test(line);

/**
 * Lines that give a value only an earlier wording of a clause gave, on the word of a passage that
 * repeats it, and neither cite the clause nor give the value it now gives: the writer was told to
 * give the value in force, with the earlier one beside it, and did not. Each such line is taken out
 * and the clause as it now reads is shown in its place, once (after the table, when the line is a
 * row of one): a value that no longer holds is not shown as one, as on an amended page
 * (compile/amend.ts). Lines for which `keep` holds (a person's) stay as they are.
 */
export function outdatedRestatements(
  lines: string[],
  repeating: Repeating[],
  keep: (line: string) => boolean,
): { lines: string[]; taken: string[] } {
  if (repeating.length === 0) return { lines, taken: [] };
  const shown = new Set(repeating.map((r) => r.clause).filter((id) => lines.some((l) => l.includes(`{{원문:${id}}}`))));
  const out: string[] = [];
  const taken: string[] = [];
  let owed: string[] = [];
  const show = () => {
    for (const id of owed) out.push('', `{{원문:${id}}}`, '');
    owed = [];
  };
  for (const line of lines) {
    if (owed.length && !isRow(line)) show();
    const has = quantities(line.replace(/\[@[a-z0-9_]+\]/g, ' '));
    const stale = keep(line)
      ? []
      : repeating.filter(
          (r) =>
            cites(line, r.passage) &&
            !cites(line, r.clause) &&
            r.taken.some((q) => has.has(q)) &&
            !r.brought.some((q) => has.has(q)),
        );
    if (stale.length === 0) {
      out.push(line);
      continue;
    }
    taken.push(line);
    for (const r of stale) {
      if (shown.has(r.clause)) continue;
      shown.add(r.clause);
      owed.push(r.clause);
    }
    if (!isRow(line)) show();
  }
  show();
  return { lines: out, taken };
}
