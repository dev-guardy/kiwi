/**
 * A page as data, for whatever reads it outside the app: a connected AI (api/agent.ts, over
 * REST and MCP), the Markdown and JSON addresses of a page (api/page-formats.ts), and anyone
 * scripting against the wiki. One shape, made in one place, so that what an assistant is told
 * about a page and what its Markdown says cannot drift apart:
 *
 *   id, url, title, kind     what the page is and where it lives (the canonical address)
 *   language                 the language the page is written in (CONTENT_LANG)
 *   as_of                    as of when its content is (as-of.ts); null when no source is dated
 *   modified                 when the page last changed
 *   summary, body            Markdown; each citation is a footnote reference named by the passage, [^seg_…]
 *   citations                those passages, in the order the text first cites them: document, edition,
 *                            label, page, and the address that opens the passage
 *   sources                  the documents the page was written from, with the edition and the passages cited
 *   disagreements            places where its documents say different things, with what was decided
 *
 * The rule for who may have it is the page's own: the reader must hold every audience of every
 * source the page was written from (auth/acl.ts). A page the reader may not read is answered
 * exactly like one that does not exist.
 */

import { asOfArticle, asOfDocuments } from '../as-of.ts';
import { canSee, fullest, isRestricted, nameShown, SHOWN, type Viewer } from '../auth/acl.ts';
import type { Amendment } from '../compile/amend.ts';
import { extractLinks, isTombstone, MARK, showComputed } from '../compile/markup.ts';
import { withoutUnshown } from '../compile/unshown.ts';
import { config } from '../config.ts';
import { words } from '../content/index.ts';
import { sql } from '../db.ts';
import { overridesOf } from '../ingest/identity.ts';
import { figureForReader } from '../segment/segmenter.ts';
import { aside } from '../util/code.ts';
import { normName, shownDots } from '../util/text.ts';
import { disagreementKey, loadReviews } from './disagreements.ts';
import { keptPassages, unshownIn } from './kept.ts';
import { articlePath, postPath } from './seo.ts';
import { documentVisible, resolveNames, successorOf, visible } from './views.ts';

/** A passage of a document that a page cites. */
export interface PassageRef {
  /** The segment id: the name of the footnote, and what `open` takes as `segment:<id>`. */
  id: string;
  ref: string;
  document_id: string;
  document_title: string;
  /** The edition the passage is read from: the one in force when it holds the passage, otherwise the latest that does. */
  version_id: string | null;
  /** Where in the document: "제3조(점검 주기)", "Section 4", "Slide 2". */
  label: string;
  /** The page of the file it starts on, where the format has pages: the number the reader's toolbar shows. */
  page: number | null;
  /**
   * The number printed on that page, where the file prints one and it differs from the page's place in the file ("49"
   * for the 59th page of a book whose front matter is numbered apart): a person reading the paper copy turns to it.
   */
  page_label?: string;
  /** Who issued the document and as of when, in one line ("TechCrunch, 2023-10-01"): what tells one source's statement from another's. */
  source?: string;
  /** Not everybody may read its document (auth/acl.ts, isRestricted): whoever passes its words on has to know. */
  restricted?: true;
  /** The address that opens the document at this passage. */
  url: string;
}

/** Said to a model of what is kept from others, so that what it passes on can say so too. */
export const RESTRICTED = 'restricted: not everybody may read it';

/** A document a page was written from. */
export interface SourceRef {
  document_id: string;
  ref: string;
  title: string;
  /** Its edition in force. */
  version_id: string | null;
  /** The date of that edition (issued, or else in force from). */
  issued: string | null;
  issuer: string | null;
  url: string;
  /** Ids of the passages of it the page cites. */
  passages: string[];
  /**
   * The fields of it a person set over what the source says (its title, issuer, a date), with who
   * and when: what is shown of it here is theirs, not the source's (ingest/identity.ts).
   */
  corrected: Array<{ field: string; by: string | null; at: string }>;
}

export interface Disagreement {
  topic: string;
  /** open: nobody has looked; acknowledged / resolved: what someone responsible decided (api/disagreements.ts). */
  status: 'open' | 'acknowledged' | 'resolved';
  note: string | null;
  sides: Array<{ passage: string; quote: string }>;
}

