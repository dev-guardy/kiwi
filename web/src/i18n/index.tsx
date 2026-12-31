/**
 * Interface language.
 *
 * The deployment sets the interface language for everyone with DEFAULT_LOCALE.
 *
 * Text lives in `locales/<locale>/<area>.ts`, one flat object per area. The English object
 * of an area defines its keys; every other locale must supply exactly those keys, which the
 * compiler checks (see `Complete` below), so a string cannot be forgotten in one language.
 *
 *   const t = useT();
 *   t('office.title')
 *   t('docs.cited', { pages: 3, places: 12 })      // "{pages}" and "{places}" in the text
 *   t.n('docs.pages', count)                        // picks docs.pages_one / docs.pages_other
 *   <Rich text={t('wiki.missing')} parts={{ a: (s) => <Link to="/search">{s}</Link> }} />
 *                                                   // "<a>…</a>" in the text becomes the link
 *
 * A sentence is one key. Fragments are never glued together in code, because word order
 * differs between languages.
 *
 * This is the interface only. The language pages are written in is the deployment's
 * CONTENT_LANG, decided on the server.
 */
import { createContext, Fragment, type ReactNode, useContext, useEffect, useState } from 'react';
import type { en } from './locales/en';
import type { enWork } from './locales/en-work';
import { withParticle } from './particle';

export type Locale = 'en' | 'ko';
/** Every locale carries exactly the keys English has. */
export type ReaderWords = Record<keyof typeof en, string>;
export type WorkWords = Record<keyof typeof enWork, string>;
export type Key = keyof ReaderWords | keyof WorkWords;
type Words = Partial<Record<Key, string>>;

/**
 * A deployment shows one language, so a page fetches that language's words and not the
 * other's. The server names the file in the page it writes (`<link rel="modulepreload"
 * data-words>`, see vite.config.ts and the API's seo.ts), so it arrives beside the app's own
 * code rather than after it. main.tsx starts the app once they are here.
 *
 * More than half of the text belongs to the screens of those who keep the wiki. It is a file
 * of its own (`work`), fetched with the first of those screens (`loadWork`, routes.tsx), and
 * `scripts/check-words.mjs` holds the readers' pages to the other.
 */
const FILES: Record<Locale, { read: () => Promise<Words>; work: () => Promise<Words> }> = {
  en: {
    read: () => import('./locales/en').then((m) => m.en),
    work: () => import('./locales/en-work').then((m) => m.enWork),
  },
  ko: {
    read: () => import('./locales/ko').then((m) => m.ko),
    work: () => import('./locales/ko-work').then((m) => m.koWork),
  },
};
const LOCALES = Object.keys(FILES) as Locale[];
/** What has arrived of each language. The objects stay the same ones: a translator made early finds later words. */
const DICTIONARIES: Record<Locale, Words> = { en: {}, ko: {} };
const ASKED = new Map<() => Promise<Words>, Promise<void>>();
const HERE = new Set<() => Promise<Words>>();
/** Whether a screen that needs the second file has been opened: from then on a language is complete with both. */
let atWork = false;
const filesOf = (locale: Locale) => (atWork ? [FILES[locale].read, FILES[locale].work] : [FILES[locale].read]);
const complete = (locale: Locale): boolean => filesOf(locale).every((file) => HERE.has(file));

function fetchOnce(locale: Locale, file: () => Promise<Words>): Promise<void> {
  let asked = ASKED.get(file);
  if (!asked) {
    asked = file().then(
      (words) => {
        Object.assign(DICTIONARIES[locale], words);
        HERE.add(file);
      },
      (error: unknown) => {
        // A file that failed to arrive (the line dropped) is asked for again the next time.
        ASKED.delete(file);
        throw error;
      },
    );
    ASKED.set(file, asked);
  }
  return asked;
}

/** A locale's words, fetched once. */
export async function loadWords(locale: Locale): Promise<void> {
  await Promise.all(filesOf(locale).map((file) => fetchOnce(locale, file)));
}

/** The rest of the words, for a screen of those who keep the wiki: the screen's file, once they are here with it. */
export async function work<T>(screen: Promise<T>): Promise<T> {
  atWork = true;
  const [here] = await Promise.all([screen, loadWords(active)]);
  return here;
}

const isLocale = (v: unknown): v is Locale => v === 'en' || v === 'ko';
/** The locale whose words are here, preferring the one asked for. */
const loaded = (wanted: Locale): Locale | undefined => [wanted, ...LOCALES].find((l) => HERE.has(FILES[l].read));

/**
 * The locale on screen, for code that runs outside a component: formatters, and the
 * request helper that tells the server which language to answer in.
 */
let active: Locale = atStart();
export const activeLocale = (): Locale => active;

/**
 * Before anything is drawn, reads are already being asked for (routes.tsx `ahead`): they have
 * to be asked in the language the page will be shown in, or they are asked twice. That is
 * the deployment locale embedded in the page, confirmed by /api/me after startup.
 */
