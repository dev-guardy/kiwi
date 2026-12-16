/**
 * Topic discovery: the subjects a reader of the corpus would look up get a page that draws
 * on the documents about them, and no subject is written up twice. Whether a page is worth
 * having is for people to judge: every page across documents is listed with its lead.
 */
import { auditAcross } from '../audit.ts';
import { checkViews } from './discovery-views.ts';
import { type CheckResult, type Evidence, type JudgeItem, result } from './types.ts';
import { current, documentOf, readable, short, type World } from './world.ts';

const AREA = 'discovery';
/** Pages that draw on several documents, as opposed to the pages of one document. */
const ACROSS = new Set(['concept', 'synthesis']);

function expected(w: World): CheckResult {
  const across = readable(w).filter((p) => ACROSS.has(p.kind));
  const evidence: Evidence[] = [];
  for (const t of w.expect.topics ?? []) {
    const re = new RegExp(t.pattern, 'iu');
    const docs = new Set(t.files.map((f) => documentOf(w, f)).filter((d): d is string => !!d));
    const pages = across.filter(
      (p) => re.test(p.title) && (current(w, p)?.evidence_document_ids ?? []).some((d) => docs.has(d)),
    );
    evidence.push({
      label: t.name,
      detail: pages.length
        ? pages.map((p) => `"${short(p.title, 50)}" (${p.kind})`).join(', ')
        : `no page across documents titled /${t.pattern}/ drawing on ${t.files.join(' or ')}`,
      ok: pages.length > 0,
    });
  }
  const judge: JudgeItem[] = across.map((p) => {
    const r = current(w, p)!;
    return {
      page: p.title,
      line: short(r.summary, 400),
      source: `${r.evidence_document_ids.length} document(s)`,
      sourceLabel: p.kind,
      note: 'is this a subject worth a page, and is the page about it?',
    };
  });
  const bad = evidence.filter((e) => !e.ok).length;
  return result({
    area: AREA,
    id: 'discovery.expected_topics',
    title: 'Subjects a reader would look up have a page across sources',
    status: !evidence.length ? 'skipped' : bad ? 'fail' : 'pass',
    summary: `${evidence.length - bad}/${evidence.length} expected subjects have a page; ${across.length} pages across documents in all`,
    evidence,
    judge,
    meaning: 'model',
  });
}

/** Two pages with one title, or one page standing again under another name (the audit's own comparison). */
function duplicates(w: World): CheckResult {
  const pages = readable(w).flatMap((p) => {
    const r = current(w, p);
    return r ? [{ id: p.id, topicId: p.topic_id, title: p.title, body: r.body }] : [];
  });
  const findings = auditAcross(pages);
  const evidence: Evidence[] = [];
  for (const [id, list] of findings) {
    for (const f of list) {
      if (f.check !== 'title.shared' && f.check !== 'page.duplicate' && f.check !== 'page.near') continue;
      // A near copy is listed for people; a shared title or a word-for-word copy is a duplicate.
      evidence.push({
        label: w.pages.get(id)?.title ?? id,
        detail: `${f.check === 'page.near' ? 'nearly the same as' : f.check === 'page.duplicate' ? 'the same text as' : 'the same title as'} "${short(f.detail, 60)}"`,
        ok: f.check === 'page.near' ? undefined : false,
      });
    }
  }
  const bad = evidence.filter((e) => e.ok === false).length;
  return result({
    area: AREA,
    id: 'discovery.no_duplicates',
    title: 'No subject is written up twice',
    status: bad ? 'fail' : 'pass',
    summary: `${bad / 2} duplicated pair(s), ${evidence.filter((e) => e.ok === undefined).length / 2} near pair(s) for people to look at`,
    evidence,
    meaning: 'model',
  });
}

export async function checkDiscovery(w: World): Promise<CheckResult[]> {
  return [
    expected(w),
    duplicates(w),
    // Views kept with their authors, no figure put together from several, rules apart from views (discovery-views.ts).
    ...(await checkViews(w)),
    result({
      area: AREA,
      id: 'discovery.usefulness',
      title: 'Discovered pages are read and kept',
      status: 'not_implemented',
      summary: 'needs readers: whether discovered pages are opened, searched for, kept or retired by people over time',
      evidence: [
        {
          label: 'definition',
          detail:
            'over a period of use, the share of pages the editors found for themselves that readers open or reach from search, against the share people retire or merge',
        },
      ],
      meaning: 'model',
    }),
  ];
}
