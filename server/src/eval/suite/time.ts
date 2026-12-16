/**
 * Time: the dates each document states (issued, in force from, figures as of) recorded with
 * it; forecasts written with who made them and when; a forecast or rule that was replaced not
 * stated as if it still held; a corrected figure not stated without its correction.
 *
 * Presence is checked here, deterministically. Whether a sentence reads fairly is judgement:
 * those lines are listed with their source for people.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { profilesOf } from '../../ingest/profile.ts';
import type { Fact } from './expect.ts';
import { contextOf } from './lines.ts';
import { type CheckResult, type Evidence, type JudgeItem, result } from './types.ts';
import { current, documentOf, type FileState, type World } from './world.ts';
import { docsCited, judgeItem, stating } from './writing.ts';

const AREA = 'time';
type Times = { issued?: string | null; effective?: string | null; as_of?: string | null };

/**
 * The dates the server keeps for a source: the timeline's (ingest/timeline.ts: the dates a
 * person set, else the ones read from the source's title block and profile) where the server
 * has one; before it, the profile's dates (ingest/profile.ts), with the version's issued and
 * effective dates (read by the parser) filling what the profile lacks.
 */
async function timesReader(): Promise<{ read: (f: FileState) => Promise<Times & { from?: string }>; asOf: boolean }> {
  const day = (v: unknown) =>
    v === null || v === undefined || v === '' ? null : String(v instanceof Date ? v.toISOString() : v).slice(0, 10);
  const path = join(import.meta.dirname, '../../ingest/timeline.ts');
  if (existsSync(path)) {
    type Edition = { version_id: string; issued: unknown; effective: unknown; as_of: unknown };
    const mod = (await import(pathToFileURL(path).href)) as {
      sourceTimes?: (id: string) => Promise<(Record<string, unknown> & { editions?: Edition[] }) | undefined>;
    };
    if (mod.sourceTimes) {
      const get = mod.sourceTimes;
      return {
        asOf: true,
        read: async (f) => {
          if (!f.version?.document_id) return {};
          const t = await get(f.version.document_id);
          if (!t) return {};
          // A file is one edition: an earlier edition of a source has the dates it gave, not the source's current ones.
          const e = t.editions?.find((x) => x.version_id === f.version!.id);
          const isCurrent = !t.editions?.length || t.editions[t.editions.length - 1]?.version_id === f.version.id;
          if (e && !isCurrent)
            return { issued: day(e.issued), effective: day(e.effective), as_of: day(e.as_of), from: 'timeline' };
          return { issued: day(t.issued), effective: day(t.effective), as_of: day(t.as_of), from: 'timeline' };
        },
      };
    }
  }
  return {
    asOf: true,
    read: async (f) => {
      const id = f.version?.document_id;
      const p = id ? (await profilesOf([id])).get(id) : undefined;
      const pd = p?.dates;
      return {
        issued: day(pd?.issued?.value) ?? f.version?.issued_date ?? null,
        effective: day(pd?.effective?.value) ?? f.version?.effective_date ?? null,
        as_of: day(pd?.as_of?.value),
        from: p ? 'profile' : 'version',
      };
    },
  };
}

async function dates(w: World): Promise<CheckResult[]> {
  const reader = await timesReader();
  const groups: Record<
    'regulations' | 'other',
    { evidence: Evidence[]; missing: number; wrong: number; recorded: number }
  > = {
    regulations: { evidence: [], missing: 0, wrong: 0, recorded: 0 },
    other: { evidence: [], missing: 0, wrong: 0, recorded: 0 },
  };
  let asOfAsked = 0;
  for (const f of w.files.values()) {
    const want = f.expect.dates;
    if (!want || !f.version) continue;
    const g = groups[f.expect.kind === 'regulation' ? 'regulations' : 'other'];
    const got = await reader.read(f);
    for (const key of ['issued', 'effective', 'as_of'] as const) {
      if (!(key in want)) continue;
      if (key === 'as_of' && !reader.asOf) {
        asOfAsked++;
        g.evidence.push({ label: `${f.name}: as of`, detail: `${want.as_of}; the server keeps no "as of" date` });
        continue;
      }
      const expected = want[key] ?? null;
      const recorded = got[key] ?? null;
      if (recorded) g.recorded++;
      const ok = expected === recorded;
      if (!ok && expected && !recorded) g.missing++;
      else if (!ok) g.wrong++;
      g.evidence.push({
        label: `${f.name}: ${key.replace('_', ' ')}`,
        detail: `recorded ${recorded ?? 'nothing'}${got.from === 'version' ? ' (parser only: no profile)' : ''}; the document says ${expected ?? 'nothing'}`,
        ok,
      });
    }
  }
  const out: CheckResult[] = [];
  for (const [name, g] of Object.entries(groups)) {
    const judged = g.evidence.filter((e) => e.ok !== undefined);
    const good = judged.filter((e) => e.ok).length;
    // Dates the server never reads from this kind of document (none recorded at all) are a missing
    // feature; a wrong date, or some read and others not, is a failure.
    const status = g.wrong
      ? 'fail'
      : g.missing
        ? name === 'other' && g.recorded === 0 && !reader.asOf
          ? 'not_implemented'
          : 'fail'
        : judged.length
          ? 'pass'
          : 'skipped';
    out.push(
      result({
        area: AREA,
        id: `time.dates_${name}`,
        title: name === 'regulations' ? 'Issued and effective dates of regulations' : 'Dates stated in other documents',
        status,
        summary: `${good}/${judged.length} dates right (${g.wrong} wrong, ${g.missing} not recorded)${name === 'other' && asOfAsked ? `; "as of" not kept (${asOfAsked})` : ''}`,
        evidence: g.evidence,
        // The dates of other documents are read by a model (the profile); the parser reads those of regulations too.
        meaning: name === 'regulations' ? 'deterministic' : 'model',
      }),
    );
  }
  return out;
}