function atStart(): Locale {
  if (typeof document === 'undefined') return 'en';
  const root = document.documentElement;
  const locale = root.dataset.locale ?? (root.classList.contains('ssr-first') ? root.lang : undefined);
  return isLocale(locale) ? locale : 'en';
}

export type Vars = Record<string, string | number>;

/**
 * `{name}` is the value; `{name:을/를}` is the value and the Korean particle its ending takes. A mark that
 * closes a quotation goes between the two: `「{name:」을/를}`.
 */
const SLOT = /\{(\w+)(?::([」』”’]?)([^{}/]+)\/([^{}/]+))?\}/g;

function fill(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(SLOT, (whole, name: string, mark?: string, afterConsonant?: string, afterVowel?: string) => {
    if (!(name in vars)) return whole;
    const value = String(vars[name]);
    return afterConsonant && afterVowel ? withParticle(value + mark, afterConsonant, afterVowel) : value;
  });
}

export interface Translate {
  (key: Key, vars?: Vars): string;
  /** A count: uses `<key>_one` for exactly one where the language has it, `<key>_other` otherwise. `{n}` is the count. */
  n(key: string, count: number, vars?: Vars): string;
  locale: Locale;
}

/** One translator per locale, made once its words are here. */
const TRANSLATORS = new Map<Locale, Translate>();

/**
 * A key's text in every language, in the order en, ko (`undefined` for one not fetched): for
 * recognising a stock phrase that the server worded in its own language. A component that
 * relies on it calls `useEveryLocale()`, which fetches the other languages and draws again.
 */
export const inEveryLocale = (key: Key): (string | undefined)[] => LOCALES.map((l) => DICTIONARIES[l][key]);

/** Fetches every language's words (see `inEveryLocale`); the component is drawn again when they are here. */
export function useEveryLocale(): void {
  const [, drawAgain] = useState(0);
  useEffect(() => {
    if (LOCALES.every(complete)) return;
    let live = true;
    void Promise.all(LOCALES.map(loadWords)).then(() => live && drawAgain((n) => n + 1));
    return () => {
      live = false;
    };
  }, []);
}

/** The translator for the locale on screen, for code outside a component. Inside one, use `useT`. */
export const tNow = (): Translate => translator(active);

function build(locale: Locale): Translate {
  // Words not here yet (only before the app has started): the keys themselves, never a crash.
  const dict = DICTIONARIES[locale];
  const number = new Intl.NumberFormat(locale);
  const t = ((key: Key, vars?: Vars) => fill(dict[key] ?? key, vars)) as Translate;
  t.n = (key, count, vars) => {
    const one = `${key}_one` as Key;
    const other = `${key}_other` as Key;
    const text = (count === 1 ? dict[one] : undefined) ?? dict[other] ?? key;
    return fill(text, { n: number.format(count), ...vars });
  };
  t.locale = locale;
  return t;
}

function translator(locale: Locale): Translate {
  let t = TRANSLATORS.get(locale);
  if (!t) {
    t = build(locale);
    TRANSLATORS.set(locale, t);
  }
  return t;
}

const LocaleContext = createContext<Translate | null>(null);

export function LocaleProvider({ fallback, children }: { fallback?: string | null; children: ReactNode }) {
  const wanted = isLocale(fallback) ? fallback : atStart();
  const [, drawAgain] = useState(0);
  // The server's own language differs from the page's (a page written before a change of
  // DEFAULT_LOCALE): shown in the words already here until the others arrive.
  const locale = loaded(wanted) ?? wanted;
  useEffect(() => {
    if (complete(wanted)) return;
    let live = true;
    void loadWords(wanted).then(() => live && drawAgain((n) => n + 1));
    return () => {
      live = false;
    };
  }, [wanted]);
  active = locale;
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return <LocaleContext.Provider value={translator(locale)}>{children}</LocaleContext.Provider>;
}

export const useT = (): Translate => useContext(LocaleContext) ?? translator(active);

/**
 * A translated sentence with a link or emphasis inside it. The text marks the span as
 * `<name>…</name>` and `parts` says what each name becomes, so translators keep control
 * of word order and no sentence is assembled from fragments. Pass values that come from
 * people or documents as `vars` here, not to `t`: they are filled in after the marks are
 * read, so a title that happens to contain a mark stays text.
 */
export function Rich({
  text,
  vars,
  parts,
}: {
  text: string;
  vars?: Vars;
  parts: Record<string, (inner: string) => ReactNode>;
}) {
  const out: ReactNode[] = [];
  const tag = /<(\w+)>(.*?)<\/\1>/g;
  let at = 0;
  for (let m = tag.exec(text); m; m = tag.exec(text)) {
    if (m.index > at) out.push(fill(text.slice(at, m.index), vars));
    const render = parts[m[1]!];
    const inner = fill(m[2]!, vars);
    out.push(<Fragment key={m.index}>{render ? render(inner) : inner}</Fragment>);
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(fill(text.slice(at), vars));
  return <>{out}</>;
}
