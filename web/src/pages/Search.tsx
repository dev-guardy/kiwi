import {
  type CSSProperties,
  Fragment,
  type KeyboardEvent,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { articlePath } from '../address';
import {
  type FigureHit,
  type Hit,
  type Passage,
  post,
  type SearchResult,
  type SearchSituation,
  type ThreadHit,
  type TopHit,
} from '../api';
import { useSession } from '../app';
import { KiwiMark, KiwiSearching } from '../components/brand';
import { CasesNamed } from '../components/CasesNamed';
import { DatesNamed } from '../components/calendar';
import {
  Accepted,
  Alert,
  Book,
  Chat,
  Chevron,
  Feather,
  Files,
  Filter,
  KindIcon,
  Picture,
  Search,
  X,
} from '../components/icons';
import { KiwiMotion, QueryMotion } from '../components/KiwiMotion';
import { Pager } from '../components/Pager';
import { PlaceCard } from '../components/PlaceCard';
import { PeopleNamed } from '../components/people';
import { AgentAvatar } from '../components/social';
import { Empty, KeepJoined, Restricted, Steady, Time } from '../components/ui';
import { activeLocale, type Key, Rich, useT } from '../i18n';
import { Sliding, usePresence } from '../motion';
import { useRead } from '../reads';
import { reportOpened } from '../seen';
import { keepTogetherHtml } from '../unparted';
import { fmtDate, formLabel, kindLabel, slug } from '../util';
import { formatName, kindName } from './source/words';
import '../social.css';
import { at, SPACE } from '../space';

/** Results that may show links into their sections; past these the list is titles and snippets only. */
const WITH_LINKS = 3;
/** Links under one result, on one line. */
const LINKS = 3;
/** Links under the first result, which lists them two by two as a search engine lists the pages of a site it found. */
const LEAD_LINKS = 4;
/** Results before the blog, the community and the pictures (the modules of an integrated search); the rest follow them. */
const BEFORE_MODULES = 3;
/** Pictures in the strip among the results; the pictures tab has all of them. */
const STRIP = 8;

/** What a search can be narrowed to, as its address carries it (server: filtersOf in search/query.ts). */
export const NARROWING = ['collection', 'type', 'issuer', 'from', 'to'] as const;
/** The narrowing part of an address, for the requests that must agree with the page. */
const narrowingOf = (params: URLSearchParams) =>
  NARROWING.flatMap((k) => (params.get(k) ? [`&${k}=${encodeURIComponent(params.get(k)!)}`] : [])).join('');

// The answer is Markdown, and the Markdown reader is the largest thing the reading pages
// carry. Results are listed without it; it is fetched once an answer is asked for, and is there before its first word.
const answerText = () => import('../components/AnswerText').then((m) => ({ default: m.AnswerText }));
const AnswerText = lazy(answerText);

/**
 * A snippet as the server sends it, with what is left of a table's ruling taken out: cells
 * arrive joined by " · ", and an empty cell or a row boundary leaves a "|" of its own between
 * two of them. The highlighted words (<mark>) are untouched.
 */
export const cleanSnippet = (html: string): string => {
  // Each separator in a run is taken with the space before it, so that no two ways of reading a run are tried.
  let s = html
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/\s*[·•∙](?:\s*[·•∙])+\s*/g, ' · ')
    .trim();
  // Cut out of the middle of a line, a fragment may begin with what closes a bracket opened before it.
  s = s.replace(/^(?:&gt;|[)\]」』》〉,;:])+\s*/, '');
  if (s.startsWith('·')) s = s.slice(1).trimStart();
  if (s.endsWith('·')) s = s.slice(0, -1).trimEnd();
  return s.replace(/(?:-{3,}|={3,})/g, '');
};

/**
 * What a search looks among: everything the wiki and the files hold; the wiki (pages on a source, concepts, pages
 * across sources); the blog's posts; the community's threads; pictures; the original files. A space has neither a blog
 * nor a community.
 */
const ALL_TABS: Array<[string, Key, typeof Search]> = [
  ['all', 'search.tab.all', Search],
  ['wiki', 'search.tab.wiki', Book],
  ['blog', 'search.tab.blog', Feather],
  ['community', 'search.tab.community', Chat],
  ['figures', 'search.tab.figures', Picture],
  ['source', 'search.tab.source', Files],
];
const TABS = SPACE ? ALL_TABS.filter(([key]) => key !== 'blog' && key !== 'community') : ALL_TABS;
/** Tabs of earlier versions, as an address may still carry them. */
const FORMER_TABS: Record<string, string> = { research: 'wiki', changes: 'wiki' };

/** Where a thread found opens: its board's address, then its own. */
const threadHref = (th: ThreadHit) =>
  `/community/${encodeURIComponent(th.board.slug)}/${th.id}${slug(th.title) ? `-${slug(th.title)}` : ''}`;
/** Where a post found opens. */
const postHref = (id: string, title: string) => `/blog/${id}${slug(title) ? `-${slug(title)}` : ''}`;

/**
 * Where a result opens. A page, at the section asked for. A file, at the passage found: its viewer opens on that
 * passage's page and marks it, and marks the words searched for (`q`) wherever they stand.
 */
const hrefOf = (h: Hit, anchor?: string, segment?: string, q?: string) =>
  h.type === 'article'
    ? `${articlePath(h.id, h.title)}${anchor ? `#${anchor}` : ''}`
    : `/d/${h.id}${q ? `?q=${encodeURIComponent(q)}` : ''}${segment ? `#${segment}` : ''}`;

/** The part of KiWi a result lives in: the wiki, the blog or the files. */
const spaceOf = (h: Hit): Key =>
  h.type === 'document' ? 'search.tab.source' : h.kind === 'post' ? 'search.tab.blog' : 'search.tab.wiki';

/**
 * A result's place as a search engine gives a page's: first who it is from, as the site is named (the source a
 * page is written from, the issuer of a file, or the wiki itself for a page across sources), then where it is, as
 * the address continues (the wiki and the kind of page; the files and the page found). The server's crumb says it in
 * a fixed order (search/query.ts): a section's starts with its source, a post's and a file's with the blog or the
 * files, which this says itself; any other page's is its kind.
 */
function placeOf(t: ReturnType<typeof useT>, h: Hit, page: string): { name: string; path: string[] } {
  const space = t(spaceOf(h));
  const [first, ...rest] = h.breadcrumb;
  if (h.type === 'document')
    return rest.length > 0
      ? { name: rest.join(' '), path: [space, ...(page ? [t('search.page', { page })] : [])] }
      : { name: space, path: page ? [t('search.page', { page })] : [] };
  if (h.kind === 'post') return { name: space, path: rest };
  if ((h.kind === 'section' || h.kind === 'changes') && first)
    return { name: first, path: [space, ...(rest.length > 0 ? rest : [kindLabel(t, h.kind)])] };
  return { name: space, path: h.breadcrumb.length > 0 ? h.breadcrumb : [kindLabel(t, h.kind)] };
}

/** The colour of a file's format, by its family, as the drive colours it (pages/drive/glyphs.tsx). */
const FORMAT_TAG: Record<string, string> = {
  pdf: 'rose',
  hwp: 'teal',
  hwpx: 'teal',
  doc: 'blue',
  docx: 'blue',
  odt: 'blue',
  rtf: 'blue',
  xls: 'pine',
  xlsx: 'pine',
  csv: 'pine',
  ods: 'pine',
  ppt: 'amber',
  pptx: 'amber',
  odp: 'amber',
  html: 'violet',
  htm: 'violet',
  web: 'violet',
  png: 'brown',
  jpg: 'brown',
  jpeg: 'brown',
  gif: 'brown',
  webp: 'brown',
  tif: 'brown',
  tiff: 'brown',
};
const formatTag = (format: string) => `tag-${FORMAT_TAG[format.toLowerCase()] ?? 'slate'}`;

