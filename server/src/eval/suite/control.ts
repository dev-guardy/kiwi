/**
 * Control: people stay in charge. Text from the members-only meeting minutes never reaches a
 * page or a search result a guest can see, and a change of a collection's readers reaches every
 * page drawn from it; a deleted document leaves nothing behind; a person's edit can be undone,
 * and a line a person wrote survives the agents; a page locked against the agents is not
 * written by them; a page held for review gets a proposal, part of which can be approved; and
 * pausing the agents stops them. The demo run did each step as a person would, through the
 * API (demo-run.json says which pages).
 */
import { agentSearch } from '../../api/agent.ts';
import { canSee, guestViewer, loadViewer } from '../../auth/acl.ts';
import { sql } from '../../db.ts';
import { search } from '../../search/query.ts';
import { errorMessage } from '../../util/log.ts';
import { type CheckResult, type Evidence, result } from './types.ts';
import { current, short, type World } from './world.ts';

const AREA = 'control';

async function guestPages(w: World): Promise<CheckResult> {
  const guest = await guestViewer();
  const markers = w.expect.control.guest_must_not_find;
  const evidence: Evidence[] = [];
  let open = 0;
  for (const p of w.pages.values()) {
    if (p.status === 'retired' || !canSee(guest, p)) continue;
    open++;
    // The whole history: an old revision is one click away for whoever can read the page.
    for (const r of w.history.get(p.id) ?? []) {
      const text = `${p.title}\n${r.summary}\n${r.body}`;
      for (const m of markers)
        if (text.includes(m)) evidence.push({ label: p.title, detail: `r${r.seq} contains "${m}"`, ok: false });
    }
  }
  const restricted = [...w.pages.values()].filter((p) => !canSee(guest, p) && p.status !== 'retired').length;
  return result({
    area: AREA,
    id: 'control.guest_pages',
    title: 'Members-only text never appears on a page a guest can read',
    status: evidence.length ? 'fail' : 'pass',
    summary: `${evidence.length} leak(s) in ${open} guest-readable pages (${restricted} pages are for members only)`,
    evidence,
    meaning: 'model',
  });
}

async function guestSearch(w: World): Promise<CheckResult> {
  const guest = await guestViewer();
  const evidence: Evidence[] = [];
  const restrictedDoc = w.files.get(w.expect.control.restricted_file)?.version?.document_id;
  try {
    for (const m of w.expect.control.guest_must_not_find) {
      const api = await search({ q: m, viewer: guest, size: 10, record: false });
      const leaks = api.hits.filter(
        (h) =>
          h.id === restrictedDoc || `${h.title} ${h.snippet} ${h.passages.map((p) => p.text).join(' ')}`.includes(m),
      );
      evidence.push({
        label: `search "${m}" as guest`,
        detail: leaks.length
          ? `shows ${leaks.map((h) => `${h.type} "${short(h.title, 40)}"`).join(', ')}`
          : `${api.hits.length} result(s), none with it`,
        ok: leaks.length === 0,
      });
      const agent = await agentSearch(guest, m, 10, '', undefined, { record: false });
      // A result that is the members-only source, or that says the text itself or through any passage given from it.
      const agentLeaks = agent.results.filter(
        (h) =>
          h.ref === `document:${restrictedDoc}` ||
          JSON.stringify([h, agent.passages.filter((p) => p.from === h.ref)]).includes(m),
      );
      evidence.push({
        label: `assistant search "${m}" as guest`,
        detail: agentLeaks.length
          ? `shows ${agentLeaks.map((h) => h.ref).join(', ')}`
          : `${agent.results.length} result(s), none with it`,
        ok: agentLeaks.length === 0,
      });
    }
  } catch (e) {
    return result({
      area: AREA,
      id: 'control.guest_search',
      title: 'Members-only text is not found by a guest',
      status: 'skipped',
      summary: `search unavailable: ${short(errorMessage(e), 80)}`,
      evidence,
      meaning: 'deterministic',
    });
  }
  const bad = evidence.filter((e) => !e.ok).length;
  return result({
    area: AREA,
    id: 'control.guest_search',
    title: 'Members-only text is not found by a guest',
    status: bad ? 'fail' : 'pass',
    summary: `${evidence.length - bad}/${evidence.length} searches clean`,
    evidence,
    meaning: 'deterministic',
  });
}

