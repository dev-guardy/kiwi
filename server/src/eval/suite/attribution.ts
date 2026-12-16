/**
 * Claims and their evidence, checked by code over every page as it stands (compile/claims.ts,
 * compile/numbers.ts): no personal contact details, no figure resting only on a table that was
 * not read reliably, no figure its cited passages do not hold, computed values that follow from
 * their formula and their sources, opinions and forecasts said with who and when, and citations
 * that point at source passages only, never at the wiki's own pages.
 *
 * The checks read the database and nothing else, so they run on the demo corpus, on the
 * fixtures of test/fixtures/claims, or on a copy of a live wiki. Every check but the last is
 * deterministic: it holds or fails whatever model wrote the pages. Whether a line is a forecast
 * is what the verifier said of it (claim_support), so that check means something only with a
 * real model.
 */

import { attributed, attributionsOf, hasContact } from '../../compile/claims.ts';
import { lineKey } from '../../compile/human.ts';
import { citedIds } from '../../compile/markup.ts';
import { type CitedPassage, computedProblems, missingFigures, untrustedFigures } from '../../compile/numbers.ts';
import { untrustedNumbers } from '../../compile/trust.ts';
import { sql } from '../../db.ts';
import { tableHeaderOf } from './lines.ts';
import { type CheckResult, type Evidence, fromEvidence } from './types.ts';

const AREA = 'attribution';
/** Evidence rows kept per check: the failures first. */
const SHOWN = 40;

interface Line {
  page: string;
  /** The heading above the line and, for a table row, its table's header. */
  where: string;
  text: string;
  cited: Array<CitedPassage & { label: string }>;
  missing: string[];
}

const keep = (rows: Evidence[]): Evidence[] =>
  [...rows.filter((r) => r.ok === false), ...rows.filter((r) => r.ok !== false)].slice(0, SHOWN);

