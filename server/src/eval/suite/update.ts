/**
 * Update: amended editions arrive after everything else is written up (expect.json,
 * `amendments`: the city regulation, and the Dongbu District rules under a name of their own).
 * Each must be filed as the next version of the source it amends, its articles matched with the
 * old edition's; only pages that cite a changed passage, or a passage of another source that
 * repeats a changed clause as it read before (compile/restated.ts), may be written again, and
 * every page citing a changed passage must be; pages resting on other sources stay as they were; pages that cite an amended
 * source cite its current wording afterwards (a clause as it read before, cited for the value it
 * gave then and listed in the revision's meta.earlier, is cited on purpose). For every value an amendment replaced
 * (`superseded_by` between the two editions' facts), every page resting on the source that
 * states the subject states the new value, and no page that stated the old value before the
 * amendment loses the fact. (That the old value appears only as the earlier one, with its date,
 * is time.superseded.)
 *
 * The pages as they stood before and after are the demo run's snapshots (demo-run.json). An
 * edition taken in outside the amendment phase (by hand, later) is not bracketed by them: the
 * checks of which pages were written again leave it out and say so; the others read the pages
 * as they stand.
 */
import { restatingPassages } from '../../compile/restated.ts';
import { sql } from '../../db.ts';
import type { Amendment, Fact } from './expect.ts';
import { statements } from './lines.ts';
import { type CheckResult, type Evidence, type JudgeItem, result } from './types.ts';
import { current, documentOf, type Page, readable, short, type VersionRow, type World } from './world.ts';
import { docsCited, judgeItem, statesFact } from './writing.ts';

const AREA = 'update';

interface Edition {
  a: Amendment;
  oldV?: VersionRow;
  newV?: VersionRow;
  doc?: string;
}