export interface PageRecord {
  id: string;
  ref: string;
  url: string;
  /** The page's own name. A section of a source is named by its section; the source is `part_of`. */
  title: string;
  kind: string;
  /** For a section of a source or its amendments: the source it is part of. */
  part_of?: { document_id: string; title: string; url: string };
  language: string;
  as_of: string | null;
  modified: string;
  created: string;
  /** Not everybody may read it (auth/acl.ts, isRestricted). */
  restricted?: true;
  revision: { seq: number; change_kind: string; at: string };
  summary: string;
  body: string;
  citations: PassageRef[];
  sources: SourceRef[];
  disagreements: Disagreement[];
}

const EMBED_LINE = /^\s*\{\{원문:([a-z0-9_]+)\}\}\s*$/;
const EMBED = /\{\{원문:([a-z0-9_]+)\}\}/g;
const CITE = /\[@([a-z0-9_]+)\]/g;
const LINK = /\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g;
const CITED = /\[@([a-z0-9_]+)\]|\{\{원문:([a-z0-9_]+)\}\}/g;

/** Segment ids a text cites or quotes, in the order they first appear. */
export const citedInOrder = (text: string): string[] => [
  ...new Set([...text.matchAll(CITED)].map((m) => (m[1] ?? m[2])!)),
];

/** The address of a document, at a passage, in the edition named when that is not the one in force. */
export function passageUrl(
  base: string,
  p: { document_id: string; id?: string; version_id: string | null; current_version_id?: string | null },
): string {
  const edition =
    p.version_id && p.current_version_id && p.version_id !== p.current_version_id
      ? `?version=${encodeURIComponent(p.version_id)}`
      : '';
  return `${base}/d/${p.document_id}${edition}${p.id ? `#${p.id}` : ''}`;
}

/**
 * The passages with these ids that the viewer may read, each placed in an edition (see
 * PassageRef.version_id). Unknown and unreadable ids are left out alike.
 */
export async function passageRefs(
  viewer: Viewer,
  ids: string[],
  base: string,
): Promise<Map<string, PassageRef & { text: string }>> {
  const out = new Map<string, PassageRef & { text: string }>();
  if (ids.length === 0) return out;
  // A passage of an earlier reading of its file is shown where it went (passage_now, ingest/successors.ts).
  const rows = await sql<
    {
      id: string;
      at: string;
      document_id: string;
      document_title: string;
      current_version_id: string | null;
      version_id: string | null;
      label: string;
      page: number | null;
      page_label: string | null;
      text: string;
      issuer: string | null;
      issued: string | null;
      audience_id: string;
      level: number;
    }[]
  >`
    select c.id, s.id as at, s.document_id, d.title as document_title, d.current_version_id, lv.version_id, coalesce(lv.label, s.label) as label, lv.page_start as page, lv.page_label, s.text,
           d.audience_id, d.level, d.issuer, (select coalesce(cv.issued_date, cv.effective_date)::text from document_versions cv where cv.id = d.current_version_id) as issued
    from segments c join segments s on s.id = passage_now(c.id) join documents d on d.id = s.document_id
    left join lateral (
      select vs.version_id, vs.label, vs.page_start, vs.page_label from version_segments vs join document_versions v on v.id = vs.version_id
      where vs.segment_id = s.id and v.document_id = d.id
      order by (v.id = d.current_version_id) desc, v.version_seq desc nulls last, v.created_at desc limit 1
    ) lv on true
    where c.id = any(${[...new Set(ids)]}) and ${documentVisible(viewer)}`;
  for (const r of rows) {
    out.set(r.id, {
      id: r.id,
      ref: `segment:${r.id}`,
      document_id: r.document_id,
      document_title: r.document_title,
      version_id: r.version_id,
      label: r.label,
      page: r.page,
      ...(r.page_label && r.page !== null && r.page_label !== String(r.page) ? { page_label: r.page_label } : {}),
      // As a passage of the document is named in a search (search/indexer.ts, sourceLine).
      ...(r.issuer?.trim() || r.issued ? { source: [r.issuer?.trim(), r.issued].filter(Boolean).join(', ') } : {}),
      ...(isRestricted(viewer, { required_audiences: [r.audience_id], level: r.level }) ? { restricted: true } : {}),
      url: passageUrl(base, { ...r, id: r.at }),
      text: r.text,
    });
  }
  return out;
}

/**
 * The page a reader should be given for an id: the page itself, or, when the reader may read a
 * fuller version of the same page or the page was joined to another, that one. Undefined when
 * there is nothing this reader may read at that id.
 */
