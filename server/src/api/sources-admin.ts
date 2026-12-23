/**
 * An administrator correcting what the machine read about sources, under /api/admin/sources.
 *
 *   GET    /wanted                         what the sources cite and the wiki does not hold, the appendices it has only the titles of (search/linked.ts), and the citations that do not fit the text they name (search/misfits.ts)
 *   GET    /relations?status=uncertain     relations waiting for a person (or of another status)
 *   POST   /relations/:id                  {status, kind?, from?, note?}: confirm, reject, change kind or direction
 *   PUT    /:id/fields/:field              {value, note?}: a person's value for a field (title, issuer, …)
 *   DELETE /:id/fields/:field              take it away: the field shows what the source says again
 *   POST   /versions/:id/split             {kind?, note?}: a version joined wrongly becomes a source of its own
 *   POST   /:id/merge                      {into, note?}: this source's versions become versions of another
 *   GET    /:id/plan                       what the planner decided of each block of the source, and why (compile/page-rule.ts)
 *
 * Every decision is kept with who made it and when, and later processing follows it
 * (ingest/identity.ts, ingest/relations.ts, ingest/placement.ts). What a source currently
 * shows, with each value read and set apart and the title candidates, is in GET /api/documents/:id.
 *
 * Being an administrator does not include reading every source. Each route acts only on sources
 * this administrator may read, every one of them for a relation or a merge; a source they may not
 * read is answered as one that does not exist, so no answer names it or tells what it says.
 */
import { Hono } from 'hono';
import { readableVersions } from '../auth/readable.ts';
import { sql } from '../db.ts';
import {
  clearOverride,
  InvalidOverride,
  OVERRIDE_FIELDS,
  type OverrideField,
  setOverride,
  sourceIdentity,
} from '../ingest/identity.ts';
import { mergeSources, Refused, splitEdition } from '../ingest/placement.ts';
import { RELATION_KINDS, type RelationKind, type RelationStatus } from '../ingest/relation-decide.ts';
import { decideRelation, relationById, uncertainRelations } from '../ingest/relations.ts';
import { holes } from '../search/beside.ts';
import { untoldAnnexes, wantedSources } from '../search/linked.ts';
import { misfits } from '../search/misfits.ts';
import { errorMessage, log } from '../util/log.ts';
import { type Ctx, type Env, Refuse, refuse, refused } from './context.ts';
import { documentVisible } from './views.ts';

export const sourcesAdmin = new Hono<Env>();

sourcesAdmin.onError((e, c) => {
  if (e instanceof Refuse) return refused(c, e);
  log.error('request failed', { path: c.req.path, error: errorMessage(e) });
  return refuse(c, 500, 'error.failed');
});

sourcesAdmin.use('*', async (c, next) => {
  if (!c.get('viewer')?.isAdmin) return refuse(c, 403, 'auth.adminsOnly');
  return next();
});

async function body(c: Ctx): Promise<Record<string, unknown>> {
  const b: unknown = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Refuse(400, 'error.badRequest');
  return b as Record<string, unknown>;
}

const note = (v: unknown) => (typeof v === 'string' ? v.slice(0, 500) : '');

/** Whether this administrator may read every one of these sources (and each exists). */
async function mayRead(c: Ctx, ids: string[]): Promise<boolean> {
  const wanted = [...new Set(ids)];
  const rows =
    await sql`select d.id from documents d where d.id = any(${wanted}) and ${documentVisible(c.get('viewer'))}`;
  return rows.length === wanted.length;
}

/** Refuse, as missing, a source this administrator may not read. */
async function readable(c: Ctx, id: string): Promise<string> {
  if (!(await mayRead(c, [id]))) throw new Refuse(404, 'sources.missing');
  return id;
}
const STATUSES: readonly RelationStatus[] = ['confirmed', 'uncertain', 'rejected'];

/** Each block the planner considered in this source, newest first: whether it became a page, why, and the page made of it. */
sourcesAdmin.get('/:id/plan', async (c) => {
  await readable(c, c.req.param('id'));
  const decisions = await sql`
    select p.created_at as at, p.version_id, p.rule, p.title, p.summary, p.page, p.why, p.reason, p.tokens, cardinality(p.segments) as passages,
           p.topic_id, t.name as topic_name, t.status as topic_status
    from plan_decisions p left join topics t on t.id = p.topic_id
    where p.document_id = ${c.req.param('id')} order by p.created_at desc, p.id limit 500`;
  return c.json({ decisions });
});

sourcesAdmin.get('/wanted', async (c) => {
  const viewer = c.get('viewer');
  const [sources, annexes, unfit, broken] = await Promise.all([
    wantedSources(viewer),
    untoldAnnexes(viewer),
    misfits(viewer),
    holes(viewer),
  ]);
  return c.json({ sources, annexes, misfits: unfit, holes: broken });
});

