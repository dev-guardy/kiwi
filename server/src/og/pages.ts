/**
 * The cards of the pages a guest may read (og/card.ts), at addresses of their own: `/og/site.png` for the site, and
 * `/og/a/<article>.png`, `/og/t/<thread>.png` for a page of the wiki or the blog and a thread of the community. A page
 * a guest may not read has the site's card: a card says no more than the page would. Each is drawn once for the
 * version it shows (the page's last change is in its key) and kept for a while in memory.
 */
import { visible } from '../api/views.ts';
import { fullest, type Viewer } from '../auth/acl.ts';
import { sql } from '../db.ts';

export interface CardWords {
  /** The site's line, at the foot of a page's card and under the logo on its own. */
  tagline: string;
  wiki: string;
  blog: string;
  community: string;
  /** What kind of page of the wiki it is, by the kind of its topic (doc, section, concept, changes, synthesis). */
  kind: (kind: string) => string;
  /** What kind of source a source overview is about (regulation, report …); null for one with no word. */
  sourceKind: (kind: string) => string | null;
  /** What kind of page across sources it is (comparison …); empty for none. */
  pageKind: (kind: string | null) => string;
  /** The form of a post (how-to, checklist …); empty for none. */
  form: (form: string | null) => string;
}

/** What draws a card, loaded with the first card asked for: the canvas is a native module the rest of the server
 *  does not need to start. */
const drawing = () => import('./card.ts');

/** Cards drawn, by what they show: the page and its last change. */
const drawn = new Map<string, Buffer>();
const KEPT = 400;
async function cached(key: string, draw: () => Promise<Buffer>): Promise<Buffer> {
  const hit = drawn.get(key);
  if (hit) {
    // Kept the longest by the last use.
    drawn.delete(key);
    drawn.set(key, hit);
    return hit;
  }
  const png = await draw();
  drawn.set(key, png);
  if (drawn.size > KEPT) drawn.delete(drawn.keys().next().value!);
  return png;
}

export const siteImage = (words: CardWords): Promise<Buffer> =>
  cached(`site:${words.tagline}`, async () => (await drawing()).siteCard(words.tagline));

/** The kicker of a page's card: where it is, then what it is and whose. Pure. */
export function articleKicker(
  words: CardWords,
  a: {
    kind: string;
    page_kind: string | null;
    doc_title: string | null;
    doc_kind: string | null;
    issuer: string | null;
    rule_no: string | null;
    form: string | null;
    author: string | null;
  },
): string {
  const parts =
    a.kind === 'post'
      ? [words.blog, words.form(a.form), a.author]
      : a.kind === 'doc'
        ? [words.wiki, (a.doc_kind && words.sourceKind(a.doc_kind)) || words.kind('doc'), a.issuer, a.rule_no]
        : a.kind === 'section' || a.kind === 'changes'
          ? [words.wiki, a.doc_title]
          : a.kind === 'synthesis'
            ? [words.wiki, words.kind('synthesis'), words.pageKind(a.page_kind)]
            : [words.wiki, words.kind(a.kind)];
  return parts
    .map((p) => p?.trim())
    .filter(Boolean)
    .join(' · ');
}

/** A page of the wiki or the blog, as a guest may read it; the site's card for one they may not. */
export async function articleImage(guest: Viewer, words: CardWords, id: string): Promise<Buffer> {
  const [a] = await sql<
    {
      title: string;
      short_title: string | null;
      kind: string;
      page_kind: string | null;
      updated_at: Date;
      doc_title: string | null;
      doc_kind: string | null;
      issuer: string | null;
      rule_no: string | null;
      form: string | null;
      author: string | null;
    }[]
  >`
    select a.title, t.name as short_title, t.kind, t.page_kind, a.updated_at, d.title as doc_title, p.kinds[1] as doc_kind,
           nullif(btrim(d.issuer), '') as issuer, nullif(btrim(d.rule_no), '') as rule_no,
           r.meta->'post'->>'form' as form, (select ep.name from editor_profiles ep where ep.id = r.meta->'post'->>'by') as author
    from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
    left join documents d on d.id = t.document_id left join document_profiles p on p.version_id = d.current_version_id
    where a.id = ${id} and a.status = 'published' and t.status = 'active' and ${visible(guest, 'a')} and ${fullest(guest, 'a')}`;
  if (!a) return siteImage(words);
  // A part of a source is named by its own name: its full title repeats the source's, which the kicker gives.
  const title = (a.kind === 'section' || a.kind === 'changes') && a.short_title ? a.short_title : a.title;
  return cached(`a:${id}:${a.updated_at.toISOString()}:${words.tagline}`, async () =>
    (await drawing()).pageCard({ kicker: articleKicker(words, a), title, tagline: words.tagline }),
  );
}

/** A thread of the community, as a guest may read it; the site's card for one they may not. */
export async function threadImage(guest: Viewer, words: CardWords, id: string): Promise<Buffer> {
  const [x] = await sql<{ title: string; board: string; last_activity_at: Date }[]>`
    select t.title, b.name as board, t.last_activity_at from community_threads t join community_boards b on b.id = t.board_id
    where t.id = ${id} and t.status <> 'closed' and ${visible(guest, 't')}`;
  if (!x) return siteImage(words);
  return cached(`t:${id}:${x.title}:${x.board}:${words.tagline}`, async () =>
    (await drawing()).pageCard({
      kicker: [words.community, x.board].join(' · '),
      title: x.title,
      tagline: words.tagline,
    }),
  );
}
