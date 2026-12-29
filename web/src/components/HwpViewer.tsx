/**
 * An HWP or HWPX file as it was laid out, drawn page by page by the server (server: view/pages.ts) and shown in
 * the frame every original is shown in (PageFrame.tsx): the same bar, zoom, finding and place asked for as a PDF.
 *
 * A page comes as a drawing (SVG, its letters in the faces the file names) with the runs of its text and where
 * each letter of them stands. The drawing is put in the page as it is (made safe again here: it comes from an
 * uploaded file); it is vector, so zooming only resizes it. Over it lies the text, transparent, each run fitted
 * to its width, so words can be selected and copied as in any document; the passage asked for and the words
 * searched for are shaded from the letters' own places, exactly where they are printed.
 *
 * A face the file names is used where the reader's computer has it (함초롬바탕, 휴먼명조, 맑은 고딕…); where it
 * has none of a face's kind, the app's own Korean faces stand in: Nanum Myeongjo for the serif faces, Pretendard
 * for the others. Pages are fetched as they come near, and let go when they are far.
 */
import '@fontsource/nanum-myeongjo/400.css';
import '@fontsource/nanum-myeongjo/700.css';
import { Fragment, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../i18n';
import { coveredRuns } from '../shading';
import { at } from '../space';
import { type Loading, PageFrame, type PageMark, type PageProps, type PageSource } from './PageFrame';

/** A run of a page's text: its letters, where it stands, its size, and where each letter starts within it. */
type Run = [text: string, x: number, y: number, w: number, h: number, size: number, chars: number[]];
interface Drawn {
  svg: string;
  fonts: Record<string, string[]>;
  runs: Run[];
}
interface Manifest {
  format: string;
  pages: [number, number][];
}

const pagesOf = (id: string) => at(`/api/versions/${encodeURIComponent(id)}/pages`);

// ── pages fetched ──

/** Pages fetched lately, the most recent last: scrolling back finds them at once (the browser keeps them too). */
const fetched = new Map<string, Promise<Drawn>>();
const KEEP_PAGES = 48;

function fetchPage(id: string, n: number): Promise<Drawn> {
  const key = `${id}:${n}`;
  const kept = fetched.get(key);
  if (kept) {
    fetched.delete(key);
    fetched.set(key, kept);
    return kept;
  }
  const job = fetch(`${pagesOf(id)}/${n}`, { credentials: 'same-origin' }).then(async (r) => {
    if (!r.ok) throw new Error(`page ${r.status}`);
    return (await r.json()) as Drawn;
  });
  job.catch(() => fetched.delete(key));
  fetched.set(key, job);
  while (fetched.size > KEEP_PAGES) fetched.delete(fetched.keys().next().value!);
  return job;
}

// ── faces ──

const GENERIC = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui']);
/** The app's own Korean faces: a serif one carried for these pages, and the face the app is set in. */
const SERIF_KR = 'Nanum Myeongjo';
const SANS_KR = 'Pretendard Variable';

/** A class's list of faces as CSS: the file's faces first, then the app's own of the same kind, then the generic one. */
export function familyOf(names: readonly string[]): string {
  const generic = names.find((n) => GENERIC.has(n)) ?? 'sans-serif';
  const out: string[] = [];
  for (const n of names) {
    if (GENERIC.has(n)) continue;
    const name = n.replace(/[^\p{L}\p{N} ._&+()-]/gu, '').trim();
    if (!name) continue;
    out.push(`"${name}"`);
    // The engine names Pretendard by its static name; the app carries it as a variable face.
    if (name === 'Pretendard') out.push(`"${SANS_KR}"`);
  }
  const own = generic === 'serif' ? SERIF_KR : SANS_KR;
  if (!out.includes(`"${own}"`)) out.push(`"${own}"`);
  out.push(generic);
  return out.join(',');
}

let sheet: CSSStyleSheet | null = null;
const defined = new Set<string>();
/** The classes a page's drawing uses, each defined once for every page that follows. */
function defineFaces(fonts: Record<string, string[]>) {
  if (!sheet) {
    if ('adoptedStyleSheets' in document && 'replaceSync' in CSSStyleSheet.prototype) {
      sheet = new CSSStyleSheet();
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    } else {
      const style = document.createElement('style');
      document.head.append(style);
      sheet = style.sheet;
    }
  }
  if (!sheet) return;
  for (const [name, names] of Object.entries(fonts)) {
    if (defined.has(name) || !/^hf[0-9a-f]{8}$/.test(name) || !Array.isArray(names)) continue;
    defined.add(name);
    sheet.insertRule(`.hwp-svg .${name}{font-family:${familyOf(names)}}`, sheet.cssRules.length);
  }
}

// ── the drawing, made safe ──

const SVG_NS = 'http://www.w3.org/2000/svg';
const DRAWS = new Set([
  'svg',
  'g',
  'defs',
  'symbol',
  'use',
  'clipPath',
  'mask',
  'pattern',
  'marker',
  'linearGradient',
  'radialGradient',
  'stop',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'path',
  'text',
  'tspan',
  'textPath',
  'image',
  'filter',
  'feBlend',
  'feColorMatrix',
  'feComponentTransfer',
  'feComposite',
  'feConvolveMatrix',
  'feDiffuseLighting',
  'feDisplacementMap',
  'feDistantLight',
  'feDropShadow',
  'feFlood',
  'feFuncA',
  'feFuncB',
  'feFuncG',
  'feFuncR',
  'feGaussianBlur',
  'feImage',
  'feMerge',
  'feMergeNode',
  'feMorphology',
  'feOffset',
  'fePointLight',
  'feSpecularLighting',
  'feSpotLight',
  'feTile',
  'feTurbulence',
]);

/**
 * A page's drawing as an element to put in the page, or null where it does not read as one. The server made it
 * safe; it is made so again here, since it comes from an uploaded file: only elements that draw, no handlers, no
 * address outside the drawing but its own pictures.
 */
export function drawingOf(svg: string): SVGSVGElement | null {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = parsed.documentElement;
  if (root.namespaceURI !== SVG_NS || root.localName !== 'svg' || parsed.getElementsByTagName('parsererror').length)
    return null;
  const drop: Element[] = [];
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (el.namespaceURI !== SVG_NS || !DRAWS.has(el.localName)) {
      drop.push(el);
      continue;
    }
    for (const a of [...el.attributes]) {
      const name = a.name.toLowerCase();
      const v = a.value.trim();
      const reference = name === 'href' || name === 'xlink:href';
      const allowed = reference
        ? v.startsWith('#') ||
          ((el.localName === 'image' || el.localName === 'feImage') &&
            (/^data:image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml)[;,]/i.test(v) || /^\/api\/versions\/[^?#]+$/.test(v)))
        : !name.startsWith('on') &&
          !/javascript:|data:/i.test(v) &&
          !/url\(\s*['"]?(?!#)/i.test(v) &&
          (name !== 'style' || !/[@\\]|expression|behavior|binding/i.test(v));
      if (!allowed) el.removeAttribute(a.name);
    }
  }
  for (const el of drop) el.remove();
  const out = document.importNode(root, true) as unknown as SVGSVGElement;
  out.removeAttribute('width');
  out.removeAttribute('height');
  out.setAttribute('class', 'hwp-svg');
  out.setAttribute('aria-hidden', 'true');
  out.setAttribute('focusable', 'false');
  return out;
}

// ── the text over the drawing ──

/** The face the text over a drawing is set in, invisible: it is measured to fit each run to its printed width. */
const TEXT_FACE = 'sans-serif';
let ruler: CanvasRenderingContext2D | null = null;
const widths = new Map<string, number>();
function naturalWidth(text: string, size: number): number {
  const key = `${size}\u0000${text}`;
  const known = widths.get(key);
  if (known !== undefined) return known;
  ruler ??= document.createElement('canvas').getContext('2d');
  if (!ruler) return 0;
  ruler.font = `${size}px ${TEXT_FACE}`;
  const w = ruler.measureText(text).width;
  if (widths.size > 20000) widths.clear();
  widths.set(key, w);
  return w;
}

/** Where each UTF-16 unit of a string falls among its letters (code points); null where they are one and the same. */
function lettersOf(s: string): number[] | null {
  if (!/[\uD800-\uDFFF]/.test(s)) return null;
  const out: number[] = [];
  let k = 0;
  for (const ch of s) {
    for (let i = 0; i < ch.length; i++) out.push(k);
    k++;
  }
  out.push(k);
  return out;
}

interface Shade {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The passage's runs as shades, run beside run on a line made one. */
function passageShades(runs: Run[], passage: string, continued: boolean): Shade[] {
  const hit = coveredRuns(
    runs.map((r) => r[0]),
    passage,
    continued,
  ).map((i) => runs[i]!);
  const out: Shade[] = [];
  for (const r of hit) {
    const last = out.at(-1);
    const shade = { x: r[1], y: r[2], w: r[3], h: r[4] };
    // The passage's runs follow one another as read: on the same line they are one stretch of it.
    if (last && Math.abs(last.y - shade.y) < 1 && shade.x >= last.x) {
      last.w = Math.max(last.w, shade.x + shade.w - last.x);
      last.h = Math.max(last.h, shade.h);
    } else out.push(shade);
  }
  return out;
}

/** The words searched for, as shades over the letters they are printed in. */
function termShades(runs: Run[], terms: readonly string[]): Shade[] {
  const out: Shade[] = [];
  if (!terms.length) return out;
  for (const [text, x, y, w, h, , chars] of runs) {
    const lower = text.toLowerCase();
    if (lower.length !== text.length) continue;
    const letters = lettersOf(text);
    for (const term of terms) {
      let at = lower.indexOf(term);
      while (at >= 0) {
        const a = letters ? letters[at]! : at;
        const b = letters ? letters[at + term.length]! : at + term.length;
        const from = chars[a] ?? 0;
        const to = chars[b] ?? w;
        if (to > from) out.push({ x: x + from, y, w: to - from, h });
        at = lower.indexOf(term, at + term.length);
      }
    }
  }
  return out;
}

/** One page: its place kept at its size; its drawing, its text and its shades put in when it is near the screen. */
function HwpPage({
  id,
  n,
  size,
  scale,
  top,
  left,
  near,
  mark,
  continued,
  terms,
  onMarked,
  label,
}: PageProps & { id: string }) {
  const t = useT();
  const host = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLSpanElement>(null);
  const [page, setPage] = useState<Drawn | null>(null);
  const [drawn, setDrawn] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);

  // Fetched when near; let go when far (the fetch is kept a while, so coming back is at once).
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new try fetches the same page again
  useEffect(() => {
    if (!near) {
      setPage(null);
      return;
    }
    let gone = false;
    fetchPage(id, n)
      .then((d) => {
        if (gone) return;
        setFailed(false);
        setPage(d);
      })
      .catch(() => !gone && setFailed(true));
    return () => {
      gone = true;
    };
  }, [id, n, near, tries]);

  // The drawing put in, its faces defined first so its letters are set in them at once.
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    if (!page) {
      el.replaceChildren();
      setDrawn(false);
      return;
    }
    defineFaces(page.fonts);
    const svg = drawingOf(page.svg);
    if (!svg) {
      setFailed(true);
      return;
    }
    el.replaceChildren(svg);
    setDrawn(true);
  }, [page]);

  const runs = page?.runs ?? null;
  // Each run fitted to its printed width, so a selection covers the words it seems to.
  const fit = useMemo(
    () =>
      runs?.map((r) => {
        const natural = naturalWidth(r[0], r[5]);
        return natural > 0 ? r[3] / natural : 1;
      }) ?? [],
    [runs],
  );
  const passage = useMemo(() => (runs && mark ? passageShades(runs, mark, continued) : []), [runs, mark, continued]);
  const words = useMemo(() => (runs ? termShades(runs, terms) : []), [runs, terms]);

  // The passage brought into view the first time it is shaded, where it starts, not where it runs on.
  useEffect(() => {
    if (drawn && passage.length && first.current && !continued) onMarked(first.current);
  }, [drawn, passage, continued, onMarked]);

  return (
    <div
      className="pdf-page hwp-page"
      data-page={n}
      data-drawn={drawn ? '' : undefined}
      title={label}
      style={{ top, left, width: size.w * scale, height: size.h * scale }}
    >
      <div ref={host} className="hwp-drawing" />
      {drawn && runs && (
        <div className="hwp-over" style={{ width: size.w, height: size.h, transform: `scale(${scale})` }}>
          <div className="hwp-shades" aria-hidden="true">
            {passage.map((s, i) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: the passage's pieces, in order
                key={`m${i}`}
                ref={i === 0 ? first : undefined}
                className="hwp-mark"
                style={{ left: s.x, top: s.y, width: s.w, height: s.h }}
              />
            ))}
            {words.map((s, i) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: the words found, in order
                key={`t${i}`}
                className="hwp-term"
                style={{ left: s.x, top: s.y, width: s.w, height: s.h }}
              />
            ))}
          </div>
          <div className="hwp-text">
            {runs.map((r, i) => {
              const next = runs[i + 1];
              const breaks = next && Math.abs(next[2] - r[2]) > r[4] / 2;
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: the page's runs, in the order they are read
                <Fragment key={i}>
                  <span
                    style={{
                      left: r[1],
                      top: r[2],
                      height: r[4],
                      lineHeight: `${r[4]}px`,
                      fontSize: r[5],
                      transform: `scaleX(${fit[i] ?? 1})`,
                    }}
                  >
                    {r[0]}
                  </span>
                  {breaks && <br />}
                </Fragment>
              );
            })}
          </div>
        </div>
      )}
      {failed && (
        <div className="hwp-failed">
          <p>{t('pdf.pageFailed')}</p>
          <button type="button" className="btn small" onClick={() => setTries((k) => k + 1)}>
            {t('common.retry')}
          </button>
        </div>
      )}
    </div>
  );
}

