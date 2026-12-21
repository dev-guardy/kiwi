/**
 * The app's own markup, written on the server.
 *
 * A page the server writes stays on screen until the app has drawn the same page and takes
 * over (web/src/handover.ts). An article is running text and is written as such. The home
 * page, the list of documents and a document are not: they have a shape (a centred name and
 * search box, a table, a rail beside the text). For those the server writes the elements the
 * app's components write, with their class names, and the app's style sheet lays both out,
 * so nothing moves when one replaces the other.
 *
 * Each function names the component it follows. The words are in i18n/<locale>/page.ts,
 * beside the keys of the web client they repeat. A change to a component's structure, or to
 * its words, is a change here.
 */

import type { Translate } from '../i18n/index.ts';
import { kindLabel } from '../ingest/kinds.ts';
import type { ContentStatus } from '../knowledge/status.ts';
import { esc } from '../util/html.ts';
import { normName, shownDots } from '../util/text.ts';
import type { PopularPage } from './popular.ts';
import type { WikiOverview } from './views.ts';
import type { WikiFront } from './wiki.ts';

/* ───────────────────────── icons (web/src/components/icons.tsx) ───────────────────────── */

/** Sized in rem like the text beside it: 16 is one rem. */
const icon = (size: number, shape: string): string =>
  `<svg width="${size / 16}rem" height="${size / 16}rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shape}</svg>`;

const SHAPES = {
  search: '<circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />',
  doc: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" />',
  book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" /><path d="M4 19V5M9 7h6" />',
  diff: '<path d="M8 3v12M5 12l3 3 3-3M16 21V9M13 12l3-3 3 3" />',
  tag: '<path d="M3 12V4h8l10 10-8 8z" /><circle cx="7.5" cy="8.5" r="1.2" />',
  feather: '<path d="M4 20h7M14.5 4.5l5 5L10 19l-6 1 1-6 9.5-9.5Z" /><path d="m12.5 6.5 5 5" />',
  chat: '<path d="M14.5 4.5h-9A2.5 2.5 0 0 0 3 7v5.5A2.5 2.5 0 0 0 5.5 15H7v3.5l3.5-3.5h4a2.5 2.5 0 0 0 2.5-2.5V7a2.5 2.5 0 0 0-2.5-2.5Z" /><path d="M17 9h1.5A2.5 2.5 0 0 1 21 11.5V16a2.5 2.5 0 0 1-2.5 2.5H17V21l-3-2.5" />',
  chevron: '<path d="m9 6 6 6-6 6" />',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />',
  sun: '<circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M19 5l-1.5 1.5M6.5 17.5 5 19" />',
  files:
    '<path d="M15 3H8a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V7z" /><path d="M15 3v4h4M3 8v11a2 2 0 0 0 2 2h9" />',
  clock: '<circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />',
  users:
    '<circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.8a3.5 3.5 0 0 1 0 6.4M18.5 14.6a6.5 6.5 0 0 1 3 5.4" />',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" />',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16" />',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18" />',
  pencil: '<path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m13.5 6.5 4 4" />',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 8v4l3 2" />',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />',
} as const;

/** `KiwiLogo` (web/src/components/brand.tsx): the bird and the word, `height` in pixels at the default text size. */
const KIWI_BIRD =
  'M156 641C109 620 78 570 78 510C78 367 237 277 364 368Q379 378 396 378C463 378 515 432 499 501Q494 520 500 537Q515 586 538 615Q537 653 542 695L513 626A9 9 0 1 0 508 628L536 694Q509 661 482 641Q471 601 435 559C424 545 410 555 382 537C335 511 344 593 274 632Q267 636 273 649L279 664Q280 668 289 668Q328 673 343 695H248Q256 677 255 671L247 650Q245 644 239 646Q218 651 192 650Q184 649 180 666Q178 671 185 672Q215 680 224 695H138L154 669Q166 644 156 641Z M410 492a30 30 0 1 0 60 0a30 30 0 1 0 -60 0Z';
const KIWI_WORD =
  'M610 657Q601 657 601 648V428Q601 419 610 419H662Q671 419 671 428V544L720 490Q725 484 733 484H795Q806 484 798 494L733 562L803 647Q811 657 799 657H734Q727 657 722 650L671 582V648Q671 657 662 657Z M908 484H961Q969 484 970 492L989 587L1014 492Q1016 484 1024 484H1066Q1074 484 1076 492L1101 587L1120 492Q1121 484 1129 484H1180Q1190 484 1187 495L1144 649Q1142 657 1134 657H1078Q1070 657 1068 649L1044 563L1020 649Q1018 657 1010 657H954Q946 657 944 649L901 495Q898 484 908 484Z';
export const kiwiLogo = (height: number): string =>
  `<svg class="kiwi-logo" width="${(height * 1207) / 385 / 16}rem" height="${height / 16}rem" viewBox="72 325 1207 385" fill="currentColor" aria-hidden="true">` +
  `<rect class="kiwi-line" x="533" y="686" width="185" height="18" rx="9"/><path fill-rule="evenodd" d="${KIWI_BIRD}"/><circle cx="448" cy="507" r="13.5"/>` +
  `<path d="${KIWI_WORD}"/><circle cx="850" cy="437" r="35"/><rect x="816" y="484" width="68" height="173" rx="9"/><circle cx="1238" cy="437" r="35"/><rect x="1204" y="484" width="68" height="173" rx="9"/></svg>`;

/** `KiwiMark` (web: components/brand.tsx): the bird alone, in a square, as the mark of what the AI wrote. */
export const kiwiMark = (size: number): string =>
  `<svg class="kiwi-logo kiwi-mark" width="${size / 16}rem" height="${size / 16}rem" viewBox="62 242 550 550" fill="currentColor" aria-hidden="true">` +
  `<rect class="kiwi-line" x="533" y="686" width="63" height="18" rx="9"/><path fill-rule="evenodd" d="${KIWI_BIRD}"/><circle cx="448" cy="507" r="13.5"/></svg>`;

/** `KindIcon`: the small mark that says what kind of thing a row is about. */
function kindIcon(kind: string): string {
  const [cls, shape] =
    kind === 'source'
      ? ['source', SHAPES.doc]
      : kind === 'changes'
        ? ['changes', SHAPES.diff]
        : kind === 'concept'
          ? ['concept', SHAPES.tag]
          : kind === 'post'
            ? ['post', SHAPES.feather]
            : kind === 'thread'
              ? ['thread', SHAPES.chat]
              : ['', SHAPES.book];
  return `<span class="kind-dot ${cls}">${icon(16, shape)}</span>`;
}

/* ───────────────────────── dates (web/src/util.ts) ───────────────────────── */

/** `fmtDate`: a calendar day, the way the interface language writes one. */
export function dayText(t: Translate, iso: string | null | undefined): string {
  if (!iso) return '';
  const day = iso.slice(0, 10);
  if (t.locale === 'ko') return day.replace(/-/g, '.');
  const [y, m, d] = day.split('-').map(Number);
  // A month is all some sources give: written as given (May 2026), never with a day added.
  if (y && m && !d)
    return new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
      Date.UTC(y, m - 1, 1),
    );
  if (!y || !m || !d) return day;
  // English dates are written day first (7 Dec 2026), as the app writes them.
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    Date.UTC(y, m - 1, d),
  );
}

/**
 * `fmtDateTime`: a day and the time of day, 24-hour. The time is the server's (its TZ); the app writes the reader's
 * own when it takes the page over.
 */
export function dayTimeText(t: Translate, at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dayText(t, localDay(at))} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/**
 * The day a moment falls on where the readers are (the server's zone, TZ), as "2026-12-16": the day the app shows it
 * on, in the reader's browser. Not the UTC day, which is the day before for the first nine hours of a Korean one.
 */
