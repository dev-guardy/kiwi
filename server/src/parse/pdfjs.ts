/** How a PDF is opened to be read or drawn here: pdf.js with its own files beside it. */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { MAX_OPENED_PIXELS } from './figures.ts';

const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const files = (kind: string) => `${join(root, kind)}/`;

export const PDF_OPENING = {
  cMapUrl: files('cmaps'),
  cMapPacked: true,
  standardFontDataUrl: files('standard_fonts'),
  // The decoders of what scanners write (fax, JBIG2, JPEG 2000). Without them such a page is drawn blank, and no error is thrown.
  wasmUrl: files('wasm'),
  iccUrl: files('iccs'),
  useSystemFonts: false,
  disableFontFace: true,
  // No picture in the file is opened larger than any picture may be (figures.ts).
  maxImageSize: MAX_OPENED_PIXELS,
  verbosity: 0,
} as const;
