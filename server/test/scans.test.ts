import { readFileSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { pdfjsAsset } from '../src/api/view.ts';
import { renderPdfPages } from '../src/parse/office.ts';

// One page each, a black square in the middle of it, compressed as scanners do: fax (CCITT G4) and JPEG 2000.
const scan = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}.pdf`, import.meta.url)));

/** The share of a page's pixels that are dark. */
async function dark(pdf: Uint8Array): Promise<number> {
  const { images } = await renderPdfPages(pdf, [1]);
  const image = await loadImage(Buffer.from(images.get(1)!.data));
  const g = createCanvas(image.width, image.height).getContext('2d');
  g.drawImage(image, 0, 0);
  const { data } = g.getImageData(0, 0, image.width, image.height);
  let n = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i]! < 128) n++;
  return n / (image.width * image.height);
}

describe('a scanned page', () => {
  it.each(['scan-fax', 'scan-jp2'])('is drawn with what was scanned (%s)', async (name) => {
    // The square is a quarter of the page. A decoder that is not found draws the page blank, and says nothing.
    expect(await dark(scan(name))).toBeCloseTo(0.25, 1);
  });

  it('is drawn in a browser too: the decoders are served, under the types they run as', async () => {
    const app = new Hono().get('/api/pdfjs/:kind/:name', pdfjsAsset);
    const typeOf = async (path: string) => {
      const r = await app.request(`/api/pdfjs/${path}`);
      await r.body?.cancel();
      return r.status === 200 ? r.headers.get('content-type') : r.status;
    };
    expect(await typeOf('wasm/jbig2.wasm')).toBe('application/wasm');
    expect(await typeOf('wasm/openjpeg.wasm')).toBe('application/wasm');
    expect(await typeOf('wasm/openjpeg_nowasm_fallback.js')).toBe('text/javascript');
    expect(await typeOf('cmaps/Adobe-Korea1-UCS2.bcmap')).toBe('application/octet-stream');
    expect(await typeOf('build/pdf.mjs')).toBe(404);
    expect(await typeOf('wasm/..%2Fpackage.json')).toBe(404);
  });
});
