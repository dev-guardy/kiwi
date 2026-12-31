/**
 * Amending a page: when a source changes, only the lines that rested on its changed passages are written again.
 */

import { z } from 'zod';
import { prompts, unlabel, words } from '../../content/index.ts';
import { sql } from '../../db.ts';
import { chatJson } from '../../llm/client.ts';
import { figureForReader, isFigureText } from '../../segment/segmenter.ts';
import { isTallyText } from '../../tables/tally.ts';
import { type Applied, applyEdits, keptLead, type SourceChange, withoutQuoteSection } from '../amend.ts';
import { citedIds, isTombstone, MARK, resolveIn } from '../markup.ts';
import { amendSystem } from '../prompts.ts';
import { asEv, linesOnlyIn, type SegRow, wordsChanged } from './evidence.ts';
import { rewriteLinks } from './linkables.ts';
import type { PageCode } from './page-code.ts';
import type { DocInfo, Ev, Linkable, Prior } from './types.ts';

export interface AmendContext {
  changes: SourceChange[];
  /** Segments the previous revision cites that are still in force but were not selected as evidence this time. */
  retained: Ev[];
  /** Clauses as they read before an earlier amendment, cited for a value they gave then ("… 개정 전에는 50분"): not changes to follow. */
  earlier: Ev[];
  /** Why people turned down earlier proposals for this page (compile/proposals.ts): said to the editor too. */
  notes?: string[];
}

/**
 * What happened to the sources since the previous revision, read from the lineage of the
 * segments it cites. Undefined when the previous revision cannot be amended line by line.
 */
