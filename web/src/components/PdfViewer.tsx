/**
 * An original file as it was printed, drawn in the page by pdf.js, in the frame every original is shown in
 * (PageFrame.tsx): the reader sees the file itself, opened at the place they came for, with that place marked.
 *
 * Over each drawn page lies its text, so words can be selected and copied as in any document; a passage asked for
 * is shaded on its page, and where the file gives no page for it, the pages are read until it is found.
 *
 * pdf.js's character maps and fonts come from the server (api/view.ts), never from outside: a closed network
 * draws Korean as well as an open one.
 */

import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import * as pdfjs from 'pdfjs-dist';
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { coveredRuns } from '../shading';
import { type Loading, PageFrame, type PageMark, type PageProps, type PageSource, type Size } from './PageFrame';

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;

/**
 * pdf.js's own files, which the server has (server: api/view.ts), fetched as a file needs them: character maps, fonts,
 * and the decoders of what scanners write (fax, JBIG2, JPEG 2000), without which such a page is drawn blank.
 */
const PDFJS_FILES = {
  cMapUrl: '/api/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/api/pdfjs/standard_fonts/',
  wasmUrl: '/api/pdfjs/wasm/',
  iccUrl: '/api/pdfjs/iccs/',
};
/** Pages read for a passage with no page given, at the most. */
const SEEK_PAGES = 400;

/** The CSS highlight registry, where the browser has one: marks words without touching the text layer's nodes. */
const highlights = (): HighlightRegistry | null =>
  typeof CSS !== 'undefined' && 'highlights' in CSS ? CSS.highlights : null;

/** A page's runs of text, as pdf.js reads them. */
async function runsOf(doc: PDFDocumentProxy, n: number): Promise<string[]> {
  const text = await (await doc.getPage(n)).getTextContent();
  return text.items.map((i) => ('str' in i ? i.str : ''));
}

export function PdfViewer({
  src,
  title,
  mark,
  terms = [],
  tools,
  compact,
}: {
  src: string;
  /** What the file is, for the frame's label. */
  title: string;
  mark?: PageMark;
  /** Words to mark wherever they stand (a search's words). */
  terms?: string[];
  /** The page's own actions (download, open elsewhere), at the end of the bar. */
  tools?: ReactNode;
  /** A small frame beside something else (PageFrame.tsx). */
  compact?: boolean;
}) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [first, setFirst] = useState<Size | null>(null);
  const [loading, setLoading] = useState<Loading>({ state: 'loading', slow: false });
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt (retry) loads the same address again
  useEffect(() => {
    let gone = false;
    setDoc(null);
    setLoading({ state: 'loading', slow: false });
    // A file printed on first opening (Word, a deck) takes a few seconds: said so, after a moment.
    const slow = window.setTimeout(
      () => !gone && setLoading((l) => (l.state === 'loading' ? { ...l, slow: true } : l)),
      1500,
    );
    const task = pdfjs.getDocument({
      url: src,
      withCredentials: true,
      ...PDFJS_FILES,
    });
    task.promise
      .then(async (d) => {
        if (gone) return;
        const page = (await d.getPage(1)).getViewport({ scale: 1 });
        if (gone) return;
        setFirst({ w: page.width, h: page.height });
        setDoc(d);
        setLoading({ state: 'ready' });
      })
      .catch((e: unknown) => {
        if (gone) return;
        setLoading({
          state: 'failed',
          why: (e as { name?: string })?.name === 'PasswordException' ? 'password' : 'other',
        });
      })
      .finally(() => window.clearTimeout(slow));
    return () => {
      gone = true;
      window.clearTimeout(slow);
      void task.destroy();
    };
  }, [src, attempt]);
  useEffect(
    () => () => {
      highlights()?.delete('kiwi-term');
    },
    [],
  );

  const source = useMemo<PageSource | null>(() => {
    if (!doc || !first) return null;
    return {
      // The first page stands for every page until each is read.
      sizes: Array.from({ length: doc.numPages }, () => first),
      find: async (word) => {
        const pages: number[] = [];
        for (let n = 1; n <= doc.numPages; n++)
          if ((await runsOf(doc, n)).join('').toLowerCase().includes(word)) pages.push(n);
        return pages;
      },
      locate: async (text) => {
        for (let n = 1; n <= Math.min(doc.numPages, SEEK_PAGES); n++)
          if (coveredRuns(await runsOf(doc, n), text).length) return n;
        return null;
      },
      page: (p) => <PdfPage key={p.n} doc={doc} {...p} />,
    };
  }, [doc, first]);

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
    />
  );
}

