/**
 * Asking the layout service where a PDF's tables are (parse/layout.ts): in parts, kept by the file, and read from what
 * was kept while the service is away. A stand-in for Docling Serve answers on a local port.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.ts';
import { pdfLayout } from '../src/parse/layout.ts';

const asked: Array<[number, number]> = [];
const state = { failing: undefined as [number, number] | undefined, down: false, version: '2.158.0' };
let server: Server;
let dir: string;

/** A Docling document with one 2×2 table on each page asked for. */
const documentFor = (first: number, last: number) => {
  const pages: Record<string, unknown> = {};
  const tables: unknown[] = [];
  for (let p = first; p <= last; p++) {
    pages[String(p)] = { size: { width: 600, height: 800 } };
    tables.push({
      prov: [{ page_no: p, bbox: { l: 10, t: 100, r: 200, b: 50, coord_origin: 'BOTTOMLEFT' } }],
      data: {
        num_rows: 2,
        num_cols: 2,
        table_cells: [
          {
            bbox: { l: 10, t: 700, r: 100, b: 720, coord_origin: 'TOPLEFT' },
            start_row_offset_idx: 0,
            end_row_offset_idx: 1,
            start_col_offset_idx: 0,
            end_col_offset_idx: 1,
          },
        ],
      },
    });
  }
  return { pages, tables };
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'kiwi-layout-'));
  server = createServer((req, res) => {
    if (state.down) return void res.writeHead(503).end();
    if (req.url === '/version')
      return void res.end(
        JSON.stringify({
          'docling-serve': '1.42.0',
          docling: state.version,
          'docling-ibm-models': '4.0.5',
          'docling-parse': '7.29.1',
        }),
      );
    let body = '';
    req.setEncoding('latin1');
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      // The two page_range fields of the form, in order.
      const range = [...body.matchAll(/name="page_range"\r\n\r\n(\d+)/g)].map((m) => Number(m[1])) as [number, number];
      asked.push(range);
      if (state.failing && state.failing[0] === range[0]) return void res.writeHead(500).end('busy');
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({ status: 'success', errors: [], document: { json_content: documentFor(range[0], range[1]) } }),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  Object.assign(config.layout, {
    baseUrl: `http://127.0.0.1:${port}`,
    pagesPerRequest: 2,
    concurrency: 2,
    timeoutMs: 10_000,
  });
  (config as { dataDir: string }).dataDir = dir;
});

afterAll(async () => {
  await new Promise((done) => server.close(done));
  await rm(dir, { recursive: true, force: true });
  Object.assign(config.layout, { baseUrl: undefined });
});

beforeEach(() => {
  asked.length = 0;
  Object.assign(state, { failing: undefined, down: false });
});

const pdf = (n: number) => new TextEncoder().encode(`%PDF-1.7 stand-in ${n}`);

describe('the layout of a PDF', () => {
  it('is asked for in parts of the pages, and kept by the file: the same file is not asked for again', async () => {
    const file = pdf(1);
    let counted = 0;
    const pageCount = async () => {
      counted++;
      return 5;
    };
    const layout = await pdfLayout(file, pageCount);
    expect(asked.sort((a, b) => a[0] - b[0])).toEqual([
      [1, 2],
      [3, 4],
      [5, 5],
    ]);
    expect(Object.keys(layout!.pages).map(Number)).toEqual([1, 2, 3, 4, 5]);
    expect(layout!.failed).toEqual([]);
    expect(layout!.engine).toContain('docling 2.158.0');
    expect(layout!.pages[2]!.tables[0]!.box).toEqual({ x1: 10, x2: 200, y1: 50, y2: 100 });
    asked.length = 0;
    // Kept: neither the service nor the page count is asked again.
    expect(await pdfLayout(file, pageCount)).toEqual(layout);
    expect(asked).toEqual([]);
    expect(counted).toBe(1);
  });

  it('records the pages of a part the service failed on, and is not kept so: it is asked for again', async () => {
    const file = pdf(2);
    state.failing = [3, 4];
    const layout = await pdfLayout(file, async () => 5);
    expect(Object.keys(layout!.pages).map(Number)).toEqual([1, 2, 5]);
    expect(layout!.failed).toEqual([3, 4]);
    state.failing = undefined;
    asked.length = 0;
    const again = await pdfLayout(file, async () => 5);
    expect(again!.failed).toEqual([]);
    expect(asked.length).toBe(3);
  });

  it('is read from what was kept for the file while the service is away, and is none for a file never asked about', async () => {
    const file = pdf(3);
    const layout = await pdfLayout(file, async () => 3);
    state.down = true;
    expect(await pdfLayout(file, async () => 3)).toEqual(layout);
    expect(await pdfLayout(pdf(4), async () => 3)).toBeUndefined();
  });
});
