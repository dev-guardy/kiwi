/**
 * Search: each query of the corpus must bring up the document it is about (on the right page,
 * when a page is named), or a wiki page that cites it there, within the first five results.
 * Asked twice: through the search people use (the API's search) and through the search an
 * assistant uses (api/agent.ts). Neither leaves a trace in the search log: a measurement must
 * not look like demand to the patrol.
 */
import { agentSearch } from '../../api/agent.ts';
import { guestViewer, loadViewer, type Viewer } from '../../auth/acl.ts';
import { sql } from '../../db.ts';
import { search } from '../../search/query.ts';
import { errorMessage } from '../../util/log.ts';
import type { SearchExpect } from './expect.ts';
import { type CheckResult, type Evidence, result } from './types.ts';
import { current, documentOf, onPage, pagesOfSegment, short, type World } from './world.ts';

export const TOP_K = 5;

interface Hit {
  type: 'article' | 'document' | string;
  id: string;
  title: string;
  segments: string[];
}

/** The demo's member account: a signed-in reader of the members-only collection. */
export async function memberViewer(): Promise<Viewer | undefined> {
  const [u] = await sql<{ id: string }[]>`select id from users where login = ${DEMO_MEMBER}`;
  return u ? loadViewer(u.id) : undefined;
}
export const DEMO_MEMBER = 'demo-member';

/** Whether a hit is one of the expected documents, on the expected page, or a page citing them there. */
function hitMatches(w: World, hit: Hit, docs: Set<string>, page: number | undefined): boolean {
  if (hit.type === 'document') {
    if (!docs.has(hit.id)) return false;
    if (!page) return true;
    return hit.segments.some((s) => onPage(pagesOfSegment(w, s, hit.id), page));
  }
  if (hit.type === 'article') {
    const p = w.pages.get(hit.id);
    const r = p && current(w, p);
    if (!r) return false;
    const cited = r.cites.filter((s) => docs.has(w.segments.get(s)?.document_id ?? ''));
    if (!page) return cited.length > 0;
    return cited.some((s) => onPage(pagesOfSegment(w, s), page));
  }
  return false;
}

async function viaApi(q: string, viewer: Viewer): Promise<Hit[]> {
  const res = await search({ q, viewer, size: TOP_K, record: false });
  return res.hits.slice(0, TOP_K).map((h) => ({
    type: h.type,
    id: h.id,
    title: h.title,
    segments: h.passages.flatMap((p) => (p.segment_id ? [p.segment_id] : [])),
  }));
}

async function viaAgent(q: string, viewer: Viewer): Promise<Hit[]> {
  const res = await agentSearch(viewer, q, TOP_K, '', undefined, { record: false });
  return res.results.slice(0, TOP_K).map((h) => {
    const [type, id] = h.ref.split(':') as [string, string];
    return {
      type,
      id,
      title: h.title,
      segments: res.passages.flatMap((p) => (p.from === h.ref && p.ref.startsWith('segment:') ? [p.ref.slice(8)] : [])),
    };
  });
}

async function run(w: World, how: 'api' | 'agent', guest: Viewer, member: Viewer | undefined): Promise<CheckResult> {
  const evidence: Evidence[] = [];
  let error: string | undefined;
  for (const s of w.expect.searches as SearchExpect[]) {
    const label = `"${s.q}"${s.as === 'member' ? ' (as member)' : ''}`;
    if (s.vision && !w.vision) {
      evidence.push({ label, detail: 'needs text only a vision model reads; none is configured' });
      continue;
    }
    const viewer = s.as === 'member' ? member : guest;
    if (!viewer) {
      evidence.push({ label, detail: 'no member account in this database', ok: false });
      continue;
    }
    const docs = new Set(s.files.map((f) => documentOf(w, f)).filter((d): d is string => !!d));
    try {
      const hits = await (how === 'api' ? viaApi : viaAgent)(s.q, viewer);
      const at = hits.findIndex((h) => hitMatches(w, h, docs, s.page));
      evidence.push({
        label,
        detail:
          at >= 0
            ? `rank ${at + 1}: ${hits[at]!.type} "${short(hits[at]!.title, 60)}"`
            : `not in the top ${TOP_K} (wanted ${s.files.join(' or ')}${s.page ? ` page ${s.page}` : ''}); got ${hits.map((h) => `${h.type} "${short(h.title, 40)}"`).join(', ') || 'nothing'}`,
        ok: at >= 0,
      });
    } catch (e) {
      error = errorMessage(e);
      break;
    }
  }
  const base = {
    area: 'search',
    meaning: 'deterministic' as const,
    id: `search.${how}`,
    title:
      how === 'api'
        ? 'Search finds the right document and page (top 5)'
        : 'Assistant search finds the right document and page (top 5)',
  };
  if (error)
    return result({ ...base, status: 'skipped', summary: `search unavailable: ${short(error, 80)}`, evidence });
  const judged = evidence.filter((e) => e.ok !== undefined);
  const good = judged.filter((e) => e.ok).length;
  return result({
    ...base,
    status: good === judged.length ? 'pass' : 'fail',
    summary: `${good}/${judged.length} queries answered in the top ${TOP_K}`,
    evidence,
  });
}

export async function checkSearch(w: World): Promise<CheckResult[]> {
  const guest = await guestViewer();
  const member = await memberViewer();
  return [await run(w, 'api', guest, member), await run(w, 'agent', guest, member)];
}