export async function pageFor(viewer: Viewer, id: string): Promise<{ id: string; title: string } | undefined> {
  const [a] = await sql<{ id: string; title: string; topic_id: string; is_fullest: boolean }[]>`
    select a.id, a.title, a.topic_id, ${fullest(viewer, 'a')} as is_fullest
    from articles a where a.id = ${id} and a.status <> 'retired' and a.current_revision_id is not null and ${visible(viewer, 'a')}`;
  if (a?.is_fullest) return { id: a.id, title: a.title };
  if (a) {
    const [full] = await sql<{ id: string; title: string }[]>`
      select x.id, x.title from articles x where x.topic_id = ${a.topic_id} and x.status <> 'retired' and x.current_revision_id is not null and ${visible(viewer, 'x')} and ${fullest(viewer, 'x')} limit 1`;
    return full ?? { id: a.id, title: a.title };
  }
  // A concept joined to another: its address leads to the page it went into.
  const [merged] = await sql<{ topic_id: string }[]>`
    select x.topic_id from articles x join topics t on t.id = x.topic_id where x.id = ${id} and x.status = 'retired' and t.status = 'merged'`;
  const next = merged ? await successorOf(viewer, merged.topic_id) : undefined;
  if (!next) return undefined;
  const [to] = await sql<{ id: string; title: string }[]>`select id, title from articles where id = ${next}`;
  return to;
}

interface Row {
  id: string;
  name: string;
  title: string;
  kind: string;
  required_audiences: string[];
  level: number;
  created_at: Date;
  updated_at: Date;
  revision_id: string;
  seq: number;
  change_kind: string;
  revised_at: Date;
  summary: string;
  body: string;
  meta: {
    amendments?: Amendment[];
    conflicts?: {
      items?: Array<{
        topic: string;
        a: { segment_id: string; quote: string };
        b: { segment_id: string; quote: string };
      }>;
    };
  } | null;
  evidence_document_ids: string[];
  r_audiences: string[];
  r_level: number;
  topic_name: string;
  part_doc: string | null;
  part_title: string | null;
}

/**
 * A page as data, for this reader. `base` is the site's address without a trailing slash
 * (PUBLIC_URL, or the address the request came to); empty gives paths. Undefined when the page
 * does not exist for this reader, retired and restricted included. It does not follow a page
 * to a fuller version or a merged one: see `pageFor`.
 */