export async function checkAttribution(): Promise<CheckResult[]> {
  const pages = await sql<{ id: string; title: string; summary: string | null; body: string }[]>`
    select a.id, r.title, r.summary, r.body from articles a join revisions r on r.id = a.current_revision_id where a.status = 'published'`;
  const ids = [...new Set(pages.flatMap((p) => citedIds(`${p.summary ?? ''}\n${p.body}`)))];
  const segs = new Map(
    ids.length
      ? (
          await sql<
            { id: string; document_id: string; label: string; text: string }[]
          >`select id, document_id, label, text from segments where id = any(${ids})`
        ).map((s) => [s.id, s])
      : [],
  );
  const shaky = await untrustedNumbers(ids);
  const docIds = [...new Set([...segs.values()].map((s) => s.document_id))];
  const docs = new Map(
    docIds.length
      ? (
          await sql<
            { id: string; title: string; issuer: string | null; issued: string | null; rule_no: string | null }[]
          >`
          select d.id, d.title, d.issuer, coalesce(v.issued_date, v.effective_date)::text as issued, d.rule_no
          from documents d left join document_versions v on v.id = d.current_version_id where d.id = any(${docIds})`
        ).map((d) => [d.id, d])
      : [],
  );
  const attributions = await attributionsOf(
    new Map([...docs].map(([id, d]) => [id, { issuer: d.issuer, issued: d.issued }])),
  );
  const facts = (d: string) =>
    [
      docs.get(d)?.title ?? '',
      docs.get(d)?.issued ?? '',
      docs.get(d)?.rule_no ?? '',
      attributions.get(d)?.date ?? '',
    ].filter(Boolean);

  const lines: Line[] = [];
  const circular: Evidence[] = [];
  for (const p of pages) {
    const body = p.body.split('\n');
    const above = (n: number) => {
      for (let k = n; k >= 0; k--) if (/^#{1,6}\s/.test(body[k]!)) return body[k]!.replace(/^#+\s*/, '');
      return '';
    };
    for (const [n, text] of [p.summary ?? '', ...body].entries()) {
      const cites = citedIds(text);
      if (cites.length === 0) continue;
      const unknown = cites.filter((id) => !segs.has(id));
      if (unknown.length)
        circular.push({
          label: p.title,
          detail: `cites ${unknown.join(', ')}, which is not a source passage`,
          ok: false,
        });
      const cited = cites.flatMap((id) => {
        const s = segs.get(id);
        return s
          ? [
              {
                id,
                document_id: s.document_id,
                label: s.label,
                text: `${s.label}\n${s.text}`,
                untrusted: shaky.has(id),
              },
            ]
          : [];
      });
      // What the writer's gate reads a line with (compile/claims.ts): its heading, and for a table row the header of its table.
      const where = n === 0 ? '' : [above(n - 1), tableHeaderOf(body, n - 1)].filter(Boolean).join('\n');
      lines.push({
        page: p.title,
        where,
        text,
        cited,
        missing: missingFigures(text, cited, [...new Set(cited.map((c) => c.document_id))].flatMap(facts)),
      });
    }
  }
  const plain = (t: string) =>
    t
      .replace(/\[@[a-z0-9_]+\]/g, '')
      .trim()
      .slice(0, 200);

  const contact = lines.filter((l) => hasContact(plain(l.text)));
  const untrusted = lines.map((l) => ({ l, n: untrustedFigures(l.text, l.cited) })).filter((x) => x.n.length);
  const missing = lines.filter((l) => l.missing.length);
  const computed = lines.filter((l) => l.text.includes('{{계산:'));
  const kinds = new Map(
    lines.length
      ? (
          await sql<{ claim_key: string; kind: string }[]>`
            select distinct on (claim_key) claim_key, kind from claim_support where claim_key = any(${[...new Set(lines.map((l) => lineKey(l.text)))]})`.catch(
            () => [],
          )
        ).map((r) => [r.claim_key, r.kind])
      : [],
  );
  const forward = lines.filter((l) => ['forecast', 'opinion'].includes(kinds.get(lineKey(l.text)) ?? ''));

  const all = (n: number) => `${n} cited lines on ${pages.length} pages`;
  return [
    fromEvidence(
      {
        area: AREA,
        id: `${AREA}.no_contact_details`,
        title: 'No page holds a personal e-mail address or telephone number',
        meaning: 'deterministic',
      },
      contact.length
        ? keep(contact.map((l) => ({ label: l.page, detail: plain(l.text), ok: false })))
        : [{ label: 'pages', detail: all(lines.length), ok: true }],
    ),
    fromEvidence(
      {
        area: AREA,
        id: `${AREA}.figures_read_reliably`,
        title: 'No figure rests only on a table that was not read reliably',
        meaning: 'deterministic',
      },
      untrusted.length
        ? keep(untrusted.map((x) => ({ label: x.l.page, detail: `${x.n.join(', ')} — ${plain(x.l.text)}`, ok: false })))
        : [{ label: 'pages', detail: all(lines.length), ok: true }],
    ),
    fromEvidence(
      {
        area: AREA,
        id: `${AREA}.figures_in_cited_sources`,
        title: 'Every figure stands in a passage its line cites',
        meaning: 'deterministic',
      },
      missing.length
        ? keep(missing.map((l) => ({ label: l.page, detail: `${l.missing.join(', ')} — ${plain(l.text)}`, ok: false })))
        : [{ label: 'pages', detail: all(lines.length), ok: true }],
    ),
    fromEvidence(
      {
        area: AREA,
        id: `${AREA}.computed_values_hold`,
        title: 'Every computed value follows from its formula and its inputs from the cited passages',
        meaning: 'deterministic',
      },
      keep(
        computed.map((l) => {
          const p = computedProblems(l.text, l.cited);
          return {
            label: l.page,
            detail: `${p.map((x) => `${x.why}: ${x.computed.value} = ${x.computed.formula}`).join('; ') || 'holds'} — ${plain(l.text)}`,
            ok: p.length === 0,
          };
        }),
      ),
    ),
    fromEvidence(
      {
        area: AREA,
        id: `${AREA}.no_circular_evidence`,
        title: 'Pages cite source passages only, never pages of the wiki',
        meaning: 'deterministic',
      },
      circular.length
        ? keep(circular)
        : [{ label: 'citations', detail: `${ids.length} cited passages, all of them source passages`, ok: true }],
    ),
    fromEvidence(
      {
        area: AREA,
        id: `${AREA}.forecasts_attributed`,
        title: 'Opinions and forecasts say who stated them and when',
        meaning: 'model',
      },
      keep(
        forward.flatMap((l) => {
          const sources = [...new Set(l.cited.map((c) => c.document_id))]
            .map((d) => attributions.get(d)!)
            .filter(Boolean);
          const ok = attributed(`${l.page}\n${l.where}\n${plain(l.text)}`, sources);
          return ok === undefined ? [] : [{ label: l.page, detail: plain(l.text), ok }];
        }),
      ),
    ),
  ];
}