export async function loadAmendContext(prior: Prior, ev: Ev[], docIds: string[]): Promise<AmendContext | undefined> {
  if (!prior.body) return undefined;
  const evById = new Map(ev.map((e) => [e.id, e]));
  const cited = citedIds(`${prior.summary ?? ''}\n${withoutQuoteSection(prior.body)}`);
  // A clause cited for the value it gave before an amendment is cited as it was, on purpose.
  const earlierIds = new Set((prior.meta?.earlier ?? []).filter((id) => cited.includes(id)));
  const stale = cited.filter((id) => !evById.has(id) && !earlierIds.has(id));
  const pending: Array<Omit<SourceChange, 'date' | 'rule_no'>> = [];
  const retainIds = new Set<string>();
  const targets = new Set<string>();

  const rows = stale.length
    ? await sql<{ id: string; document_id: string; label: string; text: string; current_version_id: string | null }[]>`
        select s.id, s.document_id, s.label, s.text, d.current_version_id from segments s join documents d on d.id = s.document_id where s.id = any(${stale})`
    : [];
  if (rows.length !== stale.length) return undefined;
  for (const r of rows) {
    // A document that left the variant takes its sentences with it; that is a rewrite.
    if (!docIds.includes(r.document_id) || !r.current_version_id) return undefined;
    let cur = r.id;
    let hop: string | null = null;
    let inForce = false;
    for (let i = 0; i < 16; i++) {
      const [here] =
        await sql`select 1 from version_segments where version_id = ${r.current_version_id} and segment_id = ${cur} limit 1`;
      if (here) {
        inForce = true;
        break;
      }
      const [next] = await sql<{ segment_id: string; version_id: string }[]>`
        select vs.segment_id, vs.version_id from version_segments vs join document_versions v on v.id = vs.version_id
        where vs.prev_segment_id = ${cur} and vs.segment_id <> ${cur} and v.document_id = ${r.document_id} and v.status = 'linked'
        order by v.version_seq limit 1`;
      if (!next) break;
      cur = next.segment_id;
      hop = next.version_id;
    }
    const from = { id: r.id, label: r.label, text: r.text };
    if (inForce && cur === r.id) retainIds.add(r.id);
    else if (inForce) {
      if (!evById.has(cur)) retainIds.add(cur);
      targets.add(cur);
      pending.push({
        kind: 'modified',
        why: 'revision',
        document_id: r.document_id,
        version_id: hop,
        from,
        to: { id: cur, label: '', text: '' },
      });
    } else {
      const [gone] = await sql<{ version_id: string }[]>`
        select vr.version_id from version_removed vr join document_versions v on v.id = vr.version_id
        where vr.segment_id = ${cur} and v.document_id = ${r.document_id} order by v.version_seq desc limit 1`;
      // No edition records taking this clause out: it vanished because the same file was read again
      // and cut differently. That is not an amendment and must not be shown as one; write the page afresh.
      if (!gone) return undefined;
      pending.push({ kind: 'removed', why: 'revision', document_id: r.document_id, version_id: gone.version_id, from });
    }
  }

  const retained = retainIds.size
    ? (
        await sql<SegRow[]>`
          select s.id, s.document_id, s.kind, vs.label, vs.path, s.text, s.tokens, s.material, vs.ordinal
          from segments s join documents d on d.id = s.document_id
          join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
          where s.id = any(${[...retainIds]})`
      ).map((r) => asEv(r))
    : [];
  for (const e of retained) evById.set(e.id, e);
  for (const c of pending)
    if (c.to) c.to = { id: c.to.id, label: evById.get(c.to.id)?.label ?? '', text: evById.get(c.to.id)?.text ?? '' };

  // Evidence the previous revision did not have.
  const had = new Set(prior.evidence_segment_ids ?? []);
  const fresh = ev.filter((e) => e.role === 'current' && !had.has(e.id) && !targets.has(e.id));
  if (fresh.length) {
    const lineage = await sql<
      {
        segment_id: string;
        change: string;
        prev_segment_id: string | null;
        version_id: string;
        document_id: string;
        version_seq: number | null;
      }[]
    >`
      select vs.segment_id, vs.change, vs.prev_segment_id, vs.version_id, d.id as document_id, v.version_seq
      from version_segments vs join documents d on d.current_version_id = vs.version_id join document_versions v on v.id = vs.version_id
      where vs.segment_id = any(${fresh.map((e) => e.id)})`;
    const of = new Map(lineage.map((l) => [l.segment_id, l]));
    const older = [...new Set(lineage.map((l) => l.prev_segment_id).filter((x): x is string => !!x && had.has(x)))];
    const olderRows = older.length
      ? await sql<
          { id: string; label: string; text: string }[]
        >`select id, label, text from segments where id = any(${older})`
      : [];
    const olderById = new Map(olderRows.map((r) => [r.id, r]));
    const knownDocs = new Set(prior.evidence_document_ids ?? []);
    for (const e of fresh) {
      const l = of.get(e.id);
      const to = { id: e.id, label: e.label, text: e.text };
      const prev = l?.prev_segment_id ? olderById.get(l.prev_segment_id) : undefined;
      // The clause was among the evidence before, in other words: amended, though no line cited it.
      if (l && prev && l.change === 'modified')
        pending.push({
          kind: 'modified',
          why: 'revision',
          document_id: e.document_id,
          version_id: l.version_id,
          from: prev,
          to,
        });
      // "Added by an amendment" needs an edition before it. In a first edition everything is new; what turns up
      // there later was read better (a picture, a table), not enacted.
      else {
        const known = knownDocs.has(e.document_id);
        const enacted = known && l?.change === 'added' && (l.version_seq ?? 1) > 1;
        pending.push({
          kind: 'added',
          why: enacted ? 'revision' : 'new_source',
          document_id: e.document_id,
          version_id: l?.version_id ?? null,
          to,
          ...(known && !enacted ? { quiet: true } : {}),
        });
      }
    }
  }

  const versionIds = [...new Set(pending.map((c) => c.version_id).filter((x): x is string => !!x))];
  const versions = new Map(
    (versionIds.length
      ? await sql<{ id: string; date: string | null; rule_no: string | null }[]>`
          -- An edition that does not state its date is dated by its arrival.
          select id, coalesce(issued_date, effective_date, created_at::date)::text as date, meta->'header'->>'rule_no' as rule_no from document_versions where id = any(${versionIds})`
      : []
    ).map((v) => [v.id, v]),
  );
  const changes = pending.map((c) => ({
    ...c,
    date: versions.get(c.version_id ?? '')?.date ?? null,
    rule_no: versions.get(c.version_id ?? '')?.rule_no ?? null,
  }));
  const earlier = earlierIds.size
    ? (
        await sql<
          { id: string; document_id: string; label: string; text: string; tokens: number }[]
        >`select id, document_id, label, text, tokens from segments where id = any(${[...earlierIds]})`
      ).map(
        (r): Ev => ({
          id: r.id,
          document_id: r.document_id,
          label: r.label,
          path: [],
          text: r.text,
          shown: r.text,
          tokens: r.tokens,
          role: 'old',
          change: 'modified',
        }),
      )
    : [];
  return { changes, retained, earlier };
}

const AmendReply = z.object({
  edits: z
    .array(
      z.object({
        action: z.string(),
        line: z.number().nullish(),
        after: z.number().nullish(),
        text: z.string().nullish(),
      }),
    )
    .default([]),
  summary: z.string().nullish(),
});