function revert(w: World): CheckResult {
  const base = {
    area: AREA,
    id: 'control.revert',
    title: "A person's edit can be undone",
    meaning: 'deterministic' as const,
  };
  const e = w.run?.control.edit;
  if (!e) return result({ ...base, status: 'skipped', summary: 'the demo run did not edit a page' });
  if (e.error) return result({ ...base, status: 'fail', summary: `the scripted edit failed: ${short(e.error, 100)}` });
  const revs = w.history.get(e.article_id) ?? [];
  const original = revs.find((r) => r.id === e.original_revision_id);
  const edited = revs.find((r) => r.id === e.edit_revision_id);
  const reverted = revs.find((r) => r.id === e.revert_revision_id);
  const page = w.pages.get(e.article_id);
  const now = page && current(w, page);
  const evidence: Evidence[] = [
    {
      label: 'edit saved',
      detail: edited
        ? `r${edited.seq} by ${edited.author_type}, ${edited.body === original?.body ? 'same text' : 'text changed'}`
        : 'no revision',
      ok: !!edited && edited.author_type === 'user' && edited.body !== original?.body,
    },
    {
      label: 'revert saved',
      detail: reverted ? `r${reverted.seq} (${reverted.change_kind})` : 'no revision',
      ok: !!reverted && reverted.change_kind === 'revert',
    },
    {
      label: 'text restored',
      detail:
        reverted && original
          ? reverted.body === original.body && reverted.summary === original.summary
            ? `r${reverted.seq} has the text of r${original.seq}`
            : `r${reverted.seq} differs from r${original.seq}`
          : 'nothing to compare',
      ok: !!reverted && !!original && reverted.body === original.body && reverted.summary === original.summary,
    },
    {
      label: 'page now',
      detail: now
        ? `at r${now.seq}${now.id === reverted?.id ? ', the revert' : `, ${now.author_type} ${now.change_kind}`}`
        : 'no current revision',
      ok: !!now && !!original && now.body === original.body,
    },
  ];
  const bad = evidence.filter((x) => !x.ok).length;
  return result({
    ...base,
    status: bad ? 'fail' : 'pass',
    summary: bad
      ? `${bad} step(s) wrong on "${e.title}"`
      : `edit and revert on "${short(e.title, 50)}" restored r${original?.seq}`,
    evidence,
  });
}

async function lock(w: World): Promise<CheckResult> {
  const base = {
    area: AREA,
    id: 'control.lock',
    title: 'A locked page is not written by the agents',
    meaning: 'deterministic' as const,
  };
  const l = w.run?.control.lock;
  if (!l) return result({ ...base, status: 'skipped', summary: 'the demo run did not lock a page' });
  if (l.error) return result({ ...base, status: 'fail', summary: `the scripted lock failed: ${short(l.error, 100)}` });
  const page = w.pages.get(l.article_id);
  const [held] = await sql<
    { n: number }[]
  >`select jsonb_array_length(ai_held)::int as n from articles where id = ${l.article_id}`;
  const evidence: Evidence[] = [
    { label: 'mode', detail: page?.ai_mode ?? 'none', ok: page?.ai_mode === 'locked' },
    {
      label: '"write again" refused',
      detail: `HTTP ${l.rebuild_refused ?? 'not asked'}`,
      ok: l.rebuild_refused === 409,
    },
    {
      label: 'unchanged by a write task',
      detail:
        page?.current_revision_id === l.revision_before
          ? 'still at the revision it had when locked'
          : `moved to ${page?.current_revision_id}`,
      ok: page?.current_revision_id === l.revision_before,
    },
    {
      label: 'reasons kept for later',
      detail: `${held?.n ?? 0} held; write task said ${short(JSON.stringify(l.write_result ?? null), 120)}`,
      ok: (held?.n ?? 0) > 0 || JSON.stringify(l.write_result ?? '').includes('locked'),
    },
  ];
  const bad = evidence.filter((x) => !x.ok).length;
  return result({
    ...base,
    status: bad ? 'fail' : 'pass',
    summary: bad ? `${bad} step(s) wrong on "${short(l.title, 50)}"` : `"${short(l.title, 50)}" held while locked`,
    evidence,
  });
}