sourcesAdmin.get('/relations', async (c) => {
  const status = c.req.query('status') ?? 'uncertain';
  if (!STATUSES.includes(status as RelationStatus)) throw new Refuse(400, 'sources.relation.status');
  const relations = await uncertainRelations({
    viewer: c.get('viewer'),
    limit: Number(c.req.query('limit')) || 100,
    status: status as RelationStatus,
  });
  return c.json({ relations });
});

sourcesAdmin.post('/relations/:id', async (c) => {
  const b = await body(c);
  if (!STATUSES.includes(b.status as RelationStatus)) throw new Refuse(400, 'sources.relation.status');
  if (b.kind !== undefined && !RELATION_KINDS.includes(b.kind as RelationKind))
    throw new Refuse(400, 'sources.relation.kind');
  const before = await relationById(c.req.param('id'));
  // A relation is decided by someone who may read both its sources; to anyone else it does not exist.
  if (!before || !(await mayRead(c, [before.from.document_id, before.to.document_id])))
    throw new Refuse(404, 'sources.relation.missing');
  if (b.from !== undefined && b.from !== before.from.document_id && b.from !== before.to.document_id)
    throw new Refuse(400, 'sources.relation.side');
  const relation = await decideRelation(
    before.id,
    {
      status: b.status as RelationStatus,
      ...(b.kind ? { kind: b.kind as RelationKind } : {}),
      ...(typeof b.from === 'string' ? { fromDocumentId: b.from } : {}),
      note: note(b.note),
    },
    c.get('viewer').userId,
  );
  return c.json({ relation });
});

function fieldOf(c: Ctx): OverrideField {
  const field = c.req.param('field') as OverrideField;
  if (!OVERRIDE_FIELDS.includes(field)) throw new Refuse(400, 'sources.field.unknown');
  return field;
}

sourcesAdmin.put('/:id/fields/:field', async (c) => {
  const field = fieldOf(c);
  const id = await readable(c, c.req.param('id'));
  if (!(await sourceIdentity(id))) throw new Refuse(404, 'sources.missing');
  const b = await body(c);
  try {
    const renamed = await setOverride(id, field, b.value, c.get('viewer').userId, note(b.note));
    return c.json({
      identity: await sourceIdentity(id),
      renamed: renamed ? { from: renamed.from, to: renamed.to, pages: renamed.pages.length } : null,
    });
  } catch (e) {
    if (e instanceof InvalidOverride) throw new Refuse(400, 'sources.field.invalid', { reason: e.message });
    throw e;
  }
});

sourcesAdmin.delete('/:id/fields/:field', async (c) => {
  const field = fieldOf(c);
  const id = await readable(c, c.req.param('id'));
  if (!(await sourceIdentity(id))) throw new Refuse(404, 'sources.missing');
  const renamed = await clearOverride(id, field, c.get('viewer').userId);
  return c.json({
    identity: await sourceIdentity(id),
    renamed: renamed ? { from: renamed.from, to: renamed.to, pages: renamed.pages.length } : null,
  });
});

const REFUSED: Record<Refused['reason'], { status: 400 | 404 | 409; key: Parameters<typeof refuse>[2] }> = {
  not_found: { status: 404, key: 'sources.missing' },
  not_linked: { status: 409, key: 'sources.split.notLinked' },
  only_edition: { status: 409, key: 'sources.split.onlyEdition' },
  same_source: { status: 400, key: 'sources.merge.same' },
  other_collection: { status: 409, key: 'sources.merge.otherCollection' },
  has_pages: { status: 409, key: 'sources.merge.hasPages' },
};

function asRefuse(e: unknown): never {
  if (e instanceof Refused) {
    const r = REFUSED[e.reason];
    throw new Refuse(
      r.status,
      r.key,
      { pages: Number(e.details.pages ?? 0), citing: Number(e.details.citing ?? 0) },
      { reason: e.reason, ...e.details },
    );
  }
  throw e;
}

sourcesAdmin.post('/versions/:id/split', async (c) => {
  const b = await body(c).catch(() => ({}) as Record<string, unknown>);
  if (b.kind !== undefined && !RELATION_KINDS.includes(b.kind as RelationKind))
    throw new Refuse(400, 'sources.relation.kind');
  if (!(await readableVersions(c.get('viewer'), [c.req.param('id')])).size) throw new Refuse(404, 'sources.missing');
  try {
    return c.json(
      await splitEdition(c.req.param('id'), c.get('viewer').userId, {
        ...(b.kind ? { kind: b.kind as RelationKind } : {}),
        note: note(b.note),
      }),
    );
  } catch (e) {
    asRefuse(e);
  }
});

sourcesAdmin.post('/:id/merge', async (c) => {
  const b = await body(c);
  if (typeof b.into !== 'string') throw new Refuse(400, 'error.badRequest');
  if (!(await mayRead(c, [c.req.param('id'), b.into]))) throw new Refuse(404, 'sources.missing');
  try {
    return c.json(await mergeSources(c.req.param('id'), b.into, c.get('viewer').userId, note(b.note)));
  } catch (e) {
    asRefuse(e);
  }
});