/**
 * Have an editor amend the previous revision for the given changes. Returns the edited
 * lines; the caller verifies them like any other writing.
 */
export async function amendDraft(
  title: string,
  prior: Prior,
  priorLines: string[],
  ev: Ev[],
  changes: SourceChange[],
  docs: Map<string, DocInfo>,
  offered: Linkable[],
  taskId: string,
  locked: (line: string) => boolean,
  /** The page's blocks of code, each a line of `priorLines`: shown to the editor as they are, and renewed by code (page-code.ts). */
  code: PageCode,
  notes: string[] = [],
  /** Clauses as they read before an earlier amendment, which lines of the page cite for the value they gave then. */
  earlier: Ev[] = [],
): Promise<{ applied: Applied; summary: string | null; summaryChanged: boolean }> {
  const numberOf = new Map(ev.map((e, i) => [e.id, i + 1]));
  const olds = [
    ...new Map(
      [...changes.filter((c) => c.from).map((c) => c.from!), ...earlier].map((o) => [o.id, { id: o.id, text: o.text }]),
    ).values(),
  ];
  const oldNumber = new Map(olds.map((o, i) => [o.id, i + 1]));
  const local = (t: string) =>
    t
      .replace(MARK, '')
      .replace(/\[@([a-z0-9_]+)\]/g, (_, id: string) =>
        numberOf.has(id) ? `[S${numberOf.get(id)}]` : oldNumber.has(id) ? `[O${oldNumber.get(id)}]` : '',
      )
      .replace(/\{\{원문:([a-z0-9_]+)\}\}/g, (_, id: string) =>
        numberOf.has(id) ? `{{${words.embed}:S${numberOf.get(id)}}}` : '',
      );
  const citing = (id: string) => {
    const at = priorLines.flatMap((l, i) => (l.includes(`[@${id}]`) ? [`L${i + 1}`] : []));
    if ((prior.summary ?? '').includes(`[@${id}]`)) at.unshift('L0');
    return at.length ? at.join(', ') : words.none;
  };
  const clip = (t: string) => (t.length > 3000 ? `${t.slice(0, 3000)}\n${prompts.evidence.cut}` : t);
  const edition = (c: SourceChange) => {
    const d = docs.get(c.document_id);
    return (d?.kept ? [prompts.evidence.unnamed, c.date] : [d?.title, c.rule_no, c.date]).filter(Boolean).join(', ');
  };
  const shown = changes.map((c, i) => {
    const n = i + 1;
    if (c.kind === 'modified') {
      let was = c.from!.text;
      let now = c.to!.text;
      if (was.length + now.length > 2400) {
        const a = linesOnlyIn(was, now);
        const b = linesOnlyIn(now, was);
        if (a.length + b.length > 0) {
          was = prompts.evidence.onlyChanged(a);
          now = prompts.evidence.onlyChanged(b);
        }
      }
      // Spelled out, because a paragraph that is simply gone is the change most easily overlooked.
      const gone = linesOnlyIn(c.from!.text, c.to!.text);
      const come = linesOnlyIn(c.to!.text, c.from!.text);
      return prompts.amend.modified({
        n,
        o: oldNumber.get(c.from!.id)!,
        s: numberOf.get(c.to!.id)!,
        label: c.to!.label,
        edition: edition(c),
        citing: citing(c.from!.id),
        was: clip(was),
        now: clip(now),
        gone: clip(gone.join('\n')),
        come: clip(come.join('\n')),
        words: wordsChanged(c.from!.text, c.to!.text).join('; '),
      });
    }
    if (c.kind === 'removed')
      return prompts.amend.removed({
        n,
        o: oldNumber.get(c.from!.id)!,
        label: c.from!.label,
        edition: edition(c),
        citing: citing(c.from!.id),
        text: clip(c.from!.text),
      });
    return prompts.amend.added({
      n,
      s: numberOf.get(c.to!.id)!,
      label: c.to!.label,
      edition: edition(c),
      enacted: c.why === 'revision',
      text: clip(figureForReader(c.to!.text)),
    });
  });
  const newFigures = changes.flatMap((c) =>
    c.kind !== 'removed' && c.to && isFigureText(c.to.text) ? [`S${numberOf.get(c.to.id)}`] : [],
  );
  const figureNote = newFigures.length ? `\n\n${prompts.evidence.figures(newFigures.join(', '))}` : '';
  const listing = new Set(ev.flatMap((e) => (e.lists ? [e.id] : [])));
  const newTallies = changes.flatMap((c) =>
    c.kind !== 'removed' && c.to && isTallyText(c.to.text) && !listing.has(c.to.id)
      ? [`S${numberOf.get(c.to.id)}`]
      : [],
  );
  const tallyNote = newTallies.length ? `\n\n${prompts.evidence.tallies(newTallies.join(', '))}` : '';
  const newTalks = changes.flatMap((c) =>
    c.kind !== 'removed' && c.to && ev.find((e) => e.id === c.to!.id)?.talk ? [`S${numberOf.get(c.to.id)}`] : [],
  );
  const talkNote = newTalks.length ? `\n\n${prompts.evidence.talks(newTalks.join(', '))}` : '';
  // A list of people that changed is told by how many are in each unit now, which its changed lines do not say.
  const newLists = changes.flatMap((c) => {
    const e = c.kind !== 'removed' && c.to && listing.has(c.to.id) && ev.find((x) => x.id === c.to!.id);
    return e ? [{ n: `S${numberOf.get(e.id)}`, counted: e.counted ?? '' }] : [];
  });
  const peopleNote = newLists.length
    ? `\n\n${newLists.map((l) => `[${l.n}]\n${l.counted}`).join('\n\n')}\n\n${prompts.evidence.people(newLists.map((l) => l.n).join(', '))}`
    : '';
  const article = [
    `L0 (${prompts.verify.lead}): ${local(prior.summary ?? '')}`,
    ...priorLines.flatMap((l, i) => (l.trim() && !isTombstone(l) ? [`L${i + 1}: ${code.back(local(l))}`] : [])),
  ];

  const reply = await chatJson(
    {
      purpose: 'compile.amend',
      taskId,
      system: amendSystem(),
      maxTokens: 8000,
      temperature: 0.1,
      // A reviewer's reasons go first: the request itself is read in the order it is laid out.
      user: `${notes.length ? `${prompts.writer.instructions(notes.map((p) => `- ${p}`).join('\n'))}\n\n` : ''}${prompts.amend.user(title, article.join('\n'), `${shown.join('\n\n')}${figureNote}${tallyNote}${talkNote}${peopleNote}`)}`,
    },
    AmendReply,
  );

  // An earlier value is cited to the clause as it read then ([O2]), and only beside a value cited to a clause in force.
  const resolveLine = (l: string) => {
    const earlierCites: string[] = [];
    const held = unlabel(l)
      .replace(MARK, '')
      .replace(/\[O\d+(?:\s*[,，]\s*O?\d+)*\]/g, (m) => {
        earlierCites.push(
          [...m.matchAll(/\d+/g)]
            .flatMap((x) => (olds[Number(x[0]) - 1] ? [`[@${olds[Number(x[0]) - 1]!.id}]`] : []))
            .join(''),
        );
        return `\u0001${earlierCites.length - 1}\u0001`;
      });
    const r = resolveIn(held, ev);
    return r.text
      .replace(/\u0001(\d+)\u0001/g, (_, i: string) => (r.used.length > 0 ? earlierCites[Number(i)]! : ''))
      .trimEnd();
  };
  const texts = ev.map((e) => e.text);
  const resolve = (text: string) =>
    rewriteLinks(code.settle(text, ev).split('\n').map(resolveLine).join('\n'), offered, texts);
  // A line struck by an earlier edition of a document goes when that document is amended again.
  const amendedDocs = new Set(changes.filter((c) => c.why === 'revision').map((c) => c.document_id));
  const drop = new Set(
    (prior.meta?.amendments ?? [])
      .filter((a) => a.kind === 'removed' && amendedDocs.has(a.document_id))
      .map((a) => a.id),
  );
  const edits = reply.edits.map((e) => ({
    action: e.action,
    line: e.line ?? undefined,
    after: e.after ?? undefined,
    text: e.text ?? undefined,
  }));
  const evText = new Map([...olds.map((o) => [o.id, o.text] as const), ...ev.map((e) => [e.id, e.text] as const)]);
  const held = (l: string) => locked(l) || code.linesOf(l).length > 0;
  const applied = applyEdits(priorLines, edits, changes, resolve, drop, held, (id) => evText.get(id));

  // The summary: the editor's, when it gave one that cites something; otherwise what of the old one still holds, pointed at the sources as they are now.
  const proposed = reply.summary?.trim() ? resolve(reply.summary).replace(/\s+/g, ' ').trim() : '';
  if (proposed && citedIds(proposed).length > 0) return { applied, summary: proposed, summaryChanged: true };
  const old = prior.summary ?? '';
  const kept = keptLead(old, changes, (id) => evText.get(id));
  return { applied, summary: citedIds(kept).length ? kept : null, summaryChanged: kept !== old };
}