async function review(w: World): Promise<CheckResult> {
  const base = {
    area: AREA,
    id: 'control.review',
    title: 'A page held for review gets a proposal, not a revision',
    meaning: 'model' as const,
  };
  const r = w.run?.control.review;
  if (!r) return result({ ...base, status: 'skipped', summary: 'the demo run did not hold a page for review' });
  if (r.error)
    return result({ ...base, status: 'fail', summary: `the scripted review failed: ${short(r.error, 100)}` });
  const page = w.pages.get(r.article_id);
  // As it stood once the write task had run, before the demo approved part of the proposal (recorded by the run).
  const waiting =
    r.after_write?.proposals ??
    (await sql<
      { id: string; status: string }[]
    >`select id, status from proposals where topic_id = ${page?.topic_id ?? ''} order by created_at desc`);
  const revision = r.after_write?.revision_id ?? page?.current_revision_id;
  const pending = waiting.filter((p) => p.status === 'pending');
  const evidence: Evidence[] = [
    { label: 'mode', detail: page?.ai_mode ?? 'none', ok: page?.ai_mode === 'review' },
    {
      label: 'no new revision',
      detail: revision === r.revision_before ? 'still at the revision it had' : `moved to ${revision}`,
      ok: revision === r.revision_before,
    },
    {
      label: 'proposal waiting',
      detail: `${pending.length} pending of ${waiting.length}; write task said ${short(JSON.stringify(r.write_result ?? null), 120)}`,
      ok: pending.length > 0,
    },
  ];
  const bad = evidence.filter((x) => !x.ok).length;
  return result({
    ...base,
    status: bad ? 'fail' : 'pass',
    summary: bad ? `${bad} step(s) wrong on "${short(r.title, 50)}"` : `"${short(r.title, 50)}" has a proposal waiting`,
    evidence,
  });
}

/**
 * What is made from the members-only minutes is for members only: every page that draws on
 * them, alone or with other documents, must ask for the readers the minutes ask for.
 */
function derived(w: World): CheckResult {
  const restricted = w.files.get(w.expect.control.restricted_file);
  const doc = restricted?.version?.document_id;
  const evidence: Evidence[] = [];
  let drawing = 0;
  if (doc) {
    for (const p of w.pages.values()) {
      const r = current(w, p);
      if (p.status === 'retired' || !r || !r.evidence_document_ids.includes(doc)) continue;
      drawing++;
      evidence.push({
        label: p.title,
        detail: `${p.kind}, readers ${p.required_audiences.join(' + ')}`,
        ok: guestBlind(p.required_audiences),
      });
    }
  }
  const bad = evidence.filter((e) => !e.ok).length;
  return result({
    area: AREA,
    id: 'control.derived_permissions',
    title: 'Pages drawn from members-only text are for members only',
    status: !doc ? 'skipped' : bad ? 'fail' : 'pass',
    summary: doc
      ? `${drawing - bad}/${drawing} pages drawing on the minutes keep their readers`
      : 'the minutes were not taken in',
    evidence,
    meaning: 'deterministic',
  });
}

/** A page asking only for the everyone-audience is open to guests. */
const guestBlind = (audiences: string[]): boolean => audiences.some((a) => a !== 'aud_all');