/**
 * Whether the name a page was found by is its own shown name after all, spacing and case aside. A section's title
 * is its source's and its own joined, so its own name is kept among its other names (search/query.ts, named_as) and
 * comes back as one; saying so would only repeat the title above it.
 */
const sameName = (a: string, b: string) => a.replace(/\s+/g, '').toLowerCase() === b.replace(/\s+/g, '').toLowerCase();

/**
 * The page a file's passage is on, as the reader's toolbar and every citation count it: its place in the file; none
 * where its name says it. The number printed on the page, where it differs, is the reader's own (reader.tsx).
 */
const pageOf = (p: Passage) => (p.page && !/\d\s*쪽|\bp\.?\s*\d|\bpages?\s*\d/i.test(p.heading) ? String(p.page) : '');

export interface AnswerSource {
  n: number;
  type: string;
  id: string;
  title: string;
  heading: string;
  anchor: string;
  segment_id?: string;
  /** The opening of what was read from it, for a glance at the number. */
  excerpt?: string;
}

/**
 * A short answer written from the top results. It sits beside them on a wide screen and above them on a narrow
 * one, and never replaces them.
 *
 * It arrives after the results are drawn, so it takes a fixed height from the first moment and
 * keeps it whatever happens next: the text is written inside that height, and the rest of it,
 * with the sources, opens on a click. Results under it never move by themselves, including
 * when no answer comes; then the same place says why.
 */
function AnswerBox({ q, narrowing }: { q: string; narrowing: string }) {
  const t = useT();
  const [text, setText] = useState('');
  const answerId = useId();
  const [sources, setSources] = useState<AnswerSource[]>([]);
  const [state, setState] = useState<'loading' | 'streaming' | 'done' | 'none' | 'failed'>('loading');
  const [problem, setProblem] = useState('');
  const [wider, setWider] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setText('');
    setWider(false);
    setSources([]);
    setState('loading');
    setProblem('');
    setOpen(false);
    void answerText().catch(() => {});
    // An EventSource cannot send headers, so the language of the page travels in the address.
    const es = new EventSource(at(`/api/answer?q=${encodeURIComponent(q)}&lang=${activeLocale()}${narrowing}`));
    es.addEventListener('sources', (e) => setSources(JSON.parse((e as MessageEvent).data) as AnswerSource[]));
    es.addEventListener('delta', (e) => {
      const delta = JSON.parse((e as MessageEvent).data) as string;
      if (delta.trim()) setState('streaming');
      setText((t) => t + delta);
    });
    // What was found does not answer: it is looked for once more in other words.
    es.addEventListener('widening', () => setWider(true));
    // What was written had a figure no source has: it is written anew.
    es.addEventListener('again', () => {
      setText('');
      setState('loading');
    });
    es.addEventListener('done', (e) => {
      setState((JSON.parse((e as MessageEvent).data) as { empty?: boolean }).empty ? 'none' : 'done');
      es.close();
    });
    // The server's own reason when it sent one (too many questions, the model failed); a dropped
    // connection has none. Text already written stays.
    es.addEventListener('error', (e) => {
      const data = (e as MessageEvent).data as string | undefined;
      if (data) setProblem((JSON.parse(data) as { error?: string }).error ?? '');
      setState((s) => (s === 'streaming' ? 'done' : 'failed'));
      es.close();
    });
    return () => es.close();
  }, [q, narrowing]);
  // "[1]~[18]" cites nothing in particular; a run of more than four marks is dropped the same way.
  const marked = text
    .replace(/\[\d+\]\s*[~–-]\s*\[\d+\]/g, '')
    .replace(/(?:\s*\[\d+\]){5,}/g, '')
    .replace(/\s*\[(\d+)\]/g, (_, n: string) => (sources.some((s) => s.n === Number(n)) ? `[${n}](ans:${n})` : ''));
  // The sources are numbered as the answer first cites them, 1, 2, 3: the numbers the model was given follow the
  // order of the results, and an answer citing the fourth before the first, and never the second, read 4, 5, 1, 3.
  const shownAs = new Map(
    [...new Set([...marked.matchAll(/\(ans:(\d+)\)/g)].map((m) => Number(m[1])))].map((n, i) => [n, i + 1]),
  );
  const shown = sources.filter((s) => shownAs.has(s.n)).map((s) => ({ ...s, n: shownAs.get(s.n)! }));
  const used = new Set(shown.map((s) => s.n));
  const body = marked
    .replace(
      /\[(\d+)\]\(ans:(\d+)\)/g,
      (_, __: string, n: string) => `[${shownAs.get(Number(n))}](ans:${shownAs.get(Number(n))})`,
    )
    // A mark that follows another is drawn after a comma (¹,²), as in articles.
    .replace(/(?<=\(ans:\d+\))\[(\d+)\]\(ans:/g, '[+$1](ans:');
  // Closed, the answer is its conclusion: the first paragraph, at most two whole sentences with
  // their marks. Nothing is cut in the middle of a line; the rest opens on a click.
  const { lead, more } = conclusionOf(body);
  const skeleton = (
    <div className="answer-skeleton" aria-hidden="true">
      <span className="skeleton" />
      <span className="skeleton" />
      <span className="skeleton" />
    </div>
  );
  return (
    <section className="answer" aria-live="polite" aria-busy={state === 'loading' || state === 'streaming'}>
      <div className="answer-head">
        <span className="answer-brand">
          {state === 'loading' || state === 'streaming' ? <KiwiMotion name="search" /> : <KiwiMark size={18} />}
        </span>{' '}
        {t('search.answer.title')}
        <span className="note">{t(wider && state === 'loading' ? 'search.answer.wider' : 'search.answer.note')}</span>
      </div>
      <div
        className={`answer-frame${open ? ' open' : ''}${state === 'loading' || state === 'streaming' ? '' : ' settled'}`}
      >
        <div className="answer-clip" id={answerId}>
          {state === 'loading' && skeleton}
          {(state === 'none' || state === 'failed') && (
            <p className="answer-none">
              {state === 'none' ? t('search.answer.none') : problem || t('search.answer.failed')}
            </p>
          )}
          {(state === 'streaming' || state === 'done') && (
            <Suspense fallback={skeleton}>
              <div className="answer-body">
                <AnswerText body={open ? body : lead} sources={shown} writing={state === 'streaming'} />
              </div>
            </Suspense>
          )}
          {state === 'done' && used.size > 0 && (
            <div className="answer-sources">
              {shown
                .filter((s) => (open || !more ? used : citedIn(lead)).has(s.n))
                .sort((a, b) => a.n - b.n)
                .map((s) => (
                  <Link key={s.n} className="chip" to={answerLink(s)}>
                    <b>{s.n}</b> {s.title}
                    {s.heading ? ` › ${s.heading}` : ''}
                  </Link>
                ))}
            </div>
          )}
        </div>
        {/* Offered once the answer is complete: opening it while it is still being written would let it push the results down on its own. */}
        {state === 'done' && more && (
          <button
            type="button"
            className="btn small answer-more"
            aria-expanded={open}
            aria-controls={answerId}
            onClick={() => setOpen((prior) => !prior)}
          >
            {t(open ? 'search.answer.less' : 'search.answer.more')}
          </button>
        )}
      </div>
    </section>
  );
}

/** The numbers an answer's text cites, as the marks the answer is drawn with. */
const citedIn = (text: string) => new Set([...text.matchAll(/\(ans:(\d+)\)/g)].map((m) => Number(m[1])));

/**
 * An answer's conclusion and whether there is more: its first paragraph (or first item), cut after
 * the second whole sentence. A sentence ends at its stop with the marks that follow it.
 */
