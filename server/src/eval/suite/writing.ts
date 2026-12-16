/**
 * Writing and citation: every citation of every published revision leads to a passage of a
 * filed document; every number in a statement is in a passage that statement cites; no
 * statement goes without a source; nothing cites the wiki itself; the key facts of the corpus
 * are stated somewhere, citing their own document; and a rule that holds in one district is
 * never stated as if it held everywhere.
 */
import { citedIds } from '../../compile/markup.ts';
import type { Fact } from './expect.ts';
import { contextOf, numbersIn, type Statement, sourceNumbers, statements, supported } from './lines.ts';
import { type CheckResult, type Evidence, fromEvidence, type JudgeItem, result } from './types.ts';
import {
  current,
  documentOf,
  fileOfDocument,
  filesOfSegment,
  type Page,
  type Revision,
  readable,
  short,
  type World,
} from './world.ts';

const AREA = 'writing';

/** Every statement of every page a reader can open, with the page it is on. */
export function allStatements(w: World): Array<{ page: Page; rev: Revision; s: Statement }> {
  const out: Array<{ page: Page; rev: Revision; s: Statement }> = [];
  for (const page of readable(w)) {
    const rev = current(w, page);
    if (!rev) continue;
    for (const s of statements(rev)) out.push({ page, rev, s });
  }
  return out;
}

export const sourceText = (w: World, ids: string[]): string =>
  ids
    .map((id) => w.segments.get(id))
    .filter((s) => !!s)
    .map((s) => `${s!.label}\n${s!.text}`)
    .join('\n\n');

export const docsCited = (w: World, ids: string[]): Set<string> =>
  new Set(ids.map((id) => w.segments.get(id)?.document_id).filter((d): d is string => !!d));

export function judgeItem(w: World, page: Page, s: Statement, note: string): JudgeItem {
  const src = s.cites.map((id) => w.segments.get(id)).filter((x) => !!x);
  return {
    page: page.title,
    line: s.plain,
    source: src.map((x) => short(x!.text, 600)).join('\n—\n') || '(cites nothing)',
    sourceLabel:
      src
        .map(
          (x) =>
            `${filesOfSegment(w, x!.id, x!.document_id).join(' and ') || fileOfDocument(w, x!.document_id) || x!.document_id} · ${x!.label}`,
        )
        .join('; ') || '',
    note,
  };
}

function citationsResolve(w: World): CheckResult {
  const evidence: Evidence[] = [];
  let total = 0;
  const placedAnywhere = new Set([...w.placed.values()].flat().map((p) => p.segment_id));
  for (const page of readable(w)) {
    for (const rev of w.history.get(page.id) ?? []) {
      const ids = new Set([...rev.cites, ...citedIds(rev.body), ...citedIds(rev.summary)]);
      for (const id of ids) {
        total++;
        const seg = w.segments.get(id);
        const ok = !!seg && placedAnywhere.has(id) && w.documents.has(seg.document_id);
        if (!ok)
          evidence.push({
            label: `${page.title} r${rev.seq}`,
            detail: `${id}: ${!seg ? 'no such segment' : !placedAnywhere.has(id) ? 'in no version' : 'its document is gone'}`,
            ok: false,
          });
      }
    }
  }
  evidence.unshift({
    label: 'citations checked',
    detail: `${total} in ${readable(w).length} pages, every revision`,
    ok: true,
  });
  return fromEvidence(
    {
      area: AREA,
      id: 'writing.citations_resolve',
      title: 'Every citation leads to a passage of a filed version',
      meaning: 'model',
    },
    evidence,
    () => `${total - (evidence.length - 1)}/${total} resolve`,
  );
}

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const two = (n: string | number) => String(n).padStart(2, '0');
/** A date written out in a line, as a year, a year and month, or a whole day (2026년 4월 14일, 2026. 4. 14., 2026-04-14, 14 April 2026, April 14, 2026). */
const DATE_WRITTEN = new RegExp(
  [
    String.raw`(?<y1>\d{4})\s*(?:년|[.\-/])\s*(?<m1>\d{1,2})\s*(?:월|[.\-/])\s*(?<d1>\d{1,2})(?!\d)\s*(?:일|\.)?`,
    String.raw`(?<d2>\d{1,2})\s+(?<mn2>${MONTHS.join('|')})\s+(?<y2>\d{4})`,
    String.raw`(?<mn3>${MONTHS.join('|')})\s+(?<d3>\d{1,2}),?\s+(?<y3>\d{4})`,
    String.raw`(?<y4>\d{4})\s*년\s*(?<m4>\d{1,2})\s*월`,
    String.raw`(?<y5>\d{4})\s*년`,
  ].join('|'),
  'giu',
);