/** One page: its place kept at its size, drawn with its text over it when it is near the screen. */
function PdfPage({
  doc,
  n,
  size,
  scale,
  top,
  left,
  near,
  mark,
  continued,
  terms,
  onSize,
  onMarked,
  label,
}: PageProps & { doc: PDFDocumentProxy }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState(false);
  const runs = useRef<{ divs: HTMLElement[]; strs: string[] } | null>(null);
  const termRanges = useRef<Range[]>([]);

  // Draw when near, at the scale asked; let go when far.
  useEffect(() => {
    const c = canvas.current;
    const l = layer.current;
    if (!c || !l) return;
    if (!near) {
      c.width = 0;
      c.height = 0;
      l.replaceChildren();
      runs.current = null;
      setDrawn(false);
      return;
    }
    let gone = false;
    let task: RenderTask | null = null;
    let page: PDFPageProxy | null = null;
    void (async () => {
      page = await doc.getPage(n);
      if (gone) return;
      const base = page.getViewport({ scale: 1 });
      if (base.width !== size.w || base.height !== size.h) onSize(n, { w: base.width, h: base.height });
      const viewport = page.getViewport({ scale });
      const ratio = Math.min(window.devicePixelRatio || 1, 3);
      c.width = Math.floor(viewport.width * ratio);
      c.height = Math.floor(viewport.height * ratio);
      task = page.render({
        canvas: c,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      });
      try {
        await task.promise;
      } catch {
        return; // cancelled: drawn again at the next scale
      }
      if (gone) return;
      l.replaceChildren();
      const text = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: l, viewport });
      await text.render();
      if (gone) return;
      runs.current = { divs: text.textDivs, strs: text.textContentItemsStr };
      setDrawn(true);
    })();
    return () => {
      gone = true;
      task?.cancel();
    };
  }, [doc, n, near, scale, size.w, size.h, onSize]);

  // The passage asked for, shaded, and brought into view the first time.
  useEffect(() => {
    const r = runs.current;
    if (!drawn || !r) return;
    for (const d of r.divs) d.classList.remove('pdf-mark');
    if (!mark) return;
    const hit = coveredRuns(r.strs, mark, continued)
      .map((i) => r.divs[i]!)
      .filter(Boolean);
    for (const d of hit) d.classList.add('pdf-mark');
    // Brought into view where it starts, not where it runs on.
    if (hit[0] && !continued) onMarked(hit[0]);
  }, [drawn, mark, continued, onMarked]);

  // The words searched for, marked where they stand on this page.
  useEffect(() => {
    const r = runs.current;
    const reg = highlights();
    const all = reg?.get('kiwi-term') as Highlight | undefined;
    for (const range of termRanges.current) all?.delete(range);
    termRanges.current = [];
    if (!drawn || !r) return;
    for (const d of r.divs) d.classList.remove('pdf-term');
    if (terms.length === 0) return;
    r.divs.forEach((d, i) => {
      const s = (r.strs[i] ?? '').toLowerCase();
      const node = d.firstChild;
      for (const term of terms) {
        let at = s.indexOf(term);
        if (at < 0) continue;
        if (!reg || !(node instanceof Text)) {
          d.classList.add('pdf-term');
          continue;
        }
        while (at >= 0 && at + term.length <= node.length) {
          const range = new Range();
          range.setStart(node, at);
          range.setEnd(node, at + term.length);
          termRanges.current.push(range);
          at = s.indexOf(term, at + term.length);
        }
      }
    });
    if (reg && termRanges.current.length) {
      const h = (reg.get('kiwi-term') as Highlight | undefined) ?? new Highlight();
      for (const range of termRanges.current) h.add(range);
      reg.set('kiwi-term', h);
    }
  }, [drawn, terms]);

  return (
    <div
      className="pdf-page"
      data-page={n}
      data-drawn={drawn ? '' : undefined}
      title={label}
      // pdf.js lays the page's text out by this scale (its text layer reads --total-scale-factor from it).
      style={
        { top, left, width: size.w * scale, height: size.h * scale, '--scale-factor': scale } as React.CSSProperties
      }
    >
      <canvas ref={canvas} className="pdf-canvas" />
      <div ref={layer} className="textLayer" />
    </div>
  );
}