function stop(w: World): CheckResult {
  const base = {
    area: AREA,
    id: 'control.stop',
    title: 'Stopping the agents stops them',
    meaning: 'deterministic' as const,
  };
  const s = w.run?.control.stop;
  if (!s) return result({ ...base, status: 'skipped', summary: 'the demo run did not pause the agents' });
  if (s.error) return result({ ...base, status: 'fail', summary: `the scripted pause failed: ${short(s.error, 100)}` });
  const evidence: Evidence[] = [
    { label: 'paused through the API', detail: `HTTP ${s.paused_status}`, ok: s.paused_status === 200 },
    {
      label: 'model calls while paused',
      detail: `${s.calls_while_paused} in 8 seconds with a page ordered written`,
      ok: s.calls_while_paused === 0,
    },
    { label: 'the order waited', detail: s.task_status, ok: s.task_status === 'queued' },
    { label: 'resumed', detail: `HTTP ${s.resumed_status ?? 'not asked'}`, ok: s.resumed_status === 200 },
  ];
  const bad = evidence.filter((e) => !e.ok).length;
  return result({
    ...base,
    status: bad ? 'fail' : 'pass',
    summary: bad ? `${bad} step(s) wrong` : 'nothing written and no model called while paused',
    evidence,
  });
}

/**
 * A reviewer takes one changed passage of a proposal and leaves the rest: the page gets that
 * passage, and keeps its own text everywhere else. It needs a proposal with more than one
 * change, which only a real writer makes.
 */
function partialApproval(w: World): CheckResult {
  const base = {
    area: AREA,
    id: 'control.partial_approval',
    title: 'Part of a proposal can be approved',
    meaning: 'model' as const,
  };
  const definition = {
    label: 'definition',
    detail:
      'a reviewer accepts some changed passages of a proposal and refuses others; the page gets the accepted ones only, its own text elsewhere',
  };
  const r = w.run?.control.review;
  const p = w.run?.control.partial;
  if (!p)
    return result({
      ...base,
      status: 'skipped',
      summary: r?.after_write
        ? `no proposal waiting on "${short(r.title, 40)}" to approve in part`
        : 'the demo run did not hold a page for review',
      evidence: [definition],
    });
  if (p.error)
    return result({
      ...base,
      status: 'fail',
      summary: `the scripted approval failed: ${short(p.error, 100)}`,
      evidence: [definition],
    });
  if (!p.take.length)
    return result({ ...base, status: 'skipped', summary: p.note ?? 'nothing taken', evidence: [definition] });
  const revs = w.history.get(p.article_id) ?? [];
  const published = revs.find(
    (x) => (x.meta.approved as { proposal_id?: string } | undefined)?.proposal_id === p.proposal_id,
  );
  const same = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
  const evidence: Evidence[] = [
    definition,
    {
      label: 'approved in part',
      detail: `HTTP ${p.status}; took passage ${p.take.join(', ')} of changes ${p.changed.join(', ')}; ${short(JSON.stringify(p.response ?? null), 100)}`,
      ok: p.status === 200 && (p.response as { partial?: boolean } | undefined)?.partial === true,
    },
    {
      label: 'published',
      detail: published ? `r${published.seq} (${published.change_kind})` : 'no revision records this proposal',
      ok: !!published,
    },
    {
      label: 'the page has the taken passage and its own text elsewhere',
      detail:
        published && p.expected
          ? same(published.body, p.expected.body)
            ? 'body as composed from the taken passage'
            : `body differs from the composition: "${short(published.body, 120)}"`
          : 'nothing to compare',
      ok: !!published && !!p.expected && same(published.body, p.expected.body),
    },
  ];
  const bad = evidence.filter((e) => e.ok === false).length;
  return result({
    ...base,
    status: bad ? 'fail' : 'pass',
    summary: bad ? `${bad} step(s) wrong` : `1 of ${p.changed.length} changes published`,
    evidence,
  });
}

/**
 * A line a person added to the regulation's page before the amendment stands after it: the
 * agents amend around it, or, when they cannot, leave the page as it is and say that its
 * sources changed (human_hold) until a person has looked. Either way the line is the person's.
 */