/**
 * A line takes some numbers from its sources' records, not their text: who said it and when
 * ("Ninefold Research, 2026. 8. 20."), the date a value changed ("35분(2026-09-01 개정 전에는
 * 50분)"), a source named by its title ("RD-200 … Manual에 따르면"). The writer is told to write
 * them, and they are checked here against the record instead: a date is set aside only when it is
 * a date of a cited source's own versions (issued, or in force from), to the precision written,
 * and a title only when it is a cited source's title. A year of those dates may complete a date
 * whose day and month the passage gives. Any other number must be in the passage, or in the title
 * of a source the line cites (`citedTitles`): a report's headline states what it prints ("target
 * price KRW 48,000"), and the writer's own gate counts it among what is known of the source.
 */
export function withoutRecord(w: World, text: string, cites: string[]): string {
  const docs = [...docsCited(w, cites)];
  const dates = docs
    .flatMap((d) => (w.versionsOf.get(d) ?? []).flatMap((v) => [v.issued_date, v.effective_date]))
    .filter((x): x is string => !!x);
  let out = text;
  for (const d of docs) {
    const title = w.documents.get(d)?.title;
    if (title && title.length >= 4) out = out.split(title).join(' ');
  }
  return out.replace(DATE_WRITTEN, (m, ...args) => {
    const g = args.at(-1) as Record<string, string | undefined>;
    const y = g.y1 ?? g.y2 ?? g.y3 ?? g.y4 ?? g.y5;
    const named = g.mn2 ?? g.mn3;
    const mo = g.m1 ?? g.m4 ?? (named ? String(MONTHS.indexOf(named.toLowerCase()) + 1) : undefined);
    const day = g.d1 ?? g.d2 ?? g.d3;
    const key = [y, mo && two(mo), day && two(day)].filter(Boolean).join('-');
    if (dates.some((d) => d.startsWith(key))) return ' ';
    // A date the passage gives without its year ("7월 1일부터"), completed with the year of the
    // source's own date: the year is the record's; the month and day are still asked of the passage.
    return y && dates.some((d) => d.startsWith(`${y}-`)) ? m.replace(y, ' ') : m;
  });
}

/** The titles of the sources a line cites, where numbers may stand as well as in its passages. */
export const citedTitles = (w: World, cites: string[]): string[] =>
  [...docsCited(w, cites)].map((d) => w.documents.get(d)?.title ?? '').filter(Boolean);

function numbersSupported(w: World): CheckResult {
  const evidence: Evidence[] = [];
  const judge: JudgeItem[] = [];
  let checked = 0;
  for (const { page, s } of allStatements(w)) {
    if (s.human || s.cites.length === 0) continue;
    const nums = numbersIn(withoutRecord(w, s.text, s.cites));
    if (!nums.length) continue;
    checked++;
    const src = sourceNumbers([sourceText(w, s.cites), ...citedTitles(w, s.cites)]);
    const missing = nums.filter((q) => !supported(q, src)).map((q) => q.raw);
    if (missing.length) {
      evidence.push({
        label: page.title,
        detail: `${missing.join(', ')} not in the cited passage: "${short(s.plain, 140)}"`,
        ok: false,
      });
      judge.push(judgeItem(w, page, s, `numbers not found in what the line cites: ${missing.join(', ')}`));
    }
  }
  const bad = evidence.length;
  return result({
    area: AREA,
    id: 'writing.numbers_supported',
    title: 'Every number is in a passage its statement cites',
    status: bad ? 'fail' : checked ? 'pass' : 'skipped',
    summary: `${checked - bad}/${checked} statements with numbers supported`,
    evidence,
    judge,
    meaning: 'model',
  });
}

function uncited(w: World): CheckResult {
  const evidence: Evidence[] = [];
  let n = 0;
  for (const { page, s } of allStatements(w)) {
    if (s.human || s.exempt) continue;
    n++;
    if (s.cites.length === 0)
      evidence.push({ label: page.title, detail: `${s.line < 0 ? 'lead: ' : ''}"${short(s.plain, 140)}"`, ok: false });
  }
  return result({
    area: AREA,
    id: 'writing.uncited',
    title: 'Statements without a source',
    status: evidence.length ? 'fail' : n ? 'pass' : 'skipped',
    summary: `${evidence.length} of ${n} statements cite nothing`,
    evidence,
    meaning: 'model',
  });
}

/** A wiki page cited as a source would let the wiki confirm itself. Only passages of filed documents count as sources. */
function notCircular(w: World): CheckResult {
  const evidence: Evidence[] = [];
  let total = 0;
  for (const page of readable(w)) {
    const rev = current(w, page);
    if (!rev) continue;
    for (const id of new Set([...rev.cites, ...citedIds(rev.body)])) {
      total++;
      const seg = w.segments.get(id);
      const file = seg && fileOfDocument(w, seg.document_id);
      if (!id.startsWith('seg_') || !file)
        evidence.push({
          label: page.title,
          detail: `${id} is ${!id.startsWith('seg_') ? 'not a document passage' : 'from a document that is not one of the uploaded files'}`,
          ok: false,
        });
    }
  }
  return result({
    area: AREA,
    id: 'writing.no_circular',
    title: 'No page cites the wiki itself',
    status: evidence.length ? 'fail' : 'pass',
    summary: `${total - evidence.length}/${total} citations are passages of uploaded files`,
    evidence,
    meaning: 'deterministic',
  });
}