export async function pageRecord(viewer: Viewer, id: string, base = ''): Promise<PageRecord | undefined> {
  const [r] = await sql<Row[]>`
    select a.id, a.title as name, r.title, t.kind, a.required_audiences, a.level, a.created_at, a.updated_at,
           r.id as revision_id, r.seq, r.change_kind, r.created_at as revised_at, r.summary, r.body, r.meta, r.evidence_document_ids,
           r.required_audiences as r_audiences, r.level as r_level,
           t.name as topic_name, t.document_id as part_doc, (select d.title from documents d where d.id = t.document_id and ${SHOWN}) as part_title
    from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
    where a.id = ${id} and a.status <> 'retired'`;
  if (!r || !canSee(viewer, r) || !canSee(viewer, { required_audiences: r.r_audiences, level: r.r_level }))
    return undefined;

  // Written from a source this reader is not shown: nothing of it is left in the text (api/kept.ts).
  const unshown = await unshownIn([r.summary, r.body], r.meta?.amendments);
  r.summary = withoutUnshown(r.summary, unshown);
  r.body = withoutUnshown(r.body, unshown);
  const cited = citedInOrder(`${r.summary}\n${r.body}`);
  const found = r.meta?.conflicts?.items ?? [];
  const closed = await keptPassages(found.flatMap((c) => [c.a.segment_id, c.b.segment_id]));
  const conflicts = found.filter((c) => !closed.has(c.a.segment_id) && !closed.has(c.b.segment_id));
  const passages = await passageRefs(
    viewer,
    [...cited, ...conflicts.flatMap((c) => [c.a.segment_id, c.b.segment_id])],
    base,
  );
  const amendments = new Map((r.meta?.amendments ?? []).map((m) => [m.id, m]));
  const links = await resolveNames(
    viewer,
    extractLinks(`${r.summary}\n${r.body}`).map((l) => l.target),
  );
  const link = (target: string, shown: string) => {
    const hit = links.get(normName(target));
    return hit ? `[${shown}](${base}${encodeURI(articlePath(hit.id, hit.title))})` : shown;
  };
  const noted: string[] = [];
  const summary = markdownOf(r.summary, passages, amendments, noted, link).trim();
  const body = markdownOf(r.body, passages, amendments, noted, link).trim();
  const citations = noted.map((sid) => {
    const { text: _text, ...p } = passages.get(sid)!;
    return p;
  });

  const docs = r.evidence_document_ids.length
    ? await sql<{ id: string; title: string; issuer: string | null; current_version_id: string | null }[]>`
        select d.id, d.title, d.issuer, d.current_version_id from documents d where d.id = any(${r.evidence_document_ids}) and ${documentVisible(viewer)} and ${SHOWN} order by d.title, d.id`
    : [];
  const issued = await asOfDocuments(docs.map((d) => d.id));
  const corrections = await overridesOf(docs.map((d) => d.id));
  const sources: SourceRef[] = docs.map((d) => ({
    document_id: d.id,
    ref: `document:${d.id}`,
    title: d.title,
    version_id: d.current_version_id,
    issued: issued.get(d.id) ?? null,
    issuer: d.issuer,
    url: `${base}/d/${d.id}`,
    passages: citations.filter((c) => c.document_id === d.id).map((c) => c.id),
    // Who corrected a field is a person's name: not for guests (acl.ts, nameShown); that it was corrected, and when, is.
    corrected: [...(corrections.get(d.id)?.values() ?? [])].map((o) => ({
      field: o.field,
      by: nameShown(viewer, o.set_by_name),
      at: o.set_at.toISOString(),
    })),
  }));

  // Shown with the page only when both sides are passages this reader may read, as on the page itself.
  const reviews = await loadReviews(conflicts.map((c) => disagreementKey(c)));
  const disagreements: Disagreement[] = conflicts
    .filter((c) => passages.has(c.a.segment_id) && passages.has(c.b.segment_id))
    .map((c) => {
      const review = reviews.get(disagreementKey(c));
      return {
        topic: c.topic,
        status: review?.status ?? 'open',
        note: review?.note || null,
        sides: [
          { passage: c.a.segment_id, quote: c.a.quote },
          { passage: c.b.segment_id, quote: c.b.quote },
        ],
      };
    });

  const section = r.kind === 'section' || r.kind === 'changes';
  return {
    id: r.id,
    ref: `article:${r.id}`,
    // A post lives on the blog: its address there.
    url: `${base}${encodeURI(r.kind === 'post' ? postPath(r.id, r.name) : articlePath(r.id, r.name))}`,
    // The full title of a section joins the source's title and the section's with "/", and source
    // titles contain "/" themselves: the two are read from where they are kept, never cut apart.
    title: section ? r.topic_name : r.title,
    kind: r.kind,
    ...(section && r.part_doc && r.part_title
      ? { part_of: { document_id: r.part_doc, title: r.part_title, url: `${base}/d/${r.part_doc}` } }
      : {}),
    language: config.contentLang,
    as_of: await asOfArticle(r.id),
    modified: r.updated_at.toISOString(),
    created: r.created_at.toISOString(),
    ...(isRestricted(viewer, r) ? { restricted: true } : {}),
    revision: { seq: r.seq, change_kind: r.change_kind, at: r.revised_at.toISOString() },
    summary,
    body,
    citations,
    sources,
    disagreements,
  };
}

/**
 * Stored page markup as portable Markdown. A citation becomes a footnote reference named by the
 * passage (`[^seg_…]`), so a reader sees numbered notes and a program finds the passage; a passage
 * included verbatim becomes a quotation with its note. Struck lines are what the page no longer
 * says and are left out; an amendment mark becomes the words the content pack gives it; a link
 * to another page becomes a link to its address when this reader has a page of that name,
 * otherwise its words. `noted` collects the passages in the order they are first cited.
 */
export function markdownOf(
  text: string,
  passages: Map<string, PassageRef & { text: string }>,
  amendments: Map<string, Amendment>,
  noted: string[],
  link: (target: string, shown: string) => string,
): string {
  const note = (id: string) => {
    if (!passages.has(id)) return '';
    if (!noted.includes(id)) noted.push(id);
    return `[^${id}]`;
  };
  const code = aside(text);
  const out = code.text
    .split('\n')
    .filter((line) => !isTombstone(line))
    .map((line) => {
      const embed = EMBED_LINE.exec(line);
      if (embed) {
        const p = passages.get(embed[1]!);
        if (!p) return '';
        const quoted = figureForReader(p.text)
          .split('\n')
          .map((l) => (l.trim() ? `> ${l}` : '>'))
          .join('\n');
        return `${quoted} ${note(p.id)}`;
      }
      return showComputed(line)
        .replace(MARK, (_m, _kind: string, id: string) => {
          const m = amendments.get(id);
          return m?.date ? words.assistant.amended(m.kind, m.date) : '';
        })
        .replace(EMBED, (_m, id: string) => note(id))
        .replace(CITE, (_m, id: string) => note(id))
        .replace(LINK, (_m, target: string, shown: string | undefined) =>
          link(target.trim(), (shown ?? target).trim()),
        );
    })
    .join('\n');
  return code.back(out);
}