export function localDay(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** `relTime`: how long ago, down to the minute; a date once it is more than a week. */
export function agoText(t: Translate, at: Date, now = Date.now()): string {
  const s = (now - at.getTime()) / 1000;
  if (s < 60) return t('page.time.justNow');
  const rel = new Intl.RelativeTimeFormat(t.locale, { numeric: 'always' });
  if (s < 3600) return rel.format(-Math.floor(s / 60), 'minute');
  if (s < 86400) return rel.format(-Math.floor(s / 3600), 'hour');
  return dayText(t, localDay(at));
}

/* ───────────────────────── the frame (web/src/app.tsx, Shell) ───────────────────────── */

/**
 * `SearchBox`: a real form, so a search works before any script has run. The large one is
 * the home page's; the other sits in the bar on every other page.
 */
function searchForm(t: Translate, large: boolean, bar = false): string {
  // In the bar the box waits small, one word in it, as the app's does (web: components/SearchBox.tsx, `bar`).
  return (
    `<form class="searchbox ${large ? 'large' : ''}${bar ? ' in-bar' : ''}" role="search" action="/search" method="get"><div class="searchbox-field">` +
    `<input name="q" placeholder="${esc(t(bar ? 'page.searchbox.placeholder.short' : 'page.searchbox.placeholder'))}" aria-label="${esc(t('page.searchbox.label'))}" autocomplete="off" spellcheck="false" />` +
    `<span class="kbd">/</span><button class="search-go" type="submit" aria-label="${esc(t('page.searchbox.label'))}">${icon(large ? 22 : 20, SHAPES.search)}</button></div></form>`
  );
}

/** The places the bar leads to for everyone, with the address each is "on" for (app.tsx, Shell: an administrator's bar adds the drive). */
const NAV: Array<[href: string, shape: string, label: Parameters<Translate>[0]]> = [
  ['/wiki', SHAPES.book, 'page.wiki.title'],
  ['/blog', SHAPES.feather, 'page.blog.title'],
  ['/community', SHAPES.chat, 'page.community.title'],
  ['/recent', SHAPES.clock, 'page.recent.title'],
  ['/office', SHAPES.users, 'page.office.title'],
];

/**
 * Whether a page is in one of the places: under its address, and for the wiki also its pages, the names that lead to
 * them and its sources (/a/, /w/, /d/), as the app's bar has it (web/src/app.tsx, inWiki).
 */
const inPlace = (href: string, path: string): boolean =>
  path === href || path.startsWith(`${href}/`) || (href === '/wiki' && /^\/[awd]\//.test(path));

/**
 * The bar across the top: the logo and the places on the left, the search box in the middle (the home page has its
 * own, larger, and the logo large above it, so the bar keeps both places empty there), and on the right the reader's
 * own controls. Those are a guest's as the app draws them (the theme, the text size, signing in), so that the bar is
 * whole from the first paint; for someone signed in they are left to the app, which knows who it is (`guest` false).
 * `path` is the page being written.
 */
/**
 * Words joined by a middle dot kept on one line, as the app's KeepJoined (web/src/components/ui.tsx) keeps them: a
 * line that starts with the dot is avoided without anything invisible written beside it. Escapes the text.
 */
const JOINED = /((?<!\S)[^\s·・ㆍ]+(?:[·・ㆍ][^\s·・ㆍ]+)+(?!\S))/;
const JOINED_MAX = 10;
export const keepJoined = (text: string): string =>
  text
    .split(JOINED)
    .map((part, i) =>
      !(i % 2)
        ? // Between runs, a dot with spaces around it ("보안 · 신원조사") goes with the word before it (seo.ts, keepDots).
          esc(part).replace(/[^\s·・ㆍ]+ [·・ㆍ]/g, (unit) => `<span class="nb">${unit}</span>`)
        : part.length <= JOINED_MAX
          ? `<span class="nb">${esc(part)}</span>`
          : // A long run is left to break, after one of its dots, never before (seo.ts, keepDots).
            esc(part).replace(/[^\s·・ㆍ]+[·・ㆍ]/g, (unit) => `<span class="nb">${unit}</span>`),
    )
    .join('');

export function headerHtml(t: Translate, path: string, { guest = true }: { guest?: boolean } = {}): string {
  const home = path === '/';
  const links = NAV.map(
    ([href, shape, label]) =>
      `<a href="${href}"${inPlace(href, path) ? ' class="active" aria-current="page"' : ''}>${icon(16, shape)}<span class="t">${esc(t(label))}</span></a>`,
  ).join('');
  // The theme is the browser's to know (public/boot.js): both marks are written, and the style sheet shows the one for
  // the theme the page is in.
  const tools = guest
    ? `<button type="button" class="theme-switch" aria-label="${esc(t('page.tools.theme'))}" title="${esc(t('page.tools.theme'))}">${icon(16, SHAPES.moon).replace('<svg ', '<svg class="in-light" ')}${icon(16, SHAPES.sun).replace('<svg ', '<svg class="in-dark" ')}</button>` +
      `<div class="usermenu"><button type="button" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(t('page.tools.text'))}" title="${esc(t('page.tools.text'))}"><span class="type-icon" aria-hidden="true">Aa</span></button></div>` +
      `<button type="button" class="signin" title="${esc(t('page.tools.signInHint'))}">${esc(t('page.tools.signIn'))}</button>`
    : '';
  return (
    `<header class="header"${home ? ' data-home="true"' : ''}><div class="header-start"><a class="brand" href="/" aria-label="${esc(t('page.brand.home'))}"${home ? ' tabindex="-1" aria-hidden="true"' : ''}>${kiwiLogo(22)}</a>` +
    `<nav class="nav" aria-label="${esc(t('page.nav'))}">${links}</nav></div>` +
    `<div class="header-search">${home ? '' : searchForm(t, false, path !== '/search')}</div><div class="header-tools">${tools}</div></header>`
  );
}

/* ───────────────────────── the wiki's front page (web/src/pages/WikiHome.tsx) ───────────────────────── */

/** The kinds a source can be given (web/src/util.ts, DOC_TYPES), each with its word. */
const SOURCE_KINDS = [
  'regulation',
  'law',
  'guideline',
  'directive',
  'analyst report',
  'research paper',
  'report',
  'plan',
  'slide deck',
  'minutes',
  'manual',
  'training material',
  'contract',
  'notice',
  'form',
  'letter',
  'memo',
  'data table',
  'press release',
  'document',
  'other',
] as const;
export const sourceKindWord = (t: Translate, kind: string): string | null =>
  (SOURCE_KINDS as readonly string[]).includes(kind)
    ? t(`page.sourceKind.${kind.replace(/ /g, '_') as 'regulation'}`)
    : null;
/** What a page across sources is (web/src/util.ts, pageKindLabel). */
const PAGE_KINDS = [
  'outlook_over_time',
  'comparison',
  'concept_across_sources',
  'change_history',
  'findings_across_studies',
  'briefing',
  'explainer',
  'roundup',
] as const;
export const pageKindWord = (t: Translate, kind: string | null): string =>
  kind && (PAGE_KINDS as readonly string[]).includes(kind) ? t(`page.pageKind.${kind as 'roundup'}`) : '';

/** Groups shown at most before the rest go under "other" (WikiHome.tsx, GROUPS_SHOWN). */
const WIKI_GROUPS_SHOWN = 6;

/** The sources by the kind their reading gave them, the largest groups first, as WikiHome.tsx groups them. */
export function wikiGroups<S extends { kinds: string[] }>(sources: S[]): Array<[string, S[]]> {
  const by = new Map<string, S[]>();
  for (const s of sources) {
    const named = s.kinds[0] ?? 'document';
    const kind =
      (SOURCE_KINDS as readonly string[]).includes(named) && named !== 'document' && named !== 'other'
        ? named
        : 'other';
    by.set(kind, [...(by.get(kind) ?? []), s]);
  }
  const other = by.get('other') ?? [];
  by.delete('other');
  const sorted = [...by.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const room = other.length ? WIKI_GROUPS_SHOWN - 1 : WIKI_GROUPS_SHOWN;
  const named = sorted.length > room ? sorted.slice(0, room - (other.length ? 0 : 1)) : sorted;
  const rest = [...sorted.slice(named.length).flatMap(([, list]) => list), ...other];
  return rest.length ? [...named, ['other', rest]] : named;
}

export interface WikiFrontView {
  front: WikiFront;
  /** What changed lately, each page once (GET /api/events?show=changes&limit=8&distinct=1). */
  changes: Array<{
    subject_type: string;
    subject_id: string;
    title: string;
    name?: string | null;
    /** A post of the blog, at the blog's address rather than the wiki's. */
    post?: boolean;
    at: Date;
  }>;
  /** What is read most lately in the wiki (GET /api/popular?limit=8&of=wiki). */
  popular: PopularPage[];
  /** The kind of source the list is narrowed to (`?kind=`), as the address asks; one nobody has is the whole list. */
  kind?: string | null;
  articlePath: (id: string, title: string) => string;
  postPath: (id: string, title: string) => string;
}

/** `Time` (components/ui.tsx) as it reads relative to now. */
const timeAgo = (t: Translate, at: Date, cls?: string): string =>
  `<time datetime="${at.toISOString()}" title="${esc(dayTimeText(t, at))}"${cls ? ` class="${cls}"` : ''}>${esc(agoText(t, at))}</time>`;

/** Sources listed before the rest are asked for, and concepts beside them (WikiHome.tsx, ROWS_SHOWN, CONCEPTS_SHOWN). */
const WIKI_ROWS_SHOWN = 12;
const WIKI_CONCEPTS_SHOWN = 18;

/**
 * The wiki's front page in the app's own elements, for a guest: the same page the app draws once it has read the
 * same things (pages/WikiHome.tsx), so that it takes over in one frame with nothing moving, and the page is whole from
 * the first paint.
 */
export function wikiFrontHtml(t: Translate, view: WikiFrontView): string {
  const { front } = view;
  const num = new Intl.NumberFormat(t.locale);
  const groups = wikiGroups(front.sources);
  const kindWord = (k: string) => (k === 'other' ? t('page.wiki.front.other') : (sourceKindWord(t, k) ?? k));
  const groupKind = (s: { kinds: string[] }) => {
    const named = s.kinds[0] ?? 'document';
    return sourceKindWord(t, named) && named !== 'document' && named !== 'other' ? named : 'other';
  };
  const href = (id: string, title: string) => esc(encodeURI(view.articlePath(id, title)));
  const kind = groups.some(([k]) => k === view.kind) ? view.kind! : '';
  const list = kind ? (groups.find(([k]) => k === kind)?.[1] ?? []) : front.sources;
  const shown = kind ? list : list.slice(0, WIKI_ROWS_SHOWN);
  // The address an agent's card opens at: this page, as it is, with the agent named (web: agentLink.ts).
  const agentHref = (id: string) => esc(`/wiki?${new URLSearchParams({ ...(kind ? { kind } : {}), agent: id })}`);

  const head =
    `<header class="place-head"><div class="place-title"><h1>${esc(t('page.wiki.title'))}</h1><p class="place-sub">${esc(t('page.wiki.front.tagline'))}</p></div>` +
    `<dl class="stat-row" aria-label="${esc(t('page.wiki.front.counts', front.counts))}">` +
    `<div><dt>${esc(t('page.wiki.front.stat.sources'))}</dt><dd>${num.format(front.counts.sources)}</dd></div>` +
    `<div><dt>${esc(t('page.wiki.front.stat.pages'))}</dt><dd>${num.format(front.counts.pages)}</dd></div>` +
    `<div><dt>${esc(t('page.wiki.front.stat.concepts'))}</dt><dd>${num.format(front.counts.concepts)}</dd></div></dl></header>`;

  const across = front.across.length
    ? `<section class="across-cards" aria-labelledby="wiki-across"><h2 id="wiki-across" class="sr-only">${esc(t('page.wiki.front.across'))}</h2><ul>${front.across
        .map((p) => {
          const pageKind = pageKindWord(t, p.page_kind);
          return (
            `<li><a href="${href(p.id, p.title)}" class="across-card">` +
            (pageKind ? `<span class="across-card-kind">${esc(pageKind)}</span>` : '') +
            `<b>${keepJoined(p.title)}</b>` +
            (p.summary ? `<span class="across-card-dek">${esc(p.summary)}</span>` : '') +
            `<span class="across-card-foot"><span>${esc(t.n('page.wiki.front.acrossSources', p.sources))}</span>${timeAgo(t, p.updated_at)}</span></a></li>`
          );
        })
        .join('')}</ul></section>`
    : '';

  const kinds = (across: boolean) =>
    `<nav class="wiki-kinds${across ? ' across' : ''}" aria-label="${esc(t('page.wiki.front.kinds'))}">` +
    (across ? '' : `<h2 class="wiki-side-title">${esc(t('page.wiki.front.kinds'))}</h2>`) +
    `<ul>${[
      ['', t('page.wiki.front.all'), front.sources.length] as const,
      ...groups.map(([k, l]) => [k, kindWord(k), l.length] as const),
    ]
      .map(([k, label, n]) => {
        const on = k === kind;
        return `<li><a href="${k ? `/wiki?kind=${esc(encodeURIComponent(k))}` : '/wiki'}"${on ? ' class="on" aria-current="page"' : ''}><span class="wiki-kind-name">${esc(label)}</span><span class="wiki-kind-n">${num.format(n)}</span></a></li>`;
      })
      .join('')}</ul></nav>`;

  const rows = list.length
    ? `<ol class="wiki-rows">${shown
        .map((s) => {
          const what = [kindWord(groupKind(s)), s.issuer, s.rule_no].filter(Boolean).join(' · ');
          return (
            `<li class="wiki-row"><span class="wiki-row-kind">${esc(what)}</span><h3><a href="${href(s.id, s.title)}">${keepJoined(s.title)}</a></h3>` +
            (s.summary ? `<p class="wiki-row-dek">${esc(s.summary)}</p>` : '') +
            `<div class="wiki-row-meta">` +
            (s.editor
              ? `<a href="${agentHref(s.editor.id)}" class="wiki-row-by"><span class="avatar agent" aria-hidden="true" style="width: 1.25rem; height: 1.25rem;"></span><span>${esc(s.editor.name)}</span></a>`
              : '') +
            `${timeAgo(t, s.edited_at)}<span>${esc(t.n('page.wiki.front.pages', s.pages))}</span></div></li>`
          );
        })
        .join('')}</ol>`
    : `<p class="tile-empty">${esc(t('page.wiki.front.empty'))}</p>`;
  const sources =
    `<section class="wiki-list" aria-labelledby="wiki-sources"><h2 id="wiki-sources" class="wiki-list-title">${esc(kind ? kindWord(kind) : t('page.wiki.front.sources'))}<span class="wiki-list-n">${num.format(list.length)}</span></h2>${rows}</section>` +
    (shown.length < list.length
      ? `<div class="wiki-more"><button type="button" class="btn">${esc(t('page.wiki.front.showAll', { n: num.format(list.length) }))}</button></div>`
      : '');

  const concepts = front.concepts.length
    ? `<section class="wiki-side-box" aria-labelledby="wiki-concepts"><h2 id="wiki-concepts" class="wiki-side-title">${esc(t('page.wiki.front.concepts'))}</h2><ul class="tag-cloud">${front.concepts
        .slice(0, WIKI_CONCEPTS_SHOWN)
        .map((c) => `<li><a href="${href(c.id, c.title)}" class="tag-chip">${esc(c.title)}</a></li>`)
        .join('')}</ul></section>`
    : '';
  const popular =
    view.popular.length >= 3
      ? `<section class="wiki-side-box" aria-labelledby="wiki-popular"><h2 id="wiki-popular" class="wiki-side-title">${esc(t('page.wiki.front.popular'))}</h2><ol class="wiki-side-rows ranked">${view.popular
          .slice(0, 8)
          .map(
            (p) =>
              `<li><a href="${href(p.id, p.title)}" title="${esc(p.title)}"><span class="wiki-side-name">${esc(p.short_title)}${p.context && p.short_title.length < 24 ? `<span class="side-ctx"> · ${esc(p.context)}</span>` : ''}</span></a></li>`,
          )
          .join('')}</ol></section>`
      : '';
  const changes = view.changes.length
    ? `<section class="wiki-side-box" aria-labelledby="wiki-recent"><h2 id="wiki-recent" class="wiki-side-title">${esc(t('page.wiki.front.recent'))}<a href="/recent" class="wiki-side-more">${esc(t('page.wiki.front.seeAll'))}</a></h2><ul class="wiki-side-rows">${view.changes
        .slice(0, 8)
        .map(
          (e) =>
            `<li><a href="${e.subject_type === 'document' ? `/d/${esc(e.subject_id)}` : e.post ? esc(encodeURI(view.postPath(e.subject_id, e.title))) : href(e.subject_id, e.title)}"><span class="wiki-side-name">${esc(e.name ?? e.title)}</span>${timeAgo(t, e.at)}</a></li>`,
        )
        .join('')}</ul></section>`
    : '';
  return (
    `<div class="wiki-home">${head}${across}<div class="wiki-body"><div class="wiki-main">${kinds(true)}${sources}</div>` +
    `<aside class="wiki-side">${kinds(false)}${concepts}${popular}${changes}</aside></div></div>`
  );
}

/* ───────────────────────── the home page (web/src/pages/Home.tsx) ───────────────────────── */

/** One change, as the home page lists it. */
export interface HomeEvent {
  at: Date;
  kind: string;
  subject_type: string;
  subject_id: string;
  title: string;
  /** A section's own name and the source it is part of (views.ts recentEvents); null for other pages. */
  name?: string | null;
  parent?: string | null;
  /** Who issued the source the line is about. */
  issuer?: string | null;
  data: Record<string, unknown>;
  /** How many sources arrived together in this line (views.ts homeEvents). */
  batch?: number;
}

export interface HomeView {
  site: string;
  overview: WikiOverview;
  /** The pages read most lately; shown from `POPULAR_AT_LEAST` up. */
  popular: PopularPage[];
  events: HomeEvent[];
  /** The collections with sources the reader may read: with two or more, the row of tabs has the chooser (Home.tsx ScopeChooser). */
  collections?: Array<{ id: string; name: string }>;
  articlePath: (id: string, title: string) => string;
  /** The blog's newest posts and the community's liveliest threads, each with its address: the first two lists. */
  posts?: Array<{ path: string; title: string; meta: string; author: string | null; at: Date }>;
  threads?: Array<{ path: string; title: string; meta: string; comments: number; at: Date }>;
}

/** Fewer than this and "what people read" is two people's afternoon, not a pattern. The app's Home says the same. */
const POPULAR_AT_LEAST = 3;
/** Rows in each of the home page's lists (the app's Home shows as many). */
const HOME_ROWS = 6;

const WHAT: Record<string, Parameters<Translate>[0]> = {
  'document.added': 'page.what.document.added',
  'document.revised': 'page.what.document.revised',
  'document.version_added': 'page.what.document.version_added',
  'article.created': 'page.what.article.created',
  'article.updated': 'page.what.article.updated',
};

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** `ChangeRow`: what the line is about, who issued it, when. */
function eventRow(t: Translate, view: HomeView, e: HomeEvent): string {
  const isDoc = e.subject_type === 'document';
  const version = text(e.data.version_id);
  // Sources uploaded together are one line, leading to the list of what arrived.
  const batch = isDoc && (e.batch ?? 1) > 1 ? e.batch! - 1 : 0;
  const href = batch
    ? '/recent?show=documents'
    : isDoc
      ? e.kind === 'document.revised' && version
        ? `/d/${e.subject_id}/compare/${version}`
        : `/d/${e.subject_id}`
      : view.articlePath(e.subject_id, e.title);
  const what = WHAT[e.kind];
  const amended = e.kind === 'document.revised';
  // Never the stored title cut at a "/": source titles have slashes of their own (views.ts shortTitle).
  const where = batch ? t.n('page.home.batch', batch) : isDoc ? '' : (e.parent ?? '');
  const iso = e.at.toISOString();
  return [
    `<a class="row" href="${esc(encodeURI(href))}"${what ? ` title="${esc(t(what))}"` : ''}>`,
    kindIcon(amended ? 'changes' : isDoc ? 'source' : text(e.data.topic_kind) || 'section'),
    `<span class="main"><b>${esc(isDoc ? e.title : (e.name ?? e.title))}</b>${where ? `<span class="meta">${esc(where)}</span>` : ''}</span>`,
    `<span class="side">${e.issuer ? `<span class="who">${esc(e.issuer)}</span>` : ''}<time class="when" datetime="${esc(iso)}">${esc(agoText(t, e.at))}</time></span>`,
    `</a>`,
  ].join('');
}

/**
 * `HomePage`: the logo, the search box, and the first of the lists behind its tabs (the
 * latest changes, unless there are none). The tabs are the app's; until it has drawn the
 * page they show where the other lists are.
 */
export function homeHtml(t: Translate, view: HomeView): string {
  const { overview } = view;
  const popular = view.popular.length >= POPULAR_AT_LEAST ? view.popular.slice(0, HOME_ROWS) : [];
  const events = view.events.slice(0, HOME_ROWS);
  const concepts = overview.popular.slice(0, HOME_ROWS);
  const lists: Array<[name: string, label: string, rows: string]> = [];
  // What the bloggers wrote last, and what the community is talking over now, lead: the app's Home does the same.
  if (view.posts?.length)
    lists.push([
      'blog',
      t('page.blog.title'),
      view.posts
        .slice(0, HOME_ROWS)
        .map(
          (p) =>
            `<a class="row" href="${esc(encodeURI(p.path))}">${kindIcon('post')}<span class="main"><b>${esc(p.title)}</b>${p.meta ? `<span class="meta">${esc(p.meta)}</span>` : ''}</span><span class="side">${p.author ? `<span class="who">${esc(p.author)}</span>` : ''}<time class="when" datetime="${esc(p.at.toISOString())}">${esc(agoText(t, p.at))}</time></span></a>`,
        )
        .join(''),
    ]);
  if (view.threads?.length)
    lists.push([
      'community',
      t('page.community.title'),
      view.threads
        .slice(0, HOME_ROWS)
        .map(
          (x) =>
            `<a class="row" href="${esc(encodeURI(x.path))}">${kindIcon('thread')}<span class="main"><b>${esc(x.title)}</b><span class="meta">${esc(x.meta)}</span></span><span class="side"><span class="who">${esc(t('page.community.comments', { n: x.comments }))}</span><time class="when" datetime="${esc(x.at.toISOString())}">${esc(agoText(t, x.at))}</time></span></a>`,
        )
        .join(''),
    ]);
  if (events.length > 0)
    lists.push(['recent', t('page.home.recent'), events.map((e) => eventRow(t, view, e)).join('')]);
  if (popular.length > 0)
    lists.push([
      'popular',
      t('page.home.popular'),
      popular
        .map(
          (p, i) =>
            `<a class="row" href="${esc(encodeURI(view.articlePath(p.id, p.title)))}"><span class="rank" aria-hidden="true">${i + 1}</span><span class="main"><b>${esc(p.short_title)}</b></span>${p.context ? `<span class="side" title="${esc(p.context)}">${esc(p.context)}</span>` : ''}</a>`,
        )
        .join(''),
    ]);
  if (concepts.length > 0)
    lists.push([
      'concepts',
      t('page.home.concepts.tab'),
      concepts
        .map(
          (p) =>
            `<a class="row" href="${esc(encodeURI(view.articlePath(p.id, p.title)))}">${kindIcon('concept')}<span class="main"><b>${esc(p.title)}</b></span>${p.inlinks > 0 ? `<span class="side">${esc(t.n('page.home.concepts.links', p.inlinks))}</span>` : ''}</a>`,
        )
        .join(''),
    ]);
  // The app's chooser of where to look, in its place until the app takes the page over (Home.tsx ScopeChooser).
  const scope =
    (view.collections?.length ?? 0) > 1
      ? `<p class="home-scope"><label>${esc(t('page.home.scope'))}</label><select disabled aria-label="${esc(t('page.home.scope'))}"><option>${esc(t('page.home.scope.all'))}</option>${view.collections!.map((c) => `<option>${esc(c.name)}</option>`).join('')}</select></p>`
      : '';
  return [
    `<div class="home">`,
    // The logo drawn as the app draws it (pages/Home.tsx), the same size in the same place: the app's takes over unseen,
    // and its first motion starts from the logo as it stands.
    `<h1 class="home-logo">${kiwiLogo(66)}<span class="sr-only">${esc(view.site)}</span></h1>`,
    `<div class="home-search">${searchForm(t, true)}</div>`,
    scope,
    overview.documents === 0
      ? `<section class="home-first" aria-labelledby="home-first"><h2 id="home-first">${esc(t('page.home.empty.title'))}</h2><p>${esc(t('page.home.empty.body'))}</p><p class="home-first-ask">${esc(t('page.home.empty.ask'))}</p></section>`
      : // The office's place, as tall as the office will be, so that nothing moves when the app takes the page over;
        // what is new, for whoever reads the page without the app (an engine), in place of it.
        `<div class="home-office" aria-hidden="true"><div class="home-office-scene"></div></div>${
          lists.length
            ? `<noscript><section class="home-lists" aria-label="${esc(t('page.home.lists'))}">${lists
                .map(
                  ([name, label, rows]) =>
                    `<h2 id="home-${name}">${esc(label)}</h2><div class="home-list">${rows}</div>`,
                )
                .join('')}</section></noscript>`
            : ''
        }`,
    `</div>`,
  ].join('\n');
}

/* ───────────────────────── an article's head (web/src/pages/Article.tsx) ───────────────────────── */

/** What the head of an article needs: the fields of `loadArticle` (views.ts) it reads, for the reader it is written for. */
export interface ArticleHeadView {
  id: string;
  /** Its topic: the comments under the page are addressed by it (web: components/Comments.tsx). */
  topic_id?: string;
  kind: string;
  title: string;
  short_title: string;
  summary: string;
  body: string;
  page_kind: string | null;
  /** Its source, with the facts its head files it under: what kind, who issued it, when, its number. */
  document: {
    id: string;
    title: string;
    issuer?: string | null;
    issued?: string | null;
    rule_no?: string | null;
    kind?: string | null;
    doc_type?: string | null;
  } | null;
  overview: { id: string } | null;
  family: Array<{ id: string; kind: string }>;
  restricted: boolean;
  aliases: string[];
  /** What it is filed under besides its kind and source: each searched for when followed. */
  categories?: string[];
  /** Comments under it the reader may read. */
  comments?: number;
  see_also?: Array<{ id: string; title: string; short_title?: string }>;
  links: Record<string, { id: string; title: string } | undefined>;
  revision: {
    seq: number;
    created_at: Date;
    author_type: string;
    author_name: string | null;
    model: string | null;
    count: number;
  };
  content_revision: {
    seq: number;
    prev_seq: number | null;
    created_at: Date;
    note: string;
    change_kind: string;
    author_type: string;
    author_name: string | null;
  } | null;
  sources: Array<{ issued?: string | null; issuer?: string | null }>;
  segments: Array<{ id: string; document_id?: string; current?: boolean; text?: string }>;
  as_of: string | null;
  version_id?: string | null;
  /** A post: when it was first written, and its blogger, form and length (social/posts.ts, postFacts). */
  created_at?: Date;
  post?: { by: { id: string; name: string } | null; form: string | null; minutes: number } | null;
  /** How it stands against the sources in force (knowledge/status.ts), for the reader it is drawn for. */
  knowledge?: ContentStatus | null;
}

/**
 * A page's state as one item of its facts line, as the app draws it (web: components/knowledge.tsx, KnowledgeState):
 * a dot in its colour and its words. Nothing while its claims are unread.
 */
export function knowledgeHtml(t: Translate, s: ContentStatus | null | undefined): string {
  if (!s?.state) return '';
  const words =
    s.state === 'challenged'
      ? s.open > 0
        ? t.n('page.knowledge.challenged', s.open)
        : t.n('page.knowledge.unresolved', s.unresolved || 1)
      : s.state === 'scheduled'
        ? t('page.knowledge.scheduled', { date: dayText(t, s.from) })
        : t(`page.knowledge.${s.state}`);
  return `<button type="button" class="item knowledge-state" data-state="${s.state}" aria-haspopup="dialog"><span class="knowledge-dot" aria-hidden="true"></span><span>${esc(words)}</span></button>`;
}

/** A post's form in words (social/blog.ts, agents/params.ts POST_FORMS): a category of its blogger's blog. */
export const FORM_WORD: Record<string, Parameters<Translate>[0]> = {
  explainer: 'page.post.form.explainer',
  howto: 'page.post.form.howto',
  checklist: 'page.post.form.checklist',
  case: 'page.post.form.case',
  compare: 'page.post.form.compare',
  faq: 'page.post.form.faq',
  background: 'page.post.form.background',
};

/** The citations of a page this reader can follow, in the order they first appear (ArticleBody.tsx, citationOrder). */
function citedOf(a: Pick<ArticleHeadView, 'segments' | 'summary' | 'body'>): Set<string> {
  const readable = new Set(a.segments.map((s) => s.id));
  const cited = new Set<string>();
  for (const m of `${a.summary}\n${a.body}`.matchAll(/\[@([a-z0-9_]+)\]|\{\{원문:([a-z0-9_]+)\}\}/g)) {
    const id = (m[1] ?? m[2])!;
    if (readable.has(id)) cited.add(id);
  }
  return cited;
}

/** As of when a page is: its own date, else its newest source's. */
const asOfOf = (a: Pick<ArticleHeadView, 'as_of' | 'sources'>): string | null =>
  a.as_of ??
  a.sources
    .map((s) => s.issued)
    .filter((d): d is string => !!d)
    .sort()
    .pop() ??
  null;

/** A moment as the app's `Time` writes it: the words, with the date and time it is in full on hover. */
const timeHtml = (t: Translate, at: Date, text: string): string =>
  `<time datetime="${at.toISOString()}" title="${esc(dayTimeText(t, at))}">${esc(text)}</time>`;

/**
 * A post's head as the app sets one (web: pages/Article.tsx, the blog's style): the blog and the post's form above the
 * title, the title and the line under it (`dek`, set by the caller with its citations), who wrote it, when and how long
 * it reads with the way to copy its address, then the quiet line of what it cites and its history.
 */
export function postHeadHtml(t: Translate, a: ArticleHeadView, dek: string): string {
  const post = a.post ?? null;
  const form = post?.form && FORM_WORD[post.form] ? t(FORM_WORD[post.form]!) : '';
  const by = post?.by ?? null;
  const content = a.content_revision ?? { seq: a.revision.seq, created_at: a.revision.created_at };
  const cited = citedOf(a).size;
  const asOf = asOfOf(a);
  const crumb = `<div class="crumb">${kindIcon('post')}<a href="/blog">${esc(t('page.blog.title'))}</a>${
    form
      ? `<span aria-hidden="true">·</span><a href="/blog?${by ? `by=${esc(encodeURIComponent(by.id))}&amp;` : ''}form=${esc(encodeURIComponent(post!.form!))}">${esc(form)}</a>`
      : ''
  }</div>`;
  const edited =
    content.seq > 1
      ? ` · ${esc(t('page.article.updated', { when: '\u0000' })).replace('\u0000', () => timeHtml(t, content.created_at, agoText(t, content.created_at)))}`
      : '';
  const written = a.created_at ?? content.created_at;
  const byline = by
    ? `<div class="post-byline"><a class="post-byline-who" href="/blog?by=${esc(encodeURIComponent(by.id))}">` +
      `<span class="avatar agent" aria-hidden="true" style="width: 2.25rem; height: 2.25rem;"></span>` +
      `<span><b>${esc(by.name)} <span class="ai-mark">AI</span></b><small>${timeHtml(t, written, dayText(t, localDay(written)))} · ${esc(t('page.post.minutes', { n: post?.minutes || 1 }))}${edited}</small></span></a>` +
      `<button type="button" class="btn ghost copy-link small">${icon(14, SHAPES.link)}<span>${esc(t('page.post.copy'))}</span></button><span class="sr-only" role="status"></span></div>`
    : '';
  const writer =
    a.revision.author_type === 'user'
      ? `<span class="item">${icon(14, SHAPES.pencil)} ${esc(t('page.article.byPerson', { name: a.revision.author_name ?? t('page.article.anEditor') }))}</span>`
      : `<span class="item writer" title="${esc(a.revision.model ?? '')}"><span class="writer-mark" aria-hidden="true">${kiwiMark(18)}</span>${esc(a.revision.author_name ?? t('page.article.byAI'))}</span>`;
  const facts = [
    writer,
    // Two facts when the page draws on more than one source, each with the row's own dot before it.
    `<span class="item">${esc(t.n('page.article.cited', cited))}</span>`,
    a.sources.length > 1 ? `<span class="item">${esc(t.n('page.article.sources', a.sources.length))}</span>` : '',
    asOf ? `<span class="item">${esc(t('page.asOf', { date: dayText(t, asOf) }))}</span>` : '',
    // When it was written and changed is in the byline above (web: pages/Article.tsx).
    knowledgeHtml(t, a.knowledge),
  ].join('');
  const history = `<a class="btn ghost small" href="/a/${esc(a.id)}/history">${icon(14, SHAPES.history)} ${esc(a.revision.count > 1 ? t('page.article.historyCount', { n: a.revision.count }) : t('page.article.history'))}</a>`;
  return [
    `<header class="article-head">`,
    crumb,
    `<h1>${keepJoined(a.short_title)}</h1>`,
    dek ? `<p class="dek">${dek}</p>` : '',
    byline,
    `<div class="byline quiet"><span class="facts">${facts}</span><span class="actions">${history}</span></div>`,
    `</header>`,
  ].join('');
}

const ARTICLE_KIND: Record<string, Parameters<Translate>[0]> = {
  doc: 'page.article.kind.doc',
  section: 'page.article.kind.section',
  concept: 'page.article.kind.concept',
  changes: 'page.article.kind.changes',
  synthesis: 'page.article.kind.synthesis',
};
/** What kind of page of the wiki this is, in the app's words (web: kind.*); empty for a kind with none. */
export const articleKindWord = (t: Translate, kind: string): string =>
  ARTICLE_KIND[kind] ? t(ARTICLE_KIND[kind]!) : '';
const PAGE_KIND: Record<string, Parameters<Translate>[0]> = {
  outlook_over_time: 'page.article.pageKind.outlook_over_time',
  comparison: 'page.article.pageKind.comparison',
  concept_across_sources: 'page.article.pageKind.concept_across_sources',
  change_history: 'page.article.pageKind.change_history',
  findings_across_studies: 'page.article.pageKind.findings_across_studies',
  briefing: 'page.article.pageKind.briefing',
  explainer: 'page.article.pageKind.explainer',
  roundup: 'page.article.pageKind.roundup',
};
/** A writer's note that only says the page was written again (web/src/pages/revisions.ts, noteBesides). */
const BARE_NOTES = new Set(['다시 작성', 'Rewritten']);

/**
 * The head of an article as the app draws it: what kind of page, the source it belongs to, the
 * title, its other names, the line of facts (who wrote it, how many citations, as of when, when
 * it last changed) with its buttons, and the short account of the last change. The text below
 * starts where the app's does, so taking the page over moves nothing. The banners the app adds
 * for a signed-in reader or a page being rewritten are left to the app.
 */
/**
 * About how wide a title is set, in ems of its own size (web: pages/Article.tsx, titleEms): the title row lets one that
 * will not sit beside the page's tools take the whole line, as the app does, so the tools are where the app puts them.
 */
export function titleEms(title: string): number {
  let em = 0;
  for (const ch of title) em += /[ᄀ-ᇿ㄰-㆏가-힣一-鿿]/.test(ch) ? 0.95 : /\s/.test(ch) ? 0.28 : 0.56;
  return Math.ceil(em);
}

/**
 * Whose views a page across sources weighs and from when (web: pages/Article.tsx, voicesOf): the issuers of its sources,
 * oldest to newest. Empty when no source names one.
 */
function voicesOf(t: Translate, sources: ArticleHeadView['sources']): string {
  const issuers = [...new Set(sources.map((s) => s.issuer?.trim()).filter((x): x is string => !!x))];
  if (issuers.length === 0) return '';
  const who =
    issuers.length > 4
      ? t('page.article.voicesMore', { names: issuers.slice(0, 3).join(', '), n: issuers.length - 3 })
      : issuers.join(', ');
  const dates = sources
    .map((s) => s.issued)
    .filter((d): d is string => !!d)
    .sort();
  if (dates.length === 0) return t('page.article.voicesUndated', { who });
  const [from, to] = [dates[0]!, dates[dates.length - 1]!];
  return from === to
    ? t('page.article.voicesOn', { who, date: dayText(t, from) })
    : t('page.article.voices', { who, from: dayText(t, from), to: dayText(t, to) });
}

/**
 * The box of a source's facts beside its overview, as the app draws it (web: components/SourcePanel.tsx,
 * SourceInfobox): its kind, issuer, number, date, as-of day and a way into the file. The file's format and length
 * come with the app; the box has as many lines either way, so nothing under it moves.
 */
export function infoboxHtml(
  t: Translate,
  doc: NonNullable<ArticleHeadView['document']>,
  asOf: string | null | undefined,
): string {
  const kindCode = doc.kind ?? doc.doc_type ?? '';
  const kind = kindCode
    ? (sourceKindWord(
        t,
        kindCode
          .trim()
          .toLowerCase()
          .replace(/[\s_]+/g, ' '),
      ) ?? kindCode)
    : '';
  const row = (label: string, value: string) => `<tr><th scope="row">${esc(label)}</th><td>${value}</td></tr>`;
  return `<div class="infobox"><table><caption>${esc(shownDots(doc.title))}</caption><tbody>${[
    kind ? row(t('page.box.kind'), esc(kind)) : '',
    doc.issuer ? row(t('page.box.issuer'), esc(doc.issuer)) : '',
    doc.rule_no ? row(t('page.box.number'), esc(doc.rule_no)) : '',
    doc.issued ? row(t('page.box.issued'), esc(dayText(t, doc.issued))) : '',
    asOf ? row(t('page.box.asOf'), esc(dayText(t, asOf))) : '',
    row(
      t('page.box.file'),
      `<a href="/d/${esc(doc.id)}" class="infobox-file">${esc(t('page.box.open'))}${icon(13, SHAPES.external)}</a>`,
    ),
  ].join('')}</tbody></table></div>`;
}

export function articleHeadHtml(
  t: Translate,
  a: ArticleHeadView,
  articlePath: (id: string, title: string) => string,
): string {
  const parentId = a.overview?.id ?? a.family.find((f) => f.kind === 'doc')?.id ?? null;
  const pageKind = a.page_kind && PAGE_KIND[a.page_kind] ? t(PAGE_KIND[a.page_kind]!) : '';
  // Other names: never the page's own title; a name that is another page's title leads there.
  const own = new Set([normName(a.title), normName(a.short_title)]);
  const aliases = a.aliases.filter((n) => !own.has(normName(n))).slice(0, 8);
  const names = (items: string[]) => items.join(' · ');
  const aka = aliases.length
    ? `<div class="aka">${esc(t('page.article.aka', { names: '\u0000' })).replace(
        '\u0000',
        names(
          aliases.map((n) => {
            const page = a.links[normName(n)];
            return page && page.id !== a.id
              ? `<span><a href="${esc(encodeURI(articlePath(page.id, page.title)))}">${esc(n)}</a></span>`
              : `<span>${esc(n)}</span>`;
          }),
        ),
      )}</div>`
    : '';
  const seeAlso = a.see_also?.length
    ? `<div class="aka">${esc(t('page.article.seeAlso', { names: '\u0000' })).replace(
        '\u0000',
        names(
          a.see_also.map(
            (p) =>
              `<span><a href="${esc(encodeURI(articlePath(p.id, p.title)))}">${esc(p.short_title ?? p.title)}</a></span>`,
          ),
        ),
      )}</div>`
    : '';
  const cited = citedOf(a);
  const asOf = asOfOf(a);
  const content = a.content_revision ?? {
    ...a.revision,
    prev_seq: a.revision.seq > 1 ? a.revision.seq - 1 : null,
    change_kind: '',
    note: '',
  };
  const voices = a.kind === 'synthesis' ? voicesOf(t, a.sources) : '';
  const facts = [
    a.revision.author_type === 'user'
      ? `<span class="item">${icon(14, SHAPES.pencil)} ${esc(t('page.article.byPerson', { name: a.revision.author_name ?? t('page.article.anEditor') }))}</span>`
      : `<span class="item"${a.revision.model ? ` title="${esc(a.revision.model)}"` : ''}>${icon(14, SHAPES.spark)} ${esc(t('page.article.byAI'))}</span>`,
    `<span class="item">${esc(t.n('page.article.cited', cited.size))}</span>`,
    a.sources.length > 1 ? `<span class="item">${esc(t.n('page.article.sources', a.sources.length))}</span>` : '',
    voices
      ? `<span class="item">${esc(voices)}</span>`
      : asOf
        ? `<span class="item">${esc(t('page.asOf', { date: dayText(t, asOf) }))}</span>`
        : '',
    knowledgeHtml(t, a.knowledge),
  ].join('');
  const raw = (content.note ?? '').trim();
  const note = content.seq > 1 && content.change_kind !== 'create' && raw && !BARE_NOTES.has(raw) ? raw : '';
  const change = note
    ? `<p class="change-line"><span>${esc(content.author_type === 'user' ? t('page.article.change.byPerson', { name: content.author_name ?? t('page.article.anEditor'), note }) : t('page.article.change', { note }))}</span>${
        content.prev_seq !== null
          ? `<a href="/a/${esc(a.id)}/diff?from=${content.prev_seq}&amp;to=${content.seq}">${icon(14, SHAPES.diff)} ${esc(t('page.article.compare'))}</a>`
          : ''
      }</p>`
    : '';
  // The head as the app sets a page of the wiki (web: pages/Article.tsx WikiHead): the title with its tools beside it,
  // who wrote it and from what with when it last changed, and what it is filed under. A post keeps its own head.
  const tools = [
    `<a class="wiki-tool" href="/a/${esc(a.id)}/history">${icon(15, SHAPES.history)}<span class="t">${esc(t('page.article.history'))}</span>${a.revision.count > 1 ? `<span class="n">${a.revision.count}</span>` : ''}</a>`,
    a.topic_id
      ? `<a class="wiki-tool" href="#comments-${esc(a.topic_id)}">${icon(15, SHAPES.chat)}<span class="t">${esc(t('page.article.comments'))}</span>${a.comments ? `<span class="n">${a.comments}</span>` : ''}</a>`
      : '',
    cited.size > 0
      ? `<a class="wiki-tool sources" href="#footnotes">${icon(15, SHAPES.book)}<span class="t">${esc(t('page.article.citations'))}</span><span class="n">${cited.size}</span></a>`
      : '',
    a.document
      ? `<a class="wiki-tool" href="/d/${esc(a.document.id)}">${icon(15, SHAPES.doc)}<span class="t">${esc(t('page.article.source'))}</span></a>`
      : '',
    a.kind === 'changes' && a.document && a.version_id
      ? `<a class="wiki-tool" href="/d/${esc(a.document.id)}/compare/${esc(a.version_id)}">${icon(15, SHAPES.diff)}<span class="t">${esc(t('page.article.compareVersions'))}</span></a>`
      : '',
  ].join('');
  const stamp = esc(t('page.article.stamp', { when: '\u0000' })).replace(
    '\u0000',
    `<time datetime="${content.created_at.toISOString()}">${esc(dayTimeText(t, content.created_at))}</time>`,
  );
  // The source's facts as the app files a page under it: its kind, who issued it, when, its number.
  const d = a.document;
  const kindWord = d?.kind ?? d?.doc_type;
  const docFacts = d
    ? [kindWord ? kindLabel(kindWord, t) : '', d.issuer, d.issued ? dayText(t, d.issued) : '', d.rule_no]
        .filter(Boolean)
        .join(' · ')
    : '';
  const filed = [
    `<span class="classify-item classify-kind">${kindIcon(a.kind)}${ARTICLE_KIND[a.kind] ? esc(t(ARTICLE_KIND[a.kind]!)) : ''}${pageKind ? `<span class="classify-quiet"> · ${esc(pageKind)}</span>` : ''}</span>`,
    a.document && a.kind !== 'doc'
      ? `<span class="classify-item"><a href="${esc(parentId ? encodeURI(articlePath(parentId, a.document.title)) : `/d/${a.document.id}`)}">${esc(shownDots(a.document.title))}</a>${docFacts ? `<span class="classify-quiet">${esc(docFacts)}</span>` : ''}</span>`
      : '',
    a.restricted
      ? `<span class="classify-item">${icon(12, SHAPES.lock)} ${esc(t('page.article.restricted'))}</span>`
      : '',
    ...(a.categories ?? []).map(
      (c) => `<a class="classify-item" href="/search?q=${esc(encodeURIComponent(c))}">${esc(c)}</a>`,
    ),
  ].join('');
  return [
    `<header class="article-head">`,
    `<div class="wiki-title" style="--title-em: ${titleEms(a.short_title)};"><h1>${keepJoined(a.short_title)}</h1><nav class="wiki-tools" aria-label="${esc(t('page.article.tools'))}">${tools}</nav></div>`,
    aka,
    `<div class="wiki-meta"><span class="wiki-facts">${facts}</span><span class="wiki-stamp">${stamp}</span></div>`,
    `<p class="classify"><span class="classify-label">${esc(t('page.article.classify'))}</span><span class="classify-list">${filed}</span></p>`,
    seeAlso ? seeAlso.replace('<div class="aka">', '<p class="wiki-related">').replace(/<\/div>$/, '</p>') : '',
    change,
    `</header>`,
  ].join('');
}

/* ───────────────────────── a source (web/src/pages/Document.tsx, DocumentPage) ───────────────────────── */

export interface DocumentFrame {
  id: string;
  title: string;
  /** The folders of its collection down to where it lies (pages/drive). */
  folder_path?: Array<{ id: string; name: string }>;
  doc_type?: string | null;
  issuer: string | null;
  rule_no: string | null;
  collection: string;
  collection_id?: string;
  readers?: { name: string | null; everyone: boolean };
  restricted: boolean;
  current_version_id: string | null;
  shown_version_id: string | null;
  versions: Array<{
    id: string;
    version_seq: number | null;
    issued: string | null;
    filename: string;
    format?: string;
    bytes?: string | number | null;
    intake?: { filename?: string } | null;
  }>;
  /** Who the source is (ingest/identity.ts): the title read and set, the file it came as, its kinds. */
  identity?: {
    title: { printed: string | null; uncertain: boolean; by: 'source' | 'person' | null };
    filename: string | null;
    kinds: { value: string[] | null };
  } | null;
  /** Its dates, each by its own name (ingest/timeline.ts). */
  times?: { issued: string | null; effective: string | null; as_of: string | null } | null;
  /** The pages written from it. */
  articles: Array<{ id: string; title: string; short_title: string; kind: string }>;
  articlePath: (id: string, title: string) => string;
  /** The view the address names (?view=); the extracted text when none. */
  view?: string;
}

/** `VIEWS` (web/src/pages/Document.tsx): each view of a source at an address of its own. */
const DOC_VIEWS: Array<[id: string, label: Parameters<Translate>[0]]> = [
  ['original', 'page.doc.view.original'],
  ['text', 'page.doc.view.text'],
  ['structure', 'page.doc.view.structure'],
  ['used', 'page.doc.view.used'],
  ['versions', 'page.doc.view.versions'],
  ['processing', 'page.doc.view.processing'],
];

/**
 * `DocumentPage`, as far as it frames the page: what kind of source it is, its title, who
 * issued it and its dates by name, its collection and readers, the title printed in it and the
 * file it came as, the original to download, and the views of it. What a view shows is drawn
 * by the app under what is written here.
 */
export function documentHtml(t: Translate, doc: DocumentFrame): string {
  // Where it lies in the drive, as the app says it: its collection, then the folders down to it (pages/drive).
  const where = doc.collection_id
    ? `<span class="doc-where"><span aria-hidden="true">›</span><a href="/docs?collection=${esc(encodeURIComponent(doc.collection_id))}">${esc(doc.collection)}</a>${(
        doc.folder_path ?? []
      )
        .map(
          (f) =>
            `<span><span aria-hidden="true">›</span><a href="/docs?collection=${esc(encodeURIComponent(doc.collection_id!))}&amp;folder=${esc(encodeURIComponent(f.id))}">${esc(f.name)}</a></span>`,
        )
        .join('')}</span>`
    : '';
  const shown = doc.versions.find((v) => v.id === doc.shown_version_id);
  const isCurrent = doc.shown_version_id === doc.current_version_id;
  const overview = doc.articles.find((a) => a.kind === 'doc');
  const kindWord = doc.identity?.kinds.value?.[0] ?? doc.doc_type;
  const kind = kindWord ? kindLabel(kindWord, t) : '';
  const printed =
    doc.identity?.title.printed && doc.identity.title.printed !== doc.title ? doc.identity.title.printed : null;
  const filename = doc.identity?.filename ?? shown?.intake?.filename ?? shown?.filename;
  const readers = doc.readers ? (doc.readers.everyone ? t('page.doc.fact.everyone') : doc.readers.name) : null;
  const fact = (label: string, value: string, cls = '', ddCls = '') =>
    `<div${cls ? ` class="${cls}"` : ''}><dt>${esc(label)}</dt><dd${ddCls ? ` class="${ddCls}"` : ''}>${value}</dd></div>`;
  const dates: Array<[Parameters<Translate>[0], string | null | undefined]> = [
    ['page.doc.date.as_of', doc.times?.as_of],
    ['page.doc.date.effective', doc.times?.effective],
    ['page.doc.date.issued', doc.times?.issued ?? shown?.issued],
  ];
  const collection = doc.collection_id
    ? `<a href="/docs?collection=${esc(encodeURIComponent(doc.collection_id))}">${esc(doc.collection)}</a>`
    : esc(doc.collection);
  const facts = [
    doc.issuer ? fact(t('page.doc.fact.issuer'), esc(doc.issuer)) : '',
    ...dates.map(([label, value]) => (value ? fact(t(label), esc(dayText(t, value) || value)) : '')),
    fact(t('page.doc.fact.collection'), collection),
    readers ? fact(t('page.doc.fact.readers'), esc(readers)) : '',
    printed ? fact(t('page.doc.fact.printed'), esc(printed), 'wide') : '',
    filename ? fact(t('page.doc.fact.filename'), esc(filename), 'wide', 'doc-break') : '',
  ].join('');
  // The buttons are written here too, so that the line is as tall before the app takes the page over as after.
  const actions = [
    shown?.format
      ? `<a class="btn small" href="/api/versions/${esc(shown.id)}/file" target="_blank" rel="noreferrer">${icon(13, SHAPES.download)} ${esc(t('page.doc.original', { format: shown.format.toUpperCase(), size: bytesText(t, Number(shown.bytes ?? 0)) }))}</a>`
      : '',
    isCurrent && overview
      ? `<a class="btn small" href="${esc(encodeURI(doc.articlePath(overview.id, overview.title)))}">${esc(t('page.doc.overview'))}</a>`
      : '',
  ].join('');
  const notCurrent = esc(t('page.doc.notCurrent')).replace(
    /&lt;a&gt;(.*?)&lt;\/a&gt;/,
    `<a href="/d/${esc(doc.id)}">$1</a>`,
  );
  const view = DOC_VIEWS.some(([id]) => id === doc.view) ? doc.view : 'text';
  const tabs = DOC_VIEWS.map(([id, label]) => {
    const q = new URLSearchParams();
    if (!isCurrent && doc.shown_version_id) q.set('version', doc.shown_version_id);
    if (id !== 'text') q.set('view', id);
    const on = id === view;
    return `<a href="/d/${esc(doc.id)}${q.size ? `?${esc(q.toString())}` : ''}"${on ? ' class="active" aria-current="page"' : ''}>${esc(t(label))}</a>`;
  }).join('');
  return [
    `<div class="page wide doc-page">`,
    `<header class="doc-head">`,
    `<div class="crumb">${kindIcon('source')} ${esc(t('page.kind.source'))}${where}${kind ? `<span class="doc-kind">${esc(kind)}</span>` : ''}${doc.restricted ? `<span class="chip">${icon(11, SHAPES.lock)} ${esc(t('page.doc.restricted'))}</span>` : ''}</div>`,
    `<h1>${esc(doc.title)}</h1>`,
    doc.identity?.title.uncertain && doc.identity.title.by !== 'person'
      ? `<p class="doc-title-line"><span class="chip warn">${esc(t('page.docs.titleUncertain'))}</span></p>`
      : '',
    `<dl class="doc-facts">${facts}</dl>`,
    actions ? `<div class="doc-actions">${actions}</div>` : '',
    isCurrent ? '' : `<div class="banner"><span>${notCurrent}</span></div>`,
    `</header>`,
    `<nav class="tabs doc-tabs" aria-label="${esc(t('page.doc.views'))}">${tabs}</nav>`,
    `</div>`,
  ].join('\n');
}

/** `fmtBytes`. */
function bytesText(t: Translate, n: number): string {
  const number = (v: number, digits = 0) =>
    new Intl.NumberFormat(t.locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);
  if (n < 1024) return `${number(n)} B`;
  if (n < 1024 * 1024) return `${number(Math.round(n / 1024))} KB`;
  return `${number(n / 1024 / 1024, 1)} MB`;
}

/* ───────────────────────── an address with no page (web/src/pages/NotFound.tsx) ───────────────────────── */

/**
 * `NotFoundPage`: what was asked for, a search, and the ways on. For the body of a 404 answer
 * (server/src/api/seo.ts, `missing`), so that it says the same before any script has run.
 */
export function notFoundHtml(t: Translate, path: string): string {
  let asked = path;
  try {
    asked = decodeURIComponent(path);
  } catch {
    /* not a well-formed address: shown as typed */
  }
  if (asked.length > 80) asked = `${asked.slice(0, 80)}…`;
  // The address goes in after the line's own <b> is made markup: what was typed stays text.
  const body = esc(t('page.notFound.body', { path: '\u0000' }))
    .replace(/&lt;(\/?)b&gt;/g, '<$1b>')
    .replace('\u0000', () => esc(asked));
  return [
    `<div class="page page-narrow not-found">`,
    `<h1>${esc(t('page.notFound.heading'))}</h1>`,
    `<p class="sub">${body}</p>`,
    `<div class="not-found-search"><span>${esc(t('page.notFound.search'))}</span>${searchForm(t, true)}</div>`,
    `<nav class="not-found-links" aria-label="${esc(t('page.nav'))}"><a href="/docs">${esc(t('page.notFound.docs'))}</a><a href="/recent">${esc(t('page.notFound.recent'))}</a><a href="/">${esc(t('page.notFound.home'))}</a></nav>`,
    `</div>`,
  ].join('\n');
}