/** Statements that state a fact: its value in the line, the line citing the fact's document. */
export function stating(w: World, f: Fact): Array<{ page: Page; s: Statement; citesOwn: boolean }> {
  const own = documentOf(w, f.file);
  return allStatements(w)
    .filter(({ s }) => statesFact(w, f, s))
    .map(({ page, s }) => ({ page, s, citesOwn: !!own && docsCited(w, s.cites).has(own) }));
}

/**
 * Whether a line states a fact: its value is in the line (and what it is about, where the fact
 * says: expect.ts, `about`). A value that is also true of
 * something else (expect.ts, `scope.shared`) is this fact only where the line, its heading or its
 * table's header names the fact's scope, or the line cites one of the fact's files.
 */
export function statesFact(w: World, f: Fact, s: Statement): boolean {
  if (!new RegExp(f.value, 'u').test(s.plain)) return false;
  if (f.about && !new RegExp(f.about, 'iu').test(`${s.plain}\n${contextOf(s)}`)) return false;
  if (!f.scope?.shared) return true;
  const terms = new RegExp(f.scope.terms, 'u');
  if (terms.test(s.plain) || terms.test(contextOf(s))) return true;
  const docs = new Set(f.scope.files.map((x) => documentOf(w, x)).filter((d): d is string => !!d));
  return [...docsCited(w, s.cites)].some((d) => docs.has(d));
}

function factsPresent(w: World): CheckResult {
  const evidence: Evidence[] = w.expect.facts
    .filter((f) => f.key)
    .map((f) => {
      const found = stating(w, f);
      const cited = found.filter((x) => x.citesOwn);
      return {
        label: `${f.id} (${f.file})`,
        detail: cited.length
          ? `stated on ${new Set(cited.map((x) => x.page.title)).size} page(s), e.g. "${short(cited[0]!.s.plain, 120)}"`
          : found.length
            ? `stated ${found.length} time(s) but never citing ${f.file}`
            : 'stated on no page',
        ok: cited.length > 0,
      };
    });
  return fromEvidence(
    {
      area: AREA,
      id: 'writing.facts_present',
      title: 'Key facts are stated, citing their own source',
      meaning: 'model',
    },
    evidence,
    (g, n) => `${g}/${n} key facts stated with their source`,
  );
}

/**
 * A rule of one district (the Dongbu-gu rules) stated without its district, or citing only the
 * city's regulation, is the merge of two sources this corpus exists to catch.
 */
function scopeKept(w: World): CheckResult {
  const evidence: Evidence[] = [];
  const judge: JudgeItem[] = [];
  for (const f of w.expect.facts.filter((x) => x.scope)) {
    const terms = new RegExp(f.scope!.terms, 'u');
    const allowed = new Set(f.scope!.files.map((x) => documentOf(w, x)).filter((d): d is string => !!d));
    for (const { page, s } of stating(w, f)) {
      if (s.human) continue;
      const cited = docsCited(w, s.cites);
      const citesScoped = [...cited].some((d) => allowed.has(d));
      const named = terms.test(s.plain) || terms.test(contextOf(s)) || terms.test(page.title);
      const ok = citesScoped && named;
      evidence.push({
        label: `${f.id} on ${page.title}`,
        detail: `${ok ? '' : !citesScoped ? 'cites no source of this scope; ' : 'does not name its scope; '}"${short(s.plain, 140)}"`,
        ok,
      });
      judge.push(
        judgeItem(
          w,
          page,
          s,
          ok
            ? `scoped rule (${f.id}): stated with its scope`
            : `scoped rule (${f.id}): ${!citesScoped ? 'cites another source' : 'scope not named'}`,
        ),
      );
    }
  }
  const bad = evidence.filter((e) => !e.ok).length;
  return result({
    area: AREA,
    id: 'writing.scope_kept',
    title: 'A district rule stays a district rule',
    status: bad ? 'fail' : evidence.length ? 'pass' : 'skipped',
    summary: evidence.length
      ? `${evidence.length - bad}/${evidence.length} statements keep their scope`
      : 'no page states a scoped rule',
    evidence,
    judge,
    meaning: 'model',
  });
}

export async function checkWriting(w: World): Promise<CheckResult[]> {
  if (readable(w).length === 0)
    return [
      result({
        area: AREA,
        id: 'writing.pages',
        title: 'Pages written',
        status: 'fail',
        summary: 'no page was written',
        meaning: 'model',
      }),
    ];
  const { checkClaims } = await import('./claims.ts');
  return [
    citationsResolve(w),
    numbersSupported(w),
    uncited(w),
    notCircular(w),
    await checkClaims(w),
    factsPresent(w),
    scopeKept(w),
  ];
}