/* ───────────────────────── as a Markdown file ───────────────────────── */

/** A value in YAML front matter. A JSON string is a valid YAML double-quoted scalar, whatever it holds. */
const yaml = (v: string | number | null) =>
  v === null ? 'null' : typeof v === 'number' ? String(v) : JSON.stringify(v);
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** A label that already says where it is: "투자의견 (3–5쪽)", "Outlook (pp. 3–4)", "슬라이드 4". */
const PLACED = /\((?:\d+(?:\s*[–-]\s*\d+)?\s*쪽|pp?\.\s*\d+(?:\s*[–-]\s*\d+)?)\)|^(?:슬라이드|slide)\s*\d+/i;

/** Where a passage is, in words: its document and label, and its page where the file has pages and the label does not say it. */
export const passageName = (p: Pick<PassageRef, 'document_title' | 'label' | 'page'>): string =>
  [
    oneLine(shownDots(p.document_title)),
    oneLine(shownDots(p.label)),
    p.page && !PLACED.test(p.label) ? `p. ${p.page}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

/**
 * The page as one Markdown file: YAML front matter with what the page is, as of when, and what
 * it rests on; the title, the summary and the body; and a footnote for every passage cited,
 * linking to the place in the document where it stands.
 */
export function pageMarkdown(p: PageRecord): string {
  const front = [
    '---',
    `id: ${yaml(p.id)}`,
    `title: ${yaml(p.title)}`,
    `kind: ${yaml(p.kind)}`,
    ...(p.part_of
      ? [
          'part_of:',
          `  document_id: ${yaml(p.part_of.document_id)}`,
          `  title: ${yaml(p.part_of.title)}`,
          `  url: ${yaml(p.part_of.url)}`,
        ]
      : []),
    `url: ${yaml(p.url)}`,
    `language: ${yaml(p.language)}`,
    `as_of: ${yaml(p.as_of)}`,
    `modified: ${yaml(p.modified)}`,
    // A file goes further than the page it was taken from: it says that not everybody may read it.
    ...(p.restricted ? ['restricted: true'] : []),
    `revision: ${p.revision.seq}`,
    ...(p.sources.length
      ? [
          'sources:',
          ...p.sources.flatMap((s) => [
            `  - document_id: ${yaml(s.document_id)}`,
            `    title: ${yaml(s.title)}`,
            `    version_id: ${yaml(s.version_id)}`,
            `    issued: ${yaml(s.issued)}`,
            `    url: ${yaml(s.url)}`,
            ...(s.corrected.length
              ? [
                  '    corrected:',
                  ...s.corrected.flatMap((c) => [
                    `      - field: ${yaml(c.field)}`,
                    `        by: ${yaml(c.by)}`,
                    `        at: ${yaml(c.at)}`,
                  ]),
                ]
              : []),
            ...(s.passages.length
              ? [
                  '    passages:',
                  ...s.passages.flatMap((id) => {
                    const c = p.citations.find((x) => x.id === id)!;
                    return [
                      `      - id: ${yaml(c.id)}`,
                      `        label: ${yaml(c.label)}`,
                      `        page: ${yaml(c.page)}`,
                      `        version_id: ${yaml(c.version_id)}`,
                      `        url: ${yaml(c.url)}`,
                    ];
                  }),
                ]
              : ['    passages: []']),
          ]),
        ]
      : ['sources: []']),
    ...(p.disagreements.length
      ? [
          'disagreements:',
          ...p.disagreements.flatMap((d) => [
            `  - topic: ${yaml(d.topic)}`,
            `    status: ${yaml(d.status)}`,
            `    passages: [${d.sides.map((s) => yaml(s.passage)).join(', ')}]`,
          ]),
        ]
      : []),
    '---',
  ];
  const notes = p.citations.map((c) => `[^${c.id}]: [${passageName(c).replace(/[[\]]/g, '')}](${c.url})`);
  return `${[front.join('\n'), `# ${oneLine(p.title)}`, p.summary, p.body, notes.join('\n')].filter(Boolean).join('\n\n')}\n`;
}