export function HwpViewer({
  id,
  title,
  mark,
  terms = [],
  tools,
  onUnavailable,
  compact,
}: {
  /** The file version whose pages are shown. */
  id: string;
  /** What the file is, for the frame's label. */
  title: string;
  mark?: PageMark;
  /** Words to mark wherever they stand (a search's words). */
  terms?: string[];
  /** The page's own actions (download, open elsewhere), at the end of the bar. */
  tools?: ReactNode;
  /** The pages could not be drawn (not locked: the engine could not): the reader is shown the text instead. */
  onUnavailable?: () => void;
  /** A small frame beside something else (PageFrame.tsx). */
  compact?: boolean;
}) {
  const t = useT();
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [loading, setLoading] = useState<Loading>({ state: 'loading', slow: false });
  const [attempt, setAttempt] = useState(0);
  const unavailable = useRef(onUnavailable);
  unavailable.current = onUnavailable;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt (retry) asks for the same pages again
  useEffect(() => {
    let gone = false;
    setManifest(null);
    setLoading({ state: 'loading', slow: false });
    // A long file is laid out the first time it is opened: said so, after a moment.
    const slow = window.setTimeout(
      () => !gone && setLoading((l) => (l.state === 'loading' ? { ...l, slow: true } : l)),
      1200,
    );
    fetch(pagesOf(id), { credentials: 'same-origin' })
      .then(async (r) => {
        if (r.status === 423) return 'locked' as const;
        if (!r.ok) throw new Error(`pages ${r.status}`);
        return (await r.json()) as Manifest;
      })
      .then((m) => {
        if (gone) return;
        if (m === 'locked') setLoading({ state: 'failed', why: 'password' });
        else {
          setManifest(m);
          setLoading({ state: 'ready' });
        }
      })
      .catch(() => {
        if (gone) return;
        setLoading({ state: 'failed', why: 'other' });
        unavailable.current?.();
      })
      .finally(() => window.clearTimeout(slow));
    return () => {
      gone = true;
      window.clearTimeout(slow);
    };
  }, [id, attempt]);

  const source = useMemo<PageSource | null>(() => {
    if (!manifest) return null;
    return {
      sizes: manifest.pages.map(([w, h]) => ({ w, h })),
      find: async (word) => {
        const r = await fetch(`${pagesOf(id)}/find?q=${encodeURIComponent(word)}`, { credentials: 'same-origin' });
        return r.ok ? (((await r.json()) as { pages?: number[] }).pages ?? []) : [];
      },
      locate: async (text) => {
        const q = encodeURIComponent(text.replace(/\s+/g, ' ').trim().slice(0, 400));
        const r = await fetch(`${pagesOf(id)}/locate?text=${q}`, { credentials: 'same-origin' });
        return r.ok ? (((await r.json()) as { page?: number | null }).page ?? null) : null;
      },
      page: (p) => <HwpPage key={p.n} id={id} {...p} />,
    };
  }, [manifest, id]);

  return (
    <PageFrame
      title={title}
      source={source}
      loading={loading}
      onRetry={() => setAttempt((n) => n + 1)}
      mark={mark}
      terms={terms}
      tools={tools}
      compact={compact}
      waiting={t('pdf.drawing')}
    />
  );
}
