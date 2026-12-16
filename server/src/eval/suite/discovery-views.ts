/**
 * What the pages the editors found for themselves (topics of kind 'synthesis') must never do,
 * checked without a model: put a forecast or a view in no one's mouth, state a figure several
 * authors did not give as if they had (an average, a "consensus"), or set rules beside analysts'
 * reports as one subject. Read by discovery.ts.
 *
 * A source holds views when its profile says it holds opinions or forecasts (ingest/profile.ts),
 * or, for a source not profiled, when the ingest card took it for a report. A source holds rules
 * when its profile says so, or its card took it for a regulation.
 */

import { factsOf } from '../../compile/document-facts.ts';
import { sql } from '../../db.ts';
import { profilesOf } from '../../ingest/profile.ts';
import { contextOf, numbersIn, sourceNumbers, statements, supported } from './lines.ts';
import { type CheckResult, type Evidence, result } from './types.ts';
import { current, readable, short, type World } from './world.ts';

const AREA = 'discovery';

type Holds = { views: boolean; rules: boolean };

async function whatSourcesHold(ids: string[]): Promise<Map<string, Holds>> {
  const out = new Map<string, Holds>();
  if (ids.length === 0) return out;
  const cards = await sql<
    { id: string; doc_type: string | null }[]
  >`select id, doc_type from documents where id = any(${ids})`;
  for (const c of cards) out.set(c.id, { views: c.doc_type === 'report', rules: c.doc_type === 'regulation' });
  for (const [id, p] of await profilesOf(ids)) {
    out.set(id, {
      views: p.stance.some((s) => s.kind === 'opinions'),
      rules: p.stance.some((s) => s.kind === 'rules'),
    });
  }
  return out;
}

const compact = (s: string): string => s.replace(/\s+/g, '').toLowerCase();

/** A statement without its dates: the date a view was given is its attribution, not a figure of it. */
const withoutDates = (s: string): string =>
  s.replace(
    /\d{4}-\d{1,2}-\d{1,2}|\d{4}\s*년\s*\d{1,2}\s*월(?:\s*\d{1,2}\s*일)?|\d{4}\.\s*\d{1,2}\.(?:\s*\d{1,2}\.?)?/g,
    ' ',
  );

/**
 * Whether a text names one of these voices: the whole name without spaces, or its first two
 * letters ("서린" for 서린투자리서치). The short form can be met by another name that begins alike, so
 * a pass here is a floor, not a proof.
 */
export function names(text: string, voices: string[]): boolean {
  const t = compact(text);
  return voices.some((v) => {
    const c = compact(v);
    return c.length > 0 && (t.includes(c) || (c.length > 2 && t.includes(c.slice(0, 2))));
  });
}

export async function checkViews(w: World): Promise<CheckResult[]> {
  const pages = readable(w).filter((p) => p.kind === 'synthesis');
  const docIds = [...new Set(pages.flatMap((p) => current(w, p)?.evidence_document_ids ?? []))];
  const holds = await whatSourcesHold(docIds);
  const facts = await factsOf(docIds);

  const unnamed: Evidence[] = [];
  const merged: Evidence[] = [];
  const mixed: Evidence[] = [];
  let figures = 0;
  for (const p of pages) {
    const r = current(w, p)!;
    const docs = r.evidence_document_ids;
    if (docs.some((d) => holds.get(d)?.views) && docs.some((d) => holds.get(d)?.rules)) {
      mixed.push({
        label: p.title,
        detail: `draws on sources holding rules and sources holding views: ${docs.map((d) => facts.get(d)?.title ?? d).join(', ')}`,
        ok: false,
      });
    }
    for (const st of statements(r)) {
      if (st.exempt || st.human) continue;
      const cited = st.cites.map((id) => w.segments.get(id)).filter((s): s is NonNullable<typeof s> => !!s);
      for (const q of numbersIn(withoutDates(st.plain))) {
        const from = cited.filter((s) => supported(q, sourceNumbers([s.text])));
        const viewDocs = [...new Set(cited.map((s) => s.document_id))].filter((d) => holds.get(d)?.views);
        if (from.length === 0) {
          // A figure none of its cited sources gives, citing the views of two or more sources: theirs put together.
          if (viewDocs.length >= 2)
            merged.push({
              label: p.title,
              detail: `${q.raw} in "${short(st.plain, 120)}" is in none of the ${viewDocs.length} sources it cites`,
              ok: false,
            });
          continue;
        }
        const own = [...new Set(from.map((s) => s.document_id))].filter((d) => holds.get(d)?.views);
        if (own.length === 0) continue;
        figures++;
        const voices = own.flatMap((d) => facts.get(d)?.voices ?? []);
        if (voices.length && !names(`${contextOf(st)} ${st.plain}`, voices)) {
          unnamed.push({
            label: p.title,
            detail: `${q.raw} in "${short(st.plain, 120)}" names neither ${[...new Set(voices)].slice(0, 3).join(' nor ')}`,
            ok: false,
          });
        }
      }
    }
  }
  const skipped = pages.length === 0;
  return [
    result({
      area: AREA,
      id: 'discovery.views_attributed',
      title: 'A figure from an author’s view or forecast names its author on pages across sources',
      status: skipped ? 'skipped' : unnamed.length ? 'fail' : 'pass',
      summary: skipped
        ? 'no page across sources'
        : `${figures - unnamed.length}/${figures} figures from views name who gave them`,
      evidence: unnamed.slice(0, 40),
      meaning: 'model',
    }),
    result({
      area: AREA,
      id: 'discovery.no_merged_figures',
      title: 'No figure on a page across sources is several authors’ figures put together',
      status: skipped ? 'skipped' : merged.length ? 'fail' : 'pass',
      summary: skipped ? 'no page across sources' : `${merged.length} figure(s) found in none of the views they cite`,
      evidence: merged.slice(0, 40),
      meaning: 'model',
    }),
    result({
      area: AREA,
      id: 'discovery.rules_apart_from_views',
      title: 'No page across sources sets rules and analysts’ views up as one subject',
      status: skipped ? 'skipped' : mixed.length ? 'fail' : 'pass',
      summary: skipped ? 'no page across sources' : `${mixed.length} page(s) drawing on both`,
      evidence: mixed,
      meaning: 'deterministic',
    }),
  ];
}