export function conclusionOf(body: string): { lead: string; more: boolean } {
  const text = body.trim();
  const first = text.split(/\n\s*\n/)[0] ?? '';
  const block = /^\s*(?:[-*+]|\d+[.)])\s/.test(first) ? (first.split('\n')[0] ?? '') : first;
  const sentences = block.split(/(?<=[.!?。](?:\[[^\]]*\]\([^)]*\))*)\s+/);
  const lead = sentences.slice(0, 2).join(' ').trim();
  return { lead, more: lead.length < text.length - 1 };
}

export const answerLink = (s: AnswerSource) =>
  s.type === 'article' ? `/a/${s.id}${s.anchor ? `#${s.anchor}` : ''}` : `/d/${s.id}#${s.segment_id ?? ''}`;

/**
 * The page that is the thing searched for, when the query is a page's own name, set out as a search engine sets out
 * what it knows of a thing beside its results: its name and kind, what it is in a few sentences, a few facts (as of
 * when, what it is written from, its other name), its sections, and the way into the wiki. `hit` is the same page
 * among the results, which says more of its sources than the page itself does.
 */
function KnowledgePanel({
  top,
  hit,
  repeats,
  onOpen,
}: {
  top: TopHit;
  hit: Hit | undefined;
  repeats: boolean;
  onOpen: () => void;
}) {
  const t = useT();
  const id = useId();
  const to = articlePath(top.id, top.title);
  const titles = hit?.sources?.titles ?? [];
  const count = Math.max(hit?.sources?.count ?? 0, top.sources);
  const facts: Array<[Key, ReactNode]> = [];
  if (top.as_of) facts.push(['search.kp.asOf', fmtDate(top.as_of)]);
  if (count > 0)
    facts.push([
      'search.kp.sources',
      titles.length > 0 ? (
        <>
          {/* The names are cut after a few lines; how many more there are is said under them, never cut. */}
          <span className="names">{titles.join(', ')}</span>
          {count > titles.length && <span className="rest">{t('search.more.rest', { n: count - titles.length })}</span>}
        </>
      ) : (
        t.n('search.meta.sources', count)
      ),
    ]);
  if (hit?.named_as && !sameName(hit.named_as, top.short_title)) facts.push(['search.kp.otherName', hit.named_as]);
  if (hit?.disagreements) facts.push(['search.kp.disagree', t.n('search.kp.places', hit.disagreements)]);
  if (top.updated_at) facts.push(['search.kp.edited', fmtDate(top.updated_at)]);
  // A section is a part of one source, named under its title as a search engine names what a thing is: the source
  // is the first part of the section's crumb (search/query.ts), never cut out of its title.
  const of = hit && (hit.kind === 'section' || hit.kind === 'changes') ? hit.breadcrumb[0] : undefined;
  // When the first result is this same page the panel is only drawn beside the results, where it
  // reads as the page's summary; above them (a phone, a narrow window) it would be the first
  // result twice, and the first screen would hold nothing else.
  return (
    <section className={`knowledge${repeats ? ' repeats' : ''}`} aria-labelledby={id}>
      <header className="knowledge-head">
        <h2 id={id}>
          <KeepJoined text={top.short_title} />
        </h2>
        <p className="knowledge-kind">
          <KindIcon kind={top.kind} />
          <span className="kind">{kindLabel(t, top.kind)}</span>
          {of && <span className="of">{of}</span>}
        </p>
      </header>
      {top.lead && <p className="knowledge-lead">{top.lead}</p>}
      {facts.length > 0 && (
        <dl className="knowledge-facts">
          {facts.map(([key, value]) => (
            <div key={key}>
              <dt>{t(key)}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {top.sections.length > 0 && (
        <div className="knowledge-sections">
          <h3>{t('search.kp.sections')}</h3>
          <ul>
            {top.sections.slice(0, 6).map((s) => (
              <li key={s}>
                <Link className="chip" to={`${to}#${encodeURIComponent(slug(s))}`} onClick={onOpen}>
                  {s}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Link className="knowledge-open" to={to} onClick={onOpen}>
        {t('search.card.open')}
        <Chevron size={16} />
      </Link>
    </section>
  );
}

/** A picture found in a document. It opens the document at the place the picture sits. */
function FigureTile({
  f,
  searchId,
  position,
  sized = false,
}: {
  f: FigureHit;
  searchId: string | null;
  position: number;
  /** In the pictures tab: as wide as the picture is for its height, so a row of them is one height (styles.css, .figure-grid). */
  sized?: boolean;
}) {
  const click = () => reportOpened(searchId, `document:${f.document_id}`, position);
  // A picture far wider or taller than the rest is shown in a frame of a usual shape, not as a sliver.
  const shape = Math.min(3, Math.max(0.6, f.width / Math.max(1, f.height)));
  const media = at(`/api/media/${f.segment_id}`);
  return (
    <Link
      className="figure-tile"
      to={`/d/${f.document_id}#${f.segment_id}`}
      onClick={click}
      style={sized ? ({ '--ar': shape.toFixed(3) } as CSSProperties) : undefined}
    >
      <span className="pic">
        <img
          src={`${media}?w=320`}
          srcSet={`${media}?w=320 320w, ${media}?w=760 760w`}
          sizes={sized ? `${(10 * shape).toFixed(1)}em` : '10em'}
          width={f.width}
          height={f.height}
          loading="lazy"
          decoding="async"
          alt=""
        />
      </span>
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: the snippet is HTML the server builds from escaped text: the search engine's highlighter escapes it (encoder: html, server/src/search/queries.ts) and adds only <mark>, and an opening with nothing marked is escaped by openingOf (server/src/search/ranking.ts) */}
      <span className="what" dangerouslySetInnerHTML={{ __html: keepTogetherHtml(f.snippet) }} />
      <span className="where">
        {f.document_title}
        {f.label ? ` · ${f.label}` : ''}
      </span>
    </Link>
  );
}

/** Who wrote a post and when, where the server says it (the blog's own list, or the posts beside the first page). */
interface Byline {
  author: { id: string; name: string } | null;
  form: string | null;
  at: string | null;
}

/** A result's place, before its title: what holds it (a site's name, for a search engine) and where in it. */
function ResultSource({ h, page, by }: { h: Hit; page: string; by: Byline | undefined }) {
  const t = useT();
  if (by?.author) {
    const form = formLabel(t, by.form);
    return (
      <div className="result-source">
        <AgentAvatar id={by.author.id} size={20} />
        <span className="result-name">{by.author.name}</span>
        <span className="result-path">
          {t('search.tab.blog')}
          {form && (
            <>
              <span className="sep">›</span>
              {form}
            </>
          )}
          {by.at && (
            <>
              <span className="dot">·</span>
              <Time iso={by.at} mode="date" />
            </>
          )}
        </span>
        {h.restricted && <Restricted />}
      </div>
    );
  }
  const { name, path } = placeOf(t, h, page);
  return (
    <div className="result-source">
      <span className={`result-mark${h.format ? ` ${formatTag(h.format)}` : ''}`}>
        <KindIcon kind={h.kind} />
      </span>
      <span className="result-name">{name}</span>
      {h.format && <span className={`file-format ${formatTag(h.format)}`}>{formatName(t, h.format)}</span>}
      {path.length > 0 && (
        <span className="result-path">
          {path.map((part, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one result's place, in order
            <Fragment key={i}>
              {i > 0 && <span className="sep">›</span>}
              {part}
            </Fragment>
          ))}
        </span>
      )}
      {h.restricted && <Restricted />}
    </div>
  );
}

/**
 * One result, as a search engine sets one out: where it is from, its title, two lines of what it says with the
 * words searched for in bold, a quiet line of facts; the first few results also give links into their sections (or,
 * for a document's overview, its pages; for a file, its passages and their pages). The first result lists them two
 * by two. `sections` are the headings of the page the query names, used when the result is that page and its own
 * passages give no links.
 */
function Result({
  h,
  position,
  searchId,
  sections,
  q,
  by,
}: {
  h: Hit;
  position: number;
  searchId: string | null;
  sections?: string[];
  /** The words searched for: a file opens with them marked. */
  q: string;
  by?: Byline;
}) {
  const t = useT();
  const click = () => reportOpened(searchId, `${h.type}:${h.id}`, position);
  const first = h.passages[0];
  const lead = position === 1;
  const most = lead ? LEAD_LINKS : LINKS;
  const withLinks = position <= WITH_LINKS;
  const passages = h.passages.filter((p) => p.heading && p.snippet !== h.snippet).slice(0, most);
  // A source's other results stand under its place on every row: they are results, not a way into this one.
  const more = (h.more ?? []).slice(0, most);
  const rest = (h.more_total ?? h.more?.length ?? 0) - more.length;
  const links: Array<{ key: string; to: string; label: string; page?: string }> = more.length
    ? more.map((m) => ({
        key: `${m.type}:${m.id}`,
        to: m.type === 'article' ? articlePath(m.id, m.title) : `/d/${m.id}`,
        // The source's overview and its own text go by what they are: their name is the source's, which the row already says.
        label: m.type === 'document' ? t('kind.source') : m.kind === 'doc' ? t('kind.doc') : m.name,
      }))
    : !withLinks
      ? []
      : h.children?.length
        ? h.children.slice(0, most).map((c) => ({ key: c.id, to: articlePath(c.id, c.title), label: c.name }))
        : passages.length > 0
          ? passages.map((p) => ({
              key: p.anchor || p.segment_id || p.heading,
              to: hrefOf(h, p.anchor, p.segment_id, q),
              label: p.heading,
              page: pageOf(p),
            }))
          : (sections ?? [])
              .slice(0, most)
              .map((s) => ({ key: s, to: hrefOf(h, encodeURIComponent(slug(s))), label: s }));
  // The page of the file the title opens at, where the file numbers its pages.
  const page = h.type === 'document' && first ? pageOf(first) : '';
  const linkText = (l: (typeof links)[number]) => (
    <>
      <span className="link-label">{l.label}</span>
      {l.page && <span className="link-page">{t('search.page', { page: l.page })}</span>}
    </>
  );
  return (
    <article className="result">
      <ResultSource h={h} page={page} by={by} />
      <h3>
        <Link
          to={hrefOf(h, undefined, h.type === 'document' ? first?.segment_id : undefined, q)}
          onClick={click}
          data-result
        >
          <KeepJoined text={h.short_title} />
        </Link>
      </h3>
      <p className="snippet">
        {h.updated_at && h.kind === 'changes' && <span className="date">{fmtDate(h.updated_at)} — </span>}
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: the snippet is HTML the server builds from escaped text: the search engine's highlighter escapes it (encoder: html, server/src/search/queries.ts) and adds only <mark>, and an opening with nothing marked is escaped by openingOf (server/src/search/ranking.ts); cleanSnippet only tidies its separators */}
        <span dangerouslySetInnerHTML={{ __html: keepTogetherHtml(cleanSnippet(h.snippet)) }} />
      </p>
      <ResultMeta h={h} />
      {h.original && <Original original={h.original} q={q} onOpen={click} />}
      {h.passages.some((p) => p.figure && p.segment_id) && (
        <div className="result-figures">
          {h.passages
            .filter((p) => p.figure && p.segment_id)
            .map((p) => (
              <Link key={p.segment_id} to={hrefOf(h, p.anchor, p.segment_id, q)} onClick={click} title={p.heading}>
                <img
                  src={at(`/api/media/${p.segment_id}?w=320`)}
                  width={160}
                  height={104}
                  loading="lazy"
                  decoding="async"
                  alt={p.heading}
                />
              </Link>
            ))}
        </div>
      )}
      {lead && links.length > 1 ? (
        <div className="sitelinks">
          {more.length > 0 && <p className="sitelinks-label">{t('search.more.label')}</p>}
          <ul>
            {links.map((l) => (
              <li key={l.key}>
                <Link to={l.to} onClick={click}>
                  {linkText(l)}
                  <Chevron size={14} />
                </Link>
              </li>
            ))}
          </ul>
          {rest > 0 && <p className="sitelinks-rest">{t('search.more.rest', { n: rest })}</p>}
        </div>
      ) : (
        links.length > 0 && (
          <p className="sub-links">
            {more.length > 0 && <span className="sub-label">{t('search.more.label')}</span>}
            <span className="names">
              {links.map((l, i) => (
                <Fragment key={l.key}>
                  {i > 0 && (
                    <span className="sep" aria-hidden="true">
                      {' '}
                      ·{' '}
                    </span>
                  )}
                  <Link to={l.to} onClick={click}>
                    {linkText(l)}
                  </Link>
                </Fragment>
              ))}
            </span>
            {rest > 0 && <span className="sub-rest">{t('search.more.rest', { n: rest })}</span>}
          </p>
        )
      )}
    </article>
  );
}

/**
 * What the source itself says of the query, under the page written from it: the place in the file and its words, a line
 * each. A row of an appendix or a name in a table often stands in the original alone, and is opened there.
 */
function Original({ original, q, onOpen }: { original: NonNullable<Hit['original']>; q: string; onOpen: () => void }) {
  const t = useT();
  return (
    <ul className="result-original" aria-label={t('search.original')}>
      {original.passages.map((p) => {
        const page = pageOf(p);
        return (
          <li key={p.segment_id}>
            <Link to={`/d/${original.id}?q=${encodeURIComponent(q)}#${p.segment_id}`} onClick={onOpen}>
              <span className="original-label">{t('search.original')}</span>
              <span className="link-label">{p.heading}</span>
              {page && <span className="link-page">{t('search.page', { page })}</span>}
            </Link>
            <span
              className="original-text"
              // biome-ignore lint/security/noDangerouslySetInnerHtml: as the result's own snippet: HTML the server builds from escaped text, with only <mark> added (server/src/search/queries.ts)
              dangerouslySetInnerHTML={{ __html: keepTogetherHtml(cleanSnippet(p.snippet)) }}
            />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * One quiet line of facts under a result, each said only when there is something to say: the
 * name it was found by when that is not its title, as of when its content is, how many sources
 * stand behind a page (when more than one), unsettled disagreements between them, and a recent
 * change with what it changed. Nothing here explains why the result was ranked where it is.
 */
function ResultMeta({ h }: { h: Hit }) {
  const t = useT();
  const parts: Array<[string, ReactNode, string?]> = [];
  if (h.named_as && !sameName(h.named_as, h.short_title))
    parts.push(['name', t('search.meta.namedAs', { name: h.named_as })]);
  if (h.as_of) parts.push(['asof', t('search.meta.asOf', { date: fmtDate(h.as_of) })]);
  if (h.type === 'article' && h.sources && h.sources.count > 1)
    parts.push(['sources', t.n('search.meta.sources', h.sources.count), h.sources.titles.join(' · ')]);
  if (h.disagreements) parts.push(['disagree', t.n('search.meta.disagreements', h.disagreements)]);
  if (parts.length === 0) return null;
  return (
    <p className="result-meta">
      {parts.map(([key, text, title]) => (
        // Prefixed: a bare name such as "disagree" is another component's class.
        <span key={key} className={`meta-${key}`} title={title}>
          {text}
        </span>
      ))}
    </p>
  );
}

/** The mark a thread is known by in a list: a Q for a question, as a Q&A board marks one; a bubble for a discussion. */
function ThreadMark({ flair }: { flair: string }) {
  return (
    <span className={`thread-mark ${flair}`} aria-hidden="true">
      {flair === 'question' ? 'Q' : <Chat size={15} />}
    </span>
  );
}

/**
 * A thread found, in the community tab: set out as any result (its board where a result has its place, with the mark
 * of a question), then who asked, how many answered and whether it is settled.
 */
function ThreadResult({ th }: { th: ThreadHit }) {
  const t = useT();
  return (
    <article className={`result thread-result ${th.flair}`}>
      <div className="result-source">
        <ThreadMark flair={th.flair} />
        <span className="result-name">{th.board.name}</span>
        <span className="result-path">
          {t('search.tab.community')}
          <span className="sep">›</span>
          {t(`community.flair.${th.flair}`)}
        </span>
        {th.restricted && <Restricted />}
      </div>
      <h3>
        <Link to={threadHref(th)} data-result>
          <KeepJoined text={th.title} />
        </Link>
      </h3>
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: the server escapes the text and adds only <mark> */}
      <p className="snippet" dangerouslySetInnerHTML={{ __html: keepTogetherHtml(th.snippet) }} />
      <p className="result-meta">
        <span className="who">
          <AgentAvatar id={th.author.id} size={16} />
          {th.author.name}
        </span>
        <span>{t.n('community.comments', th.comments)}</span>
        <span>{t('vote.score', { n: th.score })}</span>
        <Time iso={th.last_activity_at} />
        {th.status === 'solved' && (
          <span className="status solved">
            <Accepted size={12} /> {t('community.status.solved')}
          </span>
        )}
      </p>
    </article>
  );
}

/**
 * One kind of thing set apart among the results of everything, as an integrated search sets the blog, the Q&A and
 * the pictures apart from the pages it ranks: a heading with the kind's mark, a few of them, and the way to the tab
 * with all of them.
 */
function Module({
  icon,
  title,
  more,
  className,
  children,
}: {
  icon: ReactNode;
  title: string;
  /** The address of the tab with all of them. */
  more: string;
  className?: string;
  children: ReactNode;
}) {
  const t = useT();
  const id = useId();
  return (
    <section className={`search-module${className ? ` ${className}` : ''}`} aria-labelledby={id}>
      <header className="search-module-head">
        <h3 id={id}>
          <span className="search-module-icon" aria-hidden="true">
            {icon}
          </span>
          {title}
        </h3>
        <Link className="search-module-more" to={more} aria-label={t('search.module.more', { what: title })}>
          {t('search.social.more')}
          <Chevron size={14} />
        </Link>
      </header>
      {children}
    </section>
  );
}

/** Posts of the blog in the results of everything: who wrote each and when, its title, the lines that matched. */
function PostHits({ posts }: { posts: NonNullable<SearchResult['social']>['posts'] }) {
  const t = useT();
  return (
    <ul className="post-hits">
      {posts.map((p) => {
        const form = formLabel(t, p.form);
        return (
          <li key={p.id} className="post-hit">
            <p className="post-hit-by">
              {p.author && (
                <span className="who">
                  <AgentAvatar id={p.author.id} size={20} />
                  {p.author.name}
                </span>
              )}
              {form && <span className="form">{form}</span>}
              {p.created_at && <Time iso={p.created_at} mode="date" />}
            </p>
            {/* The title is the link, and it stretches over the whole item (styles.css): the item is one place to press, named by its title alone. */}
            <Link className="post-hit-title" to={postHref(p.id, p.title)} data-result>
              <KeepJoined text={p.title} />
            </Link>
            {/* biome-ignore lint/security/noDangerouslySetInnerHtml: the server escapes the text and adds only <mark> */}
            <p className="post-hit-snippet" dangerouslySetInnerHTML={{ __html: keepTogetherHtml(p.snippet) }} />
          </li>
        );
      })}
    </ul>
  );
}

/** Threads of the community in the results of everything, as a Q&A board lists them: the question, what matched, where it stands. */
function ThreadHits({ threads }: { threads: ThreadHit[] }) {
  const t = useT();
  return (
    <ul className="thread-hits">
      {threads.map((th) => (
        <li key={th.id} className={`thread-hit ${th.flair}`}>
          <ThreadMark flair={th.flair} />
          <Link className="thread-hit-title" to={threadHref(th)} data-result>
            <span className="sr-only">{t(`community.flair.${th.flair}`)}: </span>
            <KeepJoined text={th.title} />
          </Link>
          {/* biome-ignore lint/security/noDangerouslySetInnerHtml: the server escapes the text and adds only <mark> */}
          <p className="thread-hit-snippet" dangerouslySetInnerHTML={{ __html: keepTogetherHtml(th.snippet) }} />
          {/* The accepted answer's first words, as a Q&A service shows the answer under the question. */}
          {th.answer && (
            <p className="thread-hit-answer">
              <span className="thread-hit-a" aria-hidden>
                A
              </span>
              <span className="sr-only">{t('community.accepted')}: </span>
              {/* biome-ignore lint/security/noDangerouslySetInnerHtml: the server escapes the text and adds only <mark> */}
              <span dangerouslySetInnerHTML={{ __html: keepTogetherHtml(th.answer) }} />
            </p>
          )}
          <p className="thread-hit-meta">
            <span className="board">{th.board.name}</span>
            <span>{t.n('community.comments', th.comments)}</span>
            {th.status === 'solved' && (
              <span className="status solved">
                <Accepted size={12} /> {t('community.status.solved')}
              </span>
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}

/**
 * Asks for a page on words that found none, for a signed-in reader. It is counted as demand and
 * nothing more: a page is written only when sources cover the subject (server: search/query-log.ts).
 */
function RequestPage({ q }: { q: string }) {
  const t = useT();
  const { user } = useSession();
  const [state, setState] = useState<'idle' | 'sending' | 'recorded' | 'withheld' | 'failed'>('idle');
  // biome-ignore lint/correctness/useExhaustiveDependencies: q is the trigger: words searched anew can be asked for again
  useEffect(() => setState('idle'), [q]);
  if (!user) return null;
  if (state === 'recorded' || state === 'withheld')
    return (
      <span className="request-done" role="status">
        {t(state === 'recorded' ? 'search.request.recorded' : 'search.request.withheld')}
      </span>
    );
  const ask = async () => {
    setState('sending');
    try {
      setState((await post<{ outcome: 'recorded' | 'withheld' }>('/api/search/request', { q })).outcome);
    } catch {
      setState('failed');
    }
  };
  return (
    <button type="button" className="btn small" disabled={state === 'sending'} onClick={() => void ask()}>
      {t(state === 'failed' ? 'search.request.retry' : 'search.request.ask')}
    </button>
  );
}

/**
 * The search page with nothing typed yet: what can be found, kind by kind, each a way into its tab; and the box to
 * type in, which is the header's.
 */
function SearchStart({ current, onTab }: { current: string; onTab: (v: string) => void }) {
  const t = useT();
  const kinds = TABS.filter(([key]) => key !== 'all');
  const focusBox = () => document.querySelector<HTMLInputElement>('.header-search input')?.focus();
  return (
    <section className="search-start" aria-labelledby="search-start-title">
      <KiwiSearching width={132} />
      <h2 id="search-start-title">{t('search.empty.title')}</h2>
      <p>{t('search.empty.body')}</p>
      <ul className="search-kinds">
        {kinds.map(([key, label, Icon], i) => (
          <li key={key} style={{ '--i': i } as CSSProperties}>
            <button
              type="button"
              aria-pressed={current === key}
              onClick={() => {
                onTab(key);
                focusBox();
              }}
            >
              <span className="search-kind-icon" aria-hidden>
                <Icon size={18} />
              </span>
              <b>{t(label)}</b>
              <span>{t(`search.start.${key as 'wiki' | 'blog' | 'community' | 'figures' | 'source'}`)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * What to try when the words found nothing: the usual remedies, and the tabs that look among other things (the
 * blog, the community and the pictures are not among the results of everything, so they may hold what it did not).
 */
function SearchTips({ tabs, tabHref }: { tabs: string[]; tabHref: (key: string) => string }) {
  const t = useT();
  return (
    <div className="search-tips">
      <p className="search-tips-title">{t('search.tips.title')}</p>
      <ul>
        <li>{t('search.tips.spelling')}</li>
        <li>{t('search.tips.fewer')}</li>
        <li>{t('search.tips.source')}</li>
      </ul>
      {tabs.length > 0 && (
        <>
          <p className="search-tips-title">{t('search.tips.tabs')}</p>
          <ul className="search-elsewhere">
            {TABS.filter(([key]) => tabs.includes(key)).map(([key, label, Icon]) => (
              <li key={key}>
                <Link className="chip" to={tabHref(key)}>
                  <Icon size={15} />
                  {t(label)}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/**
 * What a first page of results with no page in it says, from what the server could check
 * (search/situation.ts). The last sentence is the same for everyone signed in or out, whatever
 * exists: it never tells a reader that something they cannot read is there.
 */
function NoResults({
  q,
  v,
  situation,
  onSources,
  tabHref,
}: {
  q: string;
  /** The tab searched: a tab of one kind that found nothing says so, and offers the whole search. */
  v: string;
  situation: SearchSituation | undefined;
  onSources: () => void;
  tabHref: (key: string) => string;
}) {
  const t = useT();
  const { user } = useSession();
  const scope = t(user ? 'search.scope.member' : 'search.scope.guest');
  const art = <KiwiMotion name="search" />;
  // Nothing of this kind, which says nothing of the other kinds: the reader is offered all of them.
  if ((v === 'blog' || v === 'community' || v === 'source') && situation?.kind !== 'unread')
    return (
      <Empty
        title={t(`search.noneIn.${v}`, { q })}
        art={art}
        action={
          <div className="actions">
            <Link className="btn small" to={tabHref('all')}>
              {t('search.noneIn.all')}
            </Link>
          </div>
        }
      >
        {t(`search.noneIn.${v}.body`)}
      </Empty>
    );
  if (situation?.kind === 'unread') {
    const names = situation.sources.map((n) => `‘${n}’`).join(', ');
    return situation.state === 'failed' ? (
      <Empty title={t('search.unread.failed.title', { q })} art={<Alert size={28} />}>
        {t('search.unread.failed.body', { names })}
      </Empty>
    ) : (
      <Empty title={t('search.unread.reading.title', { q })} art={<KiwiMotion name="reading" />}>
        {t('search.unread.reading.body', { names })}
      </Empty>
    );
  }
  if (situation?.kind === 'no_page')
    return (
      <Empty
        title={t('search.noPage.title', { q })}
        art={art}
        action={
          <div className="actions">
            <button type="button" className="btn small" onClick={onSources}>
              {t('search.noPage.sources')}
            </button>
            <RequestPage q={q} />
          </div>
        }
      >
        {t('search.noPage.body')}
      </Empty>
    );
  return (
    <Empty
      title={t('search.none.title', { q })}
      art={art}
      action={<SearchTips tabs={v === 'all' ? ['blog', 'community', 'figures'] : ['all']} tabHref={tabHref} />}
    >
      {t('search.none.body')} {scope}
    </Empty>
  );
}

/** Periods offered for "as of", each from a day back to now. A period in the address that is none of these is shown as it is. */
const PERIODS: Array<[string, Key, (now: Date) => string]> = [
  ['year', 'search.narrow.thisYear', (now) => String(now.getFullYear())],
  ['12m', 'search.narrow.months12', (now) => `${now.getFullYear() - 1}-${String(now.getMonth() + 1).padStart(2, '0')}`],
  ['3y', 'search.narrow.years3', (now) => `${now.getFullYear() - 3}-${String(now.getMonth() + 1).padStart(2, '0')}`],
];

/**
 * The search narrowed to a collection, a kind of source, an issuer, a period of "as of". Everything is in
 * the address, so a narrowed search can be shared, kept and gone back to. The choices are the
 * reader's own (only what they can read), sent with the results so that nothing moves in late.
 * The conditions chosen come first, each a chip that takes itself away; the button that opens them
 * all stands at the end of the line, as a search engine's tools do.
 */
function Narrowing({
  choices,
  params,
  set,
}: {
  choices: NonNullable<SearchResult['choices']>;
  params: URLSearchParams;
  set: (next: Record<string, string>) => void;
}) {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLFieldSetElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const { shown, leaving } = usePresence(open);
  // Away from the panel, or Escape: it closes, and Escape gives the focus back to its button.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  const collection = params.get('collection') ?? '';
  const type = params.get('type') ?? '';
  const issuer = params.get('issuer') ?? '';
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const now = new Date();
  const period = !from && !to ? '' : (PERIODS.find(([, , start]) => !to && from === start(now))?.[0] ?? 'custom');
  const narrowed = !!(collection || type || issuer || from || to);
  if (!narrowed && choices.collections.length < 2 && choices.types.length < 2 && choices.issuers.length < 2)
    return null;
  const typeName = (k: string) => kindName(t, k);
  const periodName =
    period === 'custom'
      ? `${from ? fmtDate(from) : ''} – ${to ? fmtDate(to) : ''}`
      : t(PERIODS.find(([key]) => key === period)?.[1] ?? 'search.narrow.anyTime');
  const collectionName = collection
    ? (choices.collections.find((c) => c.id === collection)?.name ??
      t.n('search.narrow.collections', collection.split(',').length))
    : '';
  // What the search is narrowed by, each a chip that takes itself away.
  const chosen: Array<[key: string, label: string, clear: Record<string, string>]> = [
    ...(collection
      ? [['collection', collectionName, { collection: '' }] as [string, string, Record<string, string>]]
      : []),
    ...(type ? [['type', typeName(type), { type: '' }] as [string, string, Record<string, string>]] : []),
    ...(issuer ? [['issuer', issuer, { issuer: '' }] as [string, string, Record<string, string>]] : []),
    ...(from || to ? [['period', periodName, { from: '', to: '' }] as [string, string, Record<string, string>]] : []),
  ];
  return (
    <fieldset
      className="filter"
      aria-label={t('search.narrow.button')}
      ref={box}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      {chosen.length > 0 && (
        // One line of their own beside the count, which scrolls sideways on a phone rather than wrapping under it.
        <span className="filter-chips">
          {chosen.map(([key, label, clear]) => (
            <button
              key={key}
              type="button"
              className="filter-chip"
              onClick={() => set({ ...clear, page: '' })}
              aria-label={t('search.narrow.remove', { what: label })}
            >
              {label}
              <X size={12} />
            </button>
          ))}
        </span>
      )}
      <button
        ref={button}
        type="button"
        className={`btn small filter-button${narrowed ? ' on' : ''}`}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        <Filter size={15} />
        {t('search.narrow.button')}
        {chosen.length > 0 && <span className="count">{chosen.length}</span>}
      </button>
      {shown && (
        <fieldset
          id={id}
          className="filter-panel"
          aria-label={t('search.narrow.label')}
          data-leaving={leaving || undefined}
          inert={leaving || undefined}
        >
          {(choices.collections.length > 1 || collection) && (
            <label className="field">
              <span>{t('search.narrow.collection')}</span>
              <select value={collection} onChange={(e) => set({ collection: e.target.value, page: '' })}>
                <option value="">{t('search.narrow.anyCollection')}</option>
                {choices.collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                {collection && !choices.collections.some((c) => c.id === collection) && (
                  <option value={collection}>{collectionName}</option>
                )}
              </select>
            </label>
          )}
          {(choices.types.length > 1 || type) && (
            <label className="field">
              <span>{t('search.narrow.type')}</span>
              <select value={type} onChange={(e) => set({ type: e.target.value, page: '' })}>
                <option value="">{t('search.narrow.anyType')}</option>
                {[...new Set([...choices.types, ...(type ? [type] : [])])].map((k) => (
                  <option key={k} value={k}>
                    {typeName(k)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {(choices.issuers.length > 1 || issuer) && (
            <label className="field">
              <span>{t('search.narrow.issuer')}</span>
              <select value={issuer} onChange={(e) => set({ issuer: e.target.value, page: '' })}>
                <option value="">{t('search.narrow.anyIssuer')}</option>
                {[...new Set([...choices.issuers, ...(issuer ? [issuer] : [])])].map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="field">
            <span>{t('search.narrow.period')}</span>
            <select
              value={period}
              onChange={(e) => {
                const picked = PERIODS.find(([key]) => key === e.target.value);
                set({ from: picked ? picked[2](now) : '', to: '', page: '' });
              }}
            >
              <option value="">{t('search.narrow.anyTime')}</option>
              {PERIODS.map(([key, label]) => (
                <option key={key} value={key}>
                  {t(label)}
                </option>
              ))}
              {period === 'custom' && <option value="custom">{periodName}</option>}
            </select>
          </label>
          {narrowed && (
            <button
              type="button"
              className="btn small ghost filter-clear"
              onClick={() => set({ collection: '', type: '', issuer: '', from: '', to: '', page: '' })}
            >
              {t('search.narrow.clear')}
            </button>
          )}
        </fieldset>
      )}
    </fieldset>
  );
}

/** Pictures on their way to the pictures tab: frames of the usual shapes, so the rows they are laid in hold still. */
const SKELETON_SHAPES = [1.5, 1.33, 1.78, 1, 1.5, 2, 1.33, 1.6];

/**
 * Results on their way, laid out as the results will be: the line with the count, then rows with a place, a title,
 * two lines and a line of facts (or the frames of pictures), each as tall as what it stands for, so that the first
 * result arrives where its outline was.
 */
function ResultsSkeleton({ v }: { v: string }) {
  const t = useT();
  return (
    <div
      className={`results-body is-loading${v === 'figures' ? ' is-figures' : ''}`}
      role="progressbar"
      aria-busy="true"
      aria-label={t('common.loadingLabel')}
    >
      <div className="results-top">
        <span className="skeleton results-count-skeleton" />
      </div>
      {v === 'figures' ? (
        <div className="figure-grid results-main" aria-hidden="true">
          {SKELETON_SHAPES.map((shape, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders in a fixed order; they hold nothing
            <div key={i} className="figure-tile" style={{ '--ar': shape } as CSSProperties}>
              <span className="pic skeleton" />
              <span className="skeleton line" />
            </div>
          ))}
        </div>
      ) : (
        <div className="results results-main" aria-hidden="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="result-skeleton">
              <div className="result-source">
                <span className="skeleton icon" />
                <span className="skeleton name" />
              </div>
              <span className="skeleton title" />
              <span className="skeleton line" />
              <span className="skeleton line" />
              <span className="skeleton meta" />
              {/* The first results have a line of links into their sections (WITH_LINKS). */}
              {i < WITH_LINKS && <span className="skeleton links" />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Up and down move between the results' titles once one has the focus, the posts and threads set among them
 * included; Enter opens it, as any link. A post on a phone is a card in a row that scrolls sideways, and the browser
 * leaves a card half off the screen when its title shows: the whole card is brought into view.
 */
function stepThroughResults(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const links = [...e.currentTarget.querySelectorAll<HTMLAnchorElement>('a[data-result]')];
  const at = links.indexOf(document.activeElement as HTMLAnchorElement);
  if (at < 0) return;
  e.preventDefault();
  const next = links[Math.max(0, Math.min(links.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
  next?.focus();
  next?.closest('.post-hit')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function SearchPage() {
  const t = useT();
  const { answers } = useSession();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  // A tab of an earlier version ('changes', 'research') opens the wiki.
  const asked = params.get('v') ?? '';
  const v = TABS.find(([key]) => key === asked)?.[0] ?? FORMER_TABS[asked] ?? 'all';
  const page = Math.max(1, Math.min(10, Math.trunc(Number(params.get('page'))) || 1));
  // While another tab or page of the same search is on its way, the one on screen stays, dimmed.
  const narrowing = narrowingOf(params);
  const request = q ? `/api/search?q=${encodeURIComponent(q)}&v=${v}&page=${page}${narrowing}` : null;
  const { data: res, stale: loading, error, reload } = useRead<SearchResult>(request, { keep: q });
  const pending = !!request && !error && (!res || loading);

  useEffect(() => {
    document.title = `${q || t('search.title')} · KiWi`;
  }, [q, t]);

  const set = (next: Record<string, string>) => {
    const p = new URLSearchParams(params);
    for (const [k, val] of Object.entries(next)) val ? p.set(k, val) : p.delete(k);
    if (p.toString() !== params.toString()) setParams(p);
  };
  /** The address of this search in another tab, from its first page. */
  const tabHref = (key: string) => {
    const p = new URLSearchParams(params);
    if (key === 'all') p.delete('v');
    else p.set('v', key);
    p.delete('page');
    return `/search?${p.toString()}`;
  };
  const pages = res ? Math.min(10, Math.ceil(res.total / 10)) : 0;
  // "About" only where the count is a guess: every result on the page is a count, not an estimate.
  const total =
    res && res.total > 0
      ? t.n(res.total <= res.hits.length ? 'search.total.exact' : 'search.total', res.total)
      : t('search.total.none');
  // A person, a case or a table's row answered it: then the search did find something, if no page or source.
  const told = !!(res?.people || res?.dates || res?.cases || res?.places?.length);
  // A lookup of a known title needs no summary; a question does, where a model is connected to write it.
  const wantAnswer =
    answers &&
    !loading &&
    v === 'all' &&
    page === 1 &&
    q.replace(/\s/g, '').length >= 5 &&
    !!res &&
    res.hits.length > 0 &&
    !res.hits[0]?.exact;
  const top = (res && v === 'all' && page === 1 && res.top) || null;
  // The page the query names is also the first result: one is drawn where there is room for both.
  const topFirst = !!top && res?.hits[0]?.type === 'article' && res.hits[0].id === top.id;
  const topHit = top ? res?.hits.find((h) => h.type === 'article' && h.id === top.id) : undefined;
  // A post found says who wrote it and when (server: search/query.ts, post); one in the blog module says so too.
  const bylines = new Map<string, Byline>();
  for (const h of res?.hits ?? [])
    if (h.type === 'article' && h.kind === 'post' && h.post)
      bylines.set(h.id, { author: h.post.author, form: h.page_kind ?? null, at: h.post.created_at });
  for (const p of res?.social?.posts ?? []) bylines.set(p.id, { author: p.author, form: p.form, at: p.created_at });

  // The first page of everything is an integrated search: the first results, then what the blog and the community
  // said of it and the pictures that answer it, each set apart and never ranked among the results; then the rest.
  const integrated = !!res && v === 'all' && page === 1;
  const posts = (integrated && res.social?.posts) || [];
  const threads = (integrated && res.social?.threads) || [];
  const figures = (integrated && res.figures) || [];
  const modules =
    res && res.hits.length > 0 && (posts.length > 0 || threads.length > 0 || figures.length > 0) ? (
      <div className="search-modules">
        {posts.length > 0 && (
          <Module icon={<Feather size={16} />} title={t('search.tab.blog')} more={tabHref('blog')}>
            <PostHits posts={posts} />
          </Module>
        )}
        {threads.length > 0 && (
          <Module icon={<Chat size={16} />} title={t('search.tab.community')} more={tabHref('community')}>
            <ThreadHits threads={threads} />
          </Module>
        )}
        {figures.length > 0 && (
          // .figure-pack .strip: a mouse can drag the strip sideways (gestures.ts).
          <Module
            className="figure-pack"
            icon={<Picture size={16} />}
            title={t('search.tab.figures')}
            more={tabHref('figures')}
          >
            <div className="strip">
              {figures.slice(0, STRIP).map((f, i) => (
                <FigureTile key={f.segment_id} f={f} searchId={res.search_id} position={i + 1} />
              ))}
            </div>
          </Module>
        )}
      </div>
    ) : null;
  // Results the reranker judged to answer hardly at all, at the end of a page that has some it judged to answer, are
  // folded under one line: they are there for whoever looks, and do not stand among the answers.
  const hits = res?.hits ?? [];
  const firstWeak = hits.findIndex((h, i) => h.weak && hits.slice(i).every((x) => x.weak));
  const answering = firstWeak > 0 ? hits.slice(0, firstWeak) : hits;
  const weak = firstWeak > 0 ? hits.slice(firstWeak) : [];
  const result = (h: Hit, i: number) =>
    res && (
      <Result
        key={`${h.type}:${h.id}`}
        h={h}
        q={res.searched_for ?? q}
        position={(page - 1) * 10 + i + 1}
        searchId={res.search_id}
        sections={topFirst && i === 0 ? top!.sections : undefined}
        by={h.kind === 'post' ? bylines.get(h.id) : undefined}
      />
    );

  return (
    <div className="results-layout">
      {/* The query in the box is the page's subject; a screen reader finds it as the page heading. */}
      <h1 className="sr-only">{q ? t('search.heading', { q }) : t('search.title')}</h1>
      <Sliding className="tabs search-tabs" role="tablist" aria-label={t('search.title')}>
        {TABS.map(([key, label, Icon], index) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={v === key}
            tabIndex={v === key ? 0 : -1}
            aria-controls={res ? 'results-panel' : undefined}
            id={`search-tab-${key}`}
            onKeyDown={(event) => {
              const last = TABS.length - 1;
              const target =
                event.key === 'ArrowRight'
                  ? (index + 1) % TABS.length
                  : event.key === 'ArrowLeft'
                    ? (index + last) % TABS.length
                    : event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? last
                        : -1;
              if (target < 0) return;
              event.preventDefault();
              const tab = event.currentTarget.parentElement?.children[target] as HTMLButtonElement;
              tab.focus();
              tab.click();
            }}
            className={v === key ? 'active' : ''}
            onClick={() => set({ v: key === 'all' ? '' : key, page: '' })}
          >
            <Icon size={16} />
            <Steady text={t(label)} />
          </button>
        ))}
      </Sliding>
      {pending && <QueryMotion key={request} />}
      {!q && <SearchStart current={v} onTab={(key) => set({ v: key === 'all' ? '' : key, page: '' })} />}
      {!res && error && (
        <Empty
          alert
          title={t('search.failed.title')}
          art={
            <span className="search-failed-mark" aria-hidden="true">
              <Alert size={22} />
            </span>
          }
          action={
            <button type="button" className="btn primary" onClick={() => void reload()}>
              {t('common.retry')}
            </button>
          }
        >
          {error.status ? error.message : t('search.failed.body')}
        </Empty>
      )}
      {!res && q && !error && <ResultsSkeleton v={v} />}
      {res && (
        // Results in one column at a readable measure; beside it, where the screen has room, what
        // answers the query at a glance (the page it names, the written answer). On a narrow screen
        // that panel sits above the results.
        <div
          role="tabpanel"
          id="results-panel"
          aria-labelledby={`search-tab-${v}`}
          aria-busy={pending}
          className={`results-body${v === 'figures' ? ' is-figures' : ''}${loading ? ' is-stale' : ''}`}
        >
          <div className="results-top">
            {/* How long the search took is for whoever tunes it (the server's log), not for the reader. */}
            <div className="results-meta" role="status">
              {loading ? t('common.loading') : res.total === 0 && told ? t('search.total.told') : total}
            </div>
            {res.choices && <Narrowing choices={res.choices} params={params} set={set} />}
            {res.searched_for && (
              <p className="didyoumean">
                <Rich
                  text={t('search.retyped')}
                  vars={{ searched: res.searched_for, q }}
                  parts={{ b: (s) => <strong>{s}</strong> }}
                />
              </p>
            )}
            {res.did_you_mean && (
              <p className="didyoumean">
                <Rich
                  text={t('search.didYouMean')}
                  vars={{ term: res.did_you_mean }}
                  parts={{ a: (s) => <Link to={`/search?q=${encodeURIComponent(s)}`}>{s}</Link> }}
                />
              </p>
            )}
          </div>
          {v === 'figures' && (
            <div className="figure-grid results-main" inert={loading || undefined}>
              {(res.figures ?? []).map((f, i) => (
                <FigureTile key={f.segment_id} f={f} searchId={res.search_id} position={i + 1} sized />
              ))}
              {(res.figures ?? []).length === 0 && (
                <div className="figure-none">
                  <Empty
                    title={t('search.figures.none.title', { q })}
                    art={<KiwiMotion name="search" />}
                    action={
                      <div className="actions">
                        <Link className="btn small" to={tabHref('all')}>
                          {t('search.noneIn.all')}
                        </Link>
                      </div>
                    }
                  >
                    {t('search.figures.none.body')}
                  </Empty>
                </div>
              )}
            </div>
          )}
          <aside className="results-aside" inert={loading || undefined}>
            {top && (
              <KnowledgePanel
                top={top}
                hit={topHit}
                repeats={topFirst}
                onOpen={() => reportOpened(res.search_id, `article:${top.id}`, 1)}
              />
            )}
            {wantAnswer && <AnswerBox key={request} q={res.searched_for ?? q} narrowing={narrowing} />}
          </aside>
          {v !== 'figures' && (
            // biome-ignore lint/a11y/noStaticElementInteractions: up and down step through the results; the keys come up here from the result links inside
            <div className="results results-main" inert={loading || undefined} onKeyDown={stepThroughResults}>
              {/* The results are h3s: without the panel's h2 beside them (a guest, a phone) the outline would skip a level. */}
              <h2 className="sr-only">{t('search.list')}</h2>
              {res.people && <PeopleNamed of={res.people} q={q} />}
              {res.dates && <DatesNamed of={res.dates} q={q} />}
              {res.cases && <CasesNamed of={res.cases} />}
              {(res.places ?? []).map((p) => (
                <PlaceCard key={`${p.document_id ?? p.source} ${p.place}`} place={p} />
              ))}
              {res.situation?.kind === 'no_page' && res.hits.length > 0 && (
                <p className="results-note">
                  {t('search.noPage.note')} <RequestPage q={q} />
                </p>
              )}
              {modules ? (
                <>
                  {answering.slice(0, BEFORE_MODULES).map(result)}
                  {modules}
                  {answering.slice(BEFORE_MODULES).map((h, i) => result(h, i + BEFORE_MODULES))}
                </>
              ) : (
                answering.map(result)
              )}
              {weak.length > 0 && (
                <details className="results-weak">
                  <summary>
                    <Chevron size={14} />
                    {t('search.weak', { n: weak.length })}
                  </summary>
                  {weak.map((h, i) => result(h, i + answering.length))}
                </details>
              )}
              {v === 'community' && (res.threads ?? []).map((th) => <ThreadResult key={th.id} th={th} />)}
              {res.hits.length === 0 && !told && (v !== 'community' || (res.threads ?? []).length === 0) && (
                <NoResults
                  q={q}
                  v={v}
                  situation={res.situation}
                  onSources={() => set({ v: 'source', page: '' })}
                  tabHref={tabHref}
                />
              )}
              <Pager
                page={page}
                pages={pages}
                onPage={(n) => set({ page: n === 1 ? '' : String(n) })}
                label={t('search.pager')}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