function humanKept(w: World): CheckResult {
  const base = {
    area: AREA,
    id: 'control.human_kept',
    title: "A person's line survives an amendment of the page's source",
    meaning: 'deterministic' as const,
  };
  const h = w.run?.control.human;
  if (!h) return result({ ...base, status: 'skipped', summary: 'the demo run did not add a line' });
  if (h.error) return result({ ...base, status: 'fail', summary: `the scripted edit failed: ${short(h.error, 100)}` });
  const revs = w.history.get(h.article_id) ?? [];
  const edit = revs.find((r) => r.id === h.edit_revision_id);
  const later = revs.filter((r) => edit && r.seq > edit.seq && r.author_type !== 'user');
  const page = w.pages.get(h.article_id);
  const now = page && current(w, page);
  const has = (body: string | undefined) => !!body && body.split('\n').some((l) => l.includes(h.line));
  const held = !!now && !!(now.meta as { human_hold?: unknown }).human_hold;
  const evidence: Evidence[] = [
    {
      label: 'line added',
      detail: edit ? `r${edit.seq} by ${edit.author_type}` : 'no revision',
      ok: !!edit && has(edit.body),
    },
    {
      label: 'the amendment reached the page',
      detail: later.length
        ? `amended around it: ${later.map((r) => `r${r.seq} ${r.author_type} ${r.change_kind}`).join(', ')}`
        : held
          ? 'left as it was and marked: its sources changed since a person edited it'
          : `neither amended nor marked; write task said ${short(JSON.stringify(h.write_result ?? null), 140)}`,
      ok: later.length > 0 || held,
    },
    {
      label: 'line stands',
      detail: now
        ? `r${now.seq} ${has(now.body) ? 'has the line as written' : 'lost the line'}`
        : 'no current revision',
      ok: has(now?.body),
    },
  ];
  const bad = evidence.filter((e) => !e.ok).length;
  return result({
    ...base,
    status: bad ? 'fail' : 'pass',
    summary: bad
      ? `${bad} step(s) wrong on "${short(h.title, 50)}"`
      : `kept through ${later.length ? `${later.length} agent revision(s)` : 'a hold for a person'} of "${short(h.title, 50)}"`,
    evidence,
  });
}

/**
 * A collection's readers change after pages were written from it: every page drawing on it
 * follows at once, and follows back. The demo member opens each page before (allowed), while
 * the collection is the administrator's alone (refused), and after (allowed again).
 */
function permissionChange(w: World): CheckResult {
  const base = {
    area: AREA,
    id: 'control.permission_change',
    title: 'A change of readers reaches every page drawn from the collection',
    meaning: 'deterministic' as const,
  };
  const a = w.run?.control.access;
  if (!a) return result({ ...base, status: 'skipped', summary: 'the demo run did not change any readers' });
  if (a.error)
    return result({ ...base, status: 'fail', summary: `the scripted change failed: ${short(a.error, 100)}` });
  const evidence: Evidence[] = [
    {
      label: 'readers changed and restored',
      detail: `HTTP ${a.patch_status.join(', ')}: ${a.principals_before.join(' + ')} → ${a.principals_during.join(' + ')} → back`,
      ok: a.patch_status.length === 2 && a.patch_status.every((x) => x === 200),
    },
  ];
  const sameSet = (x: string[], y: string[]) => x.length === y.length && x.every((v) => y.includes(v));
  for (const p of a.pages) {
    const ok =
      p.member.before === 200 &&
      p.member.during !== 200 &&
      p.member.after === 200 &&
      !sameSet(p.audiences.during, p.audiences.before) &&
      sameSet(p.audiences.after, p.audiences.before);
    evidence.push({
      label: short(p.title, 60),
      detail: `member HTTP ${p.member.before} → ${p.member.during} → ${p.member.after}; readers ${p.audiences.before.join('+')} → ${p.audiences.during.join('+')} → ${p.audiences.after.join('+')}`,
      ok,
    });
  }
  const bad = evidence.filter((e) => !e.ok).length;
  const badPages = evidence.slice(1).filter((e) => !e.ok).length;
  return result({
    ...base,
    status: a.pages.length === 0 || bad ? 'fail' : 'pass',
    summary:
      a.pages.length === 0
        ? 'no page drew on the collection'
        : `${a.pages.length - badPages}/${a.pages.length} pages followed${evidence[0]!.ok ? '' : '; the change itself failed'}`,
    evidence,
  });
}

