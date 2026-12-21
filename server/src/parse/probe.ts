/**
 * A quick look at a file before it is taken in (ingest/preflight.ts): enough to say
 * whether its pages will need the vision model, without reading it. Run in a process of
 * its own like any reading of untrusted bytes (parse/isolate.ts).
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { MAX_OPENED_PIXELS } from './figures.ts';
import { garbledText } from './pdf.ts';

const require = createRequire(import.meta.url);
const pdfRoot = dirname(require.resolve('pdfjs-dist/package.json'));

export interface Probe {
  /** Pages in the file, and how many of the first ones were looked at. */
  pages: number;
  probed: number;
  /** Of those, the pages with usable text of their own. */
  textPages: number;
  encrypted?: boolean;
}

/** Pages looked at, from the start of the file. */
const PROBE_PAGES = 5;
/** A page with fewer characters than this is a picture of a page, or nearly empty. */
const TEXT_PAGE = 40;

export async function probePdf(data: Uint8Array): Promise<Probe> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    cMapUrl: `${join(pdfRoot, 'cmaps')}/`,
    cMapPacked: true,
    standardFontDataUrl: `${join(pdfRoot, 'standard_fonts')}/`,
    useSystemFonts: false,
    disableFontFace: true,
    // No picture in the file is opened larger than any picture may be (figures.ts).
    maxImageSize: MAX_OPENED_PIXELS,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    const probed = Math.min(PROBE_PAGES, doc.numPages);
    let textPages = 0;
    for (let p = 1; p <= probed; p++) {
      const page = await doc.getPage(p);
      const text = (await page.getTextContent()).items.map((it) => ('str' in it ? it.str : '')).join('');
      if (text.replace(/\s/g, '').length >= TEXT_PAGE && !garbledText(text)) textPages++;
      page.cleanup();
    }
    return { pages: doc.numPages, probed, textPages };
  } catch (e) {
    if ((e as { name?: string }).name === 'PasswordException')
      return { pages: 0, probed: 0, textPages: 0, encrypted: true };
    throw e;
  } finally {
    await task.destroy();
  }
}