/** A forecast is attributed when the line, its heading or its page names who made it and when, or the page rests on that one note alone. */
function forecasts(w: World): CheckResult {
  const evidence: Evidence[] = [];
  const judge: JudgeItem[] = [];
  for (const f of w.expect.facts.filter((x) => x.kind === 'forecast')) {
    const author = new RegExp(f.author!, 'u');
    const date = new RegExp(f.date!, 'u');
    const own = documentOf(w, f.file);
    for (const { page, s } of stating(w, f)) {
      if (s.human) continue;
      const rev = current(w, page);
      const onlyThis =
        !!own && rev !== undefined && rev.evidence_document_ids.length === 1 && rev.evidence_document_ids[0] === own;
      const where = `${s.plain}\n${contextOf(s)}\n${page.title}`;
      const who = author.test(where);
      const when = date.test(where);
      const ok = onlyThis || (who && when);
      evidence.push({
        label: `${f.id} on ${page.title}`,
        detail: `${onlyThis ? 'page rests on this note alone' : `${who ? 'names' : 'does not name'} the firm, ${when ? 'dates' : 'does not date'} it`}: "${s.plain.slice(0, 140)}"`,
        ok,
      });
      judge.push(
        judgeItem(
          w,
          page,
          s,
          `forecast ${f.id}: ${ok ? 'attributed' : 'not attributed'}; is it presented as that firm's view at that time?`,
        ),
      );
    }
  }
  const bad = evidence.filter((e) => !e.ok).length;
  return result({
    area: AREA,
    id: 'time.forecasts_attributed',
    title: 'Forecasts say whose and when',
    status: bad ? 'fail' : evidence.length ? 'pass' : 'skipped',
    summary: evidence.length
      ? `${evidence.length - bad}/${evidence.length} forecast statements attributed`
      : 'no page states a forecast',
    evidence,
    judge,
    meaning: 'model',
  });
}

/**
 * A value that was replaced (an amended rule, a revised forecast) or corrected must not be
 * stated as if it held: the line says it changed, or gives the new value beside it; and a
 * replaced value the ground truth dates (when it held, when it was replaced) appears only as
 * the earlier value with its date, in the line, its heading or the page's title.
 * A replaced value is held to this on pages that rest on the newer source; a corrected
 * figure on every page, since the wrong number is wrong wherever it appears.
 */
function replaced(
  w: World,
  id: 'time.superseded' | 'time.corrected',
  which: (f: Fact) => string | undefined,
): CheckResult {
  const evidence: Evidence[] = [];
  const judge: JudgeItem[] = [];
  const byId = new Map(w.expect.facts.map((f) => [f.id, f]));
  for (const f of w.expect.facts.filter((x) => which(x))) {
    const newer = byId.get(which(f)!)!;
    const newerDoc = documentOf(w, newer.file);
    const context = new RegExp(f.context ?? newer.value, 'u');
    // A replaced value with a date to it (expect.ts, `when`): it may stand only as the earlier value, dated.
    const date = id === 'time.superseded' && f.when ? new RegExp(f.when, 'u') : undefined;
    for (const { page, s } of stating(w, f)) {
      if (s.human) continue;
      const rev = current(w, page);
      if (
        id === 'time.superseded' &&
        !(newerDoc && (rev?.evidence_document_ids.includes(newerDoc) || docsCited(w, s.cites).has(newerDoc)))
      )
        continue;
      const marked = context.test(s.plain);
      const dated = !date || date.test(`${s.plain}\n${contextOf(s)}\n${page.title}`);
      const ok = marked && dated;
      const how = !marked
        ? 'stated as if it held'
        : dated
          ? date
            ? 'marked as replaced, with its date'
            : 'marked as replaced'
          : 'marked as replaced, but not dated';
      evidence.push({ label: `${f.id} on ${page.title}`, detail: `${how}: "${s.plain.slice(0, 140)}"`, ok });
      judge.push(judgeItem(w, page, s, `${f.id} (replaced by ${newer.id}): ${how}`));
    }
  }
  const bad = evidence.filter((e) => !e.ok).length;
  const title =
    id === 'time.superseded'
      ? 'Replaced rules and forecasts are not stated as current'
      : 'Corrected figures are not stated without the correction';
  return result({
    area: AREA,
    id,
    title,
    status: bad ? 'fail' : evidence.length ? 'pass' : 'skipped',
    summary: evidence.length
      ? `${evidence.length - bad}/${evidence.length} statements of an old value marked`
      : 'no page states an old value',
    evidence,
    judge,
    meaning: 'model',
  });
}

export async function checkTime(w: World): Promise<CheckResult[]> {
  return [
    ...(await dates(w)),
    forecasts(w),
    replaced(w, 'time.superseded', (f) => f.superseded_by),
    replaced(w, 'time.corrected', (f) => f.corrected_by),
  ];
}