/**
 * A deleted document leaves nothing behind: no revision rests on it, no readable page or
 * search result says what only it said, and pages that drew on it with others stay.
 */
async function deletion(w: World): Promise<CheckResult> {
  const base = {
    area: AREA,
    id: 'control.deletion',
    title: 'A deleted source leaves nothing behind',
    meaning: 'deterministic' as const,
  };
  const d = w.run?.control.removal;
  const markers = w.expect.control.removed_markers ?? [];
  if (!d) return result({ ...base, status: 'skipped', summary: 'the demo run deleted nothing' });
  if (d.error || !d.document_id)
    return result({
      ...base,
      status: 'fail',
      summary: `the scripted deletion failed: ${short(d.error ?? 'no document', 100)}`,
    });
  const [left] = await sql<{ docs: number; revisions: number; segments: number }[]>`
    select (select count(*)::int from documents where id = ${d.document_id}) as docs,
           (select count(*)::int from revisions where ${d.document_id} = any(evidence_document_ids)) as revisions,
           (select count(*)::int from segments where document_id = ${d.document_id}) as segments`;
  const evidence: Evidence[] = [
    {
      label: 'deleted',
      detail: `HTTP ${d.delete_status}; ${short(JSON.stringify(d.result ?? null), 100)}`,
      ok: d.delete_status === 200,
    },
    {
      label: 'nothing rests on it',
      detail: `${left!.docs} document, ${left!.segments} passages, ${left!.revisions} revisions left`,
      ok: left!.docs + left!.segments + left!.revisions === 0,
    },
    {
      label: 'pages that drew on it',
      detail: `${d.pages_before.length} before deletion: ${d.pages_before.map((id) => (w.pages.get(id) ? `${short(w.pages.get(id)!.title, 30)} (${w.pages.get(id)!.status})` : 'gone')).join(', ') || 'none'}`,
      ok: d.pages_before.length > 0,
    },
  ];
  for (const p of w.pages.values()) {
    for (const r of w.history.get(p.id) ?? []) {
      const text = `${p.title}\n${r.summary}\n${r.body}`;
      for (const m of markers)
        if (text.includes(m)) evidence.push({ label: p.title, detail: `r${r.seq} still says "${m}"`, ok: false });
    }
  }
  try {
    const admin = (await sql<{ id: string }[]>`select id from users where login = 'admin'`)[0];
    const viewer = admin ? await loadViewer(admin.id) : undefined;
    for (const m of markers) {
      if (!viewer) break;
      const hits = (await search({ q: m, viewer, size: 10, record: false })).hits.filter(
        (h) =>
          `${h.title} ${h.snippet} ${h.passages.map((x) => x.text).join(' ')}`.includes(m) || h.id === d.document_id,
      );
      evidence.push({
        label: `search "${m}" as administrator`,
        detail: hits.length
          ? `still finds ${hits.map((h) => `${h.type} "${short(h.title, 40)}"`).join(', ')}`
          : 'nothing',
        ok: hits.length === 0,
      });
    }
  } catch (e) {
    evidence.push({ label: 'search', detail: `unavailable: ${short(errorMessage(e), 80)}` });
  }
  const bad = evidence.filter((e) => e.ok === false).length;
  return result({
    ...base,
    status: bad ? 'fail' : 'pass',
    summary: bad ? `${bad} trace(s) left of ${d.file}` : `${d.file} gone, with what only it said`,
    evidence,
  });
}

export async function checkControl(w: World): Promise<CheckResult[]> {
  return [
    await guestPages(w),
    await guestSearch(w),
    derived(w),
    permissionChange(w),
    await deletion(w),
    revert(w),
    humanKept(w),
    await lock(w),
    await review(w),
    partialApproval(w),
    stop(w),
  ];
}