export async function checkUpdate(w: World): Promise<CheckResult[]> {
  const base = { area: AREA, meaning: 'deterministic' as const };
  const editions: Edition[] = w.expect.amendments.map((a) => ({
    a,
    oldV: w.files.get(a.from)?.version,
    newV: w.files.get(a.to)?.version,
    doc: documentOf(w, a.to),
  }));
  const out: CheckResult[] = [];

  // ── each amended edition, article by article against the one before
  const align: Evidence[] = [];
  const changed = new Set<string>();
  for (const { a, oldV, newV } of editions) {
    if (!oldV || !newV) {
      align.push({ label: a.to, detail: `${!oldV ? a.from : a.to} was not taken in`, ok: false });
      continue;
    }
    const placed = w.placed.get(newV.id) ?? [];
    const removed = await sql<
      { segment_id: string }[]
    >`select segment_id from version_removed where version_id = ${newV.id}`;
    const same = oldV.document_id === newV.document_id && (newV.version_seq ?? 0) > (oldV.version_seq ?? 0);
    align.push({
      label: `${a.to}: same document`,
      detail:
        oldV.document_id === newV.document_id
          ? `both editions filed under ${oldV.document_id}, as versions ${oldV.version_seq} and ${newV.version_seq}`
          : `filed as two documents (${oldV.document_id}, ${newV.document_id})`,
      ok: same,
    });
    const want = (label: string) =>
      a.modified.some((m) => label.startsWith(m))
        ? 'modified'
        : a.added.some((m) => label.startsWith(m))
          ? 'added'
          : 'same';
    for (const p of placed) {
      const expected = want(p.label);
      const ok = (p.change ?? 'same') === expected;
      if (!ok || expected !== 'same')
        align.push({ label: `${a.to}: ${p.label}`, detail: `${p.change ?? 'no mark'}; expected ${expected}`, ok });
    }
    for (const label of [...a.modified, ...a.added])
      if (!placed.some((p) => p.label.startsWith(label)))
        align.push({ label: `${a.to}: ${label}`, detail: 'no such passage in the new edition', ok: false });
    align.push({
      label: `${a.to}: removed passages`,
      detail: `${removed.length}; expected ${a.removed.length}`,
      ok: removed.length === a.removed.length,
    });
    // A passage changed when the new edition replaced it: its id is the previous segment of a modified passage.
    for (const p of placed) if (p.change === 'modified' && p.prev_segment_id) changed.add(p.prev_segment_id);
    for (const r of removed) changed.add(r.segment_id);
  }
  const badAlign = align.filter((e) => e.ok === false).length;
  out.push(
    result({
      ...base,
      id: 'update.alignment',
      title: 'Each amendment is filed with the source it amends and matched with its old edition',
      status: badAlign ? 'fail' : 'pass',
      summary: badAlign
        ? `${badAlign} finding(s) out of place`
        : editions.map(({ a }) => `${a.to}: ${a.modified.length} changed, ${a.added.length} added`).join('; '),
      evidence: align,
    }),
  );

  // ── which pages were written again during the amendment phase
  const before = w.run?.snapshots.before_amendment;
  const after = w.run?.snapshots.after_amendment;
  if (!before || !after) {
    const why = w.run
      ? 'the demo run did not reach the end of the amendment phase'
      : 'no demo-run.json: run `pnpm demo` first';
    for (const [id, title] of [
      ['update.only_cited_changed', 'Only pages citing a changed passage are written again'],
      ['update.others_untouched', 'Pages resting on other sources are left alone'],
    ] as const)
      out.push(result({ ...base, meaning: 'model', id, title, status: 'skipped', summary: why }));
  } else {
    // Only editions taken in during the amendment phase are bracketed by its two snapshots.
    const phase = w.run!.phases.find((p) => p.name === 'amendment');
    const within = (v?: VersionRow) =>
      !!v &&
      !!phase?.finished_at &&
      new Date(v.created_at).getTime() >= new Date(phase.started_at).getTime() &&
      new Date(v.created_at).getTime() <= new Date(phase.finished_at).getTime();
    const bracketed = editions.filter((e) => within(e.newV));
    const outside: Evidence[] = editions
      .filter((e) => e.newV && !within(e.newV))
      .map((e) => ({
        label: e.a.to,
        detail: `taken in at ${new Date(e.newV!.created_at).toISOString()}, outside the amendment phase: the snapshots do not bracket it, so it is left out here (update.current_values and update.facts_kept read the pages as they stand)`,
      }));
    const amendedDocs = new Set(bracketed.map((e) => e.doc).filter((d): d is string => !!d));
    const changedHere = new Set([...changed].filter((s) => amendedDocs.has(w.segments.get(s)?.document_id ?? '')));
    const title = (id: string) => w.pages.get(id)?.title ?? id;
    const rewritten = Object.keys(after).filter(
      (id) => before[id] && before[id]!.revision_id !== after[id]!.revision_id,
    );
    const added = Object.keys(after).filter((id) => !before[id]);
    const citedChanged = Object.keys(before).filter((id) => before[id]!.segments.some((s) => changedHere.has(s)));
    // A passage of another source that repeats a changed clause as it read before (compile/restated.ts):
    // the planner marks the pages citing it to be written again, with the clause as it now reads.
    const restating = new Set<string>();
    for (const doc of amendedDocs) for (const r of await restatingPassages(doc)) restating.add(r.passage);
    const restated = (id: string) => before[id]!.segments.filter((s) => restating.has(s)).length;

    const only: Evidence[] = [...outside];
    for (const id of rewritten) {
      const hit = before[id]!.segments.filter((s) => changedHere.has(s)).length;
      const again = restated(id);
      only.push({
        label: title(id),
        detail: hit
          ? `written again; cited ${hit} changed passage(s)`
          : again
            ? `written again; cited ${again} passage(s) repeating a changed clause as it read before (restated)`
            : 'written again, but cited no changed passage',
        ok: hit > 0 || again > 0,
      });
    }
    for (const id of Object.keys(before).filter(
      (x) => !rewritten.includes(x) && !citedChanged.includes(x) && restated(x) > 0,
    ))
      only.push({
        label: title(id),
        detail: `cites ${restated(id)} passage(s) repeating a changed clause as it read before, and was not written again`,
      });
    for (const id of citedChanged.filter((x) => !rewritten.includes(x))) {
      // A page whose current text no longer stands (retired, merged) is not a page left stale.
      const p = w.pages.get(id);
      only.push({
        label: title(id),
        detail: `cited a changed passage and was not written again${p?.status === 'retired' ? ' (retired since)' : ''}`,
        ok: p?.status === 'retired',
      });
    }
    for (const id of added) {
      const rests = after[id]!.documents.some((d) => amendedDocs.has(d));
      only.push({
        label: title(id),
        detail: `new page; rests on ${rests ? 'an amended source' : 'other sources only'}`,
        ok: rests,
      });
    }
    const badOnly = only.filter((e) => e.ok === false).length;
    out.push(
      result({
        ...base,
        meaning: 'model',
        id: 'update.only_cited_changed',
        title: 'Only pages citing a changed passage are written again, and all of them',
        status: badOnly ? 'fail' : bracketed.length ? 'pass' : 'skipped',
        summary: `${rewritten.length} rewritten, ${added.length} new, ${citedChanged.length} cited a changed passage; ${badOnly} out of place${outside.length ? `; ${outside.length} edition(s) taken in outside the phase left out` : ''}`,
        evidence: [{ label: 'changed passages of the old editions', detail: `${changedHere.size}` }, ...only],
      }),
    );

    const others: Evidence[] = Object.keys(before)
      // A page citing a passage that repeats a changed clause is within the amendment's reach (restated, above).
      .filter(
        (id) => !before[id]!.documents.some((d) => amendedDocs.has(d)) && !(restated(id) > 0 && rewritten.includes(id)),
      )
      .map((id) => {
        const same = after[id]?.revision_id === before[id]!.revision_id;
        return { label: title(id), detail: same ? 'unchanged' : 'written again during the amendment', ok: same };
      });
    const badOthers = others.filter((e) => !e.ok);
    out.push(
      result({
        ...base,
        meaning: 'model',
        id: 'update.others_untouched',
        title: 'Pages resting on other sources are left alone',
        status: badOthers.length ? 'fail' : 'pass',
        summary: `${others.length - badOthers.length}/${others.length} unchanged`,
        // Only what moved is worth reading; the unchanged pages are counted in the summary.
        evidence: [...outside, ...badOthers],
      }),
    );
  }

  // ── afterwards, pages cite each amended source as it now reads
  const stale: Evidence[] = [];
  let citing = 0;
  for (const { doc } of editions) {
    const cur = doc ? w.documents.get(doc)?.current_version_id : undefined;
    if (!doc || !cur) continue;
    const now = new Set((w.placed.get(cur) ?? []).map((p) => p.segment_id));
    for (const p of readable(w)) {
      if (p.kind === 'changes') continue; // a page of changes shows the old wording on purpose
      const rev = current(w, p);
      const reg = (rev?.cites ?? []).filter((s) => w.segments.get(s)?.document_id === doc);
      if (!reg.length) continue;
      citing++;
      // A clause as it read before an amendment, cited for the value it gave then, is cited on purpose (revision meta.earlier, compile/write/amend.ts).
      const earlier = new Set(Array.isArray(rev?.meta.earlier) ? (rev!.meta.earlier as string[]) : []);
      const old = reg.filter((s) => !now.has(s) && !earlier.has(s));
      if (old.length)
        stale.push({
          label: p.title,
          detail: `cites ${old.length} passage(s) of ${w.documents.get(doc)?.title ?? doc} that its current edition no longer has: ${old.map((s) => short(w.segments.get(s)?.label ?? s, 40)).join(', ')}`,
          ok: false,
        });
    }
  }
  out.push(
    result({
      ...base,
      meaning: 'model',
      id: 'update.current_wording',
      title: 'Pages cite each amended source as it now reads',
      status: stale.length ? 'fail' : citing ? 'pass' : 'skipped',
      summary: `${citing - stale.length}/${citing} pages citing an amended source cite its current wording`,
      evidence: stale,
    }),
  );

  out.push(...replacedValues(w, editions));
  return out;
}

