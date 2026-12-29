/**
 * The process the pages of HWP files are drawn in (see pages.ts). It keeps a few files open, the most recently
 * used last, draws the pages asked for and reads their text, one request at a time; it ends when the parent goes
 * away, and after a request that left it larger than it should stay (the engine's memory does not shrink).
 * Imported anywhere else (the image's self-check loads every module), it does nothing.
 */
import { createHash } from 'node:crypto';
import { loadRhwp } from '../parse/rhwp.ts';
import type { PagesJob, PagesReply, Run } from './pages.ts';
import { cleanPageSvg } from './svg.ts';

type Engine = Awaited<ReturnType<typeof loadRhwp>>;
type Doc = InstanceType<Engine['HwpDocument']>;

/** Files kept open: a reader moving between a few sources finds them still open. */
const KEEP = 4;
/** The size past which the process ends after answering, to start again small. */
const MAX_RSS = 1536 * 1024 * 1024;

class Closed extends Error {}
const docs = new Map<string, Doc>();

function opened(key: string): Doc {
  const doc = docs.get(key);
  if (!doc) throw new Closed('closed');
  docs.delete(key);
  docs.set(key, doc);
  return doc;
}

const round = (n: number, places = 2) => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};

/** A page's runs of text, as the reader's page needs them: where each stands, and where each letter starts. */
function runsOf(doc: Doc, page: number): Run[] {
  const layout = JSON.parse(doc.getPageTextLayout(page)) as {
    runs?: { text?: string; x: number; y: number; w: number; h: number; fontSize?: number; charX?: number[] }[];
  };
  const out: Run[] = [];
  for (const r of layout.runs ?? []) {
    if (!r.text) continue;
    out.push([
      r.text,
      round(r.x),
      round(r.y),
      round(r.w),
      round(r.h),
      round(r.fontSize ?? r.h, 1),
      (r.charX ?? []).map((x) => round(x, 1)),
    ]);
  }
  return out;
}

async function handle(job: PagesJob): Promise<PagesReply> {
  if (job.op === 'open') {
    const engine = await loadRhwp();
    const old = docs.get(job.key);
    if (old) {
      docs.delete(job.key);
      old.free();
    }
    const doc = new engine.HwpDocument(new Uint8Array(job.data));
    try {
      const info = JSON.parse(doc.getDocumentInfo()) as { encrypted?: boolean };
      if (info.encrypted) throw new Error('locked');
      const count = doc.pageCount();
      const sizes: [number, number][] = [];
      for (let i = 0; i < count; i++) {
        const p = JSON.parse(doc.getPageInfo(i)) as { width: number; height: number };
        sizes.push([round(p.width), round(p.height)]);
      }
      docs.set(job.key, doc);
      while (docs.size > KEEP) {
        const [oldest, closed] = docs.entries().next().value!;
        docs.delete(oldest);
        closed.free();
      }
      return { id: job.id, ok: true, manifest: { format: doc.getSourceFormat(), pages: sizes } };
    } catch (e) {
      if (!docs.has(job.key)) doc.free();
      throw e;
    }
  }
  const doc = opened(job.key);
  if (job.op === 'page') {
    const pictures: { hash: string; mime: string; bytes: Uint8Array }[] = [];
    const seen = new Set<string>();
    const page = cleanPageSvg(doc.renderPageSvg(job.n - 1), job.prefix, (mime, base64) => {
      const hash = createHash('sha1').update(base64).digest('hex').slice(0, 20);
      if (!seen.has(hash)) {
        seen.add(hash);
        pictures.push({ hash, mime, bytes: new Uint8Array(Buffer.from(base64, 'base64')) });
      }
      return `${job.pictures}${hash}`;
    });
    return { id: job.id, ok: true, page: { ...page, runs: runsOf(doc, job.n - 1), pictures } };
  }
  // The text of every page, its runs joined as they stand: what finding a word or a passage looks through.
  const texts: string[] = [];
  const count = doc.pageCount();
  for (let i = 0; i < count; i++)
    texts.push(
      runsOf(doc, i)
        .map((r) => r[0])
        .join(''),
    );
  return { id: job.id, ok: true, texts };
}

if (process.send) {
  process.on('disconnect', () => process.exit(0));
  let queue = Promise.resolve();
  process.on('message', (job: PagesJob) => {
    queue = queue.then(async () => {
      let reply: PagesReply;
      try {
        reply = await handle(job);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        const code =
          e instanceof Closed
            ? 'closed'
            : /^locked$|암호|비밀번호|password|encrypt/i.test(message)
              ? 'locked'
              : 'engine';
        reply = { id: job.id, ok: false, code, message: message.slice(0, 300) };
      }
      await new Promise<void>((resolve) => process.send!(reply, undefined, {}, () => resolve()));
      if (process.memoryUsage().rss > MAX_RSS) process.exit(0);
    });
  });
}