/** The values an amendment replaced: a fact of the old edition superseded by one of the new. */
function replacedPairs(w: World, editions: Edition[]): Array<{ old: Fact; neu: Fact; doc: string }> {
  const byId = new Map(w.expect.facts.map((f) => [f.id, f]));
  const out: Array<{ old: Fact; neu: Fact; doc: string }> = [];
  for (const { a, doc } of editions) {
    if (!doc) continue;
    for (const old of w.expect.facts) {
      const neu = old.superseded_by ? byId.get(old.superseded_by) : undefined;
      if (neu && old.file === a.from && neu.file === a.to) out.push({ old, neu, doc });
    }
  }
  return out;
}

/** Whether a page's revision rests on a source: among its evidence, or cited by one of its lines. */
const restsOn = (w: World, rev: { evidence_document_ids: string[]; cites: string[] }, doc: string) =>
  rev.evidence_document_ids.includes(doc) || docsCited(w, rev.cites).has(doc);

function replacedValues(w: World, editions: Edition[]): CheckResult[] {
  const pairs = replacedPairs(w, editions);

  // (a) every page resting on the amended source that states the subject states the new value.
  const values: Evidence[] = [];
  const judge: JudgeItem[] = [];
  for (const { old, neu, doc } of pairs) {
    for (const page of readable(w)) {
      const rev = current(w, page);
      if (!rev) continue;
      const lines = statements(rev).filter((s) => !s.human);
      const olds = lines.filter((s) => statesFact(w, old, s));
      const news = lines.filter((s) => statesFact(w, neu, s));
      if (!olds.length && !news.length) continue;
      if (!restsOn(w, rev, doc)) {
        // Not within the amendment's reach: a page resting on other sources is left alone (update.others_untouched).
        if (olds.length)
          values.push({
            label: `${old.id} on ${page.title}`,
            detail: `rests on other sources only, not held to the amendment: "${short(olds[0]!.plain, 120)}"`,
          });
        continue;
      }
      const ok = news.length > 0;
      values.push({
        label: `${neu.id} on ${page.title}`,
        detail: ok
          ? `states the current value: "${short(news[0]!.plain, 120)}"`
          : `states only the earlier value: "${short(olds[0]!.plain, 120)}"`,
        ok,
      });
      if (!ok)
        judge.push(
          judgeItem(w, page, olds[0]!, `${old.id} was replaced by ${neu.id}; the page does not state the new value`),
        );
    }
  }
  const badValues = values.filter((e) => e.ok === false).length;
  const judgedValues = values.filter((e) => e.ok !== undefined).length;
  const a = result({
    area: AREA,
    meaning: 'model',
    id: 'update.current_values',
    title: 'Every page resting on an amended source that states a changed value states the new one',
    status: !pairs.length ? 'skipped' : badValues ? 'fail' : judgedValues ? 'pass' : 'skipped',
    summary: !pairs.length
      ? 'no value is replaced by an amendment taken in'
      : `${judgedValues - badValues}/${judgedValues} pages stating a changed value give the new one, counted once per value (${pairs.map((p) => p.neu.id).join(', ')})`,
    evidence: values,
    judge,
  });

  // (c) no page that stated the old value before the amendment loses the fact.
  const before = w.run?.snapshots.before_amendment;
  const kept: Evidence[] = [];
  if (before) {
    for (const { old, neu, doc } of pairs) {
      for (const [id, snap] of Object.entries(before)) {
        const then = (w.history.get(id) ?? []).find((r) => r.id === snap.revision_id);
        if (!then || !restsOn(w, then, doc)) continue;
        const stated = statements(then).filter((s) => !s.human && statesFact(w, old, s));
        if (!stated.length) continue;
        const page = w.pages.get(id) as Page | undefined;
        const label = `${neu.id} on ${page?.title ?? id}`;
        if (!page || page.status === 'retired' || !page.current_revision_id) {
          kept.push({ label, detail: 'retired since: not judged' });
          continue;
        }
        const now = current(w, page);
        const lines = now ? statements(now).filter((s) => !s.human) : [];
        const has = lines.filter((s) => statesFact(w, neu, s));
        const still = lines.filter((s) => statesFact(w, old, s));
        const detail = has.length
          ? `stated "${short(stated[0]!.plain, 80)}", now "${short(has[0]!.plain, 80)}"`
          : still.length
            ? `still states only the earlier value: "${short(still[0]!.plain, 100)}"`
            : `stated "${short(stated[0]!.plain, 100)}", and now states neither value`;
        kept.push({ label, detail, ok: has.length > 0 });
      }
    }
  }
  const badKept = kept.filter((e) => e.ok === false).length;
  const judgedKept = kept.filter((e) => e.ok !== undefined).length;
  const c = result({
    area: AREA,
    meaning: 'model',
    id: 'update.facts_kept',
    title: 'No page that stated a changed value loses the fact',
    status: !before ? 'skipped' : badKept ? 'fail' : judgedKept ? 'pass' : 'skipped',
    summary: !before
      ? w.run
        ? 'the demo run did not reach the amendment phase'
        : 'no demo-run.json: run `pnpm demo` first'
      : `${judgedKept - badKept}/${judgedKept} pages that stated an old value now state the new one, counted once per value`,
    evidence: kept,
  });
  return [a, c];
}
