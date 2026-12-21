/**
 * The pages of an HWP or HWPX file as a reader is shown them: drawn by the HWP engine (rhwp, the same engine that
 * reads the file at ingest), one page at a time, as the reader comes to it.
 *
 * LibreOffice cannot open HWP 5 or HWPX, so these files have no printed form (api/view.ts); and sending the engine
 * to every reader's browser would send each of them 27 MB to load and run. So the server draws: a page is drawn
 * when it is first asked for, made safe and small (svg.ts), and kept in memory with its text's place on the page;
 * the reader's browser keeps what it was sent. Nothing is written to disk.
 *
 * The drawing is done in a process of its own (pages-proc.ts): the engine is synchronous, a large file takes a
 * second to lay out, and a hostile one could take longer or grow without end. The process keeps a few files open;
 * it is started when first needed, stopped when it overruns a request's time, and started again on the next.
 * A page is an SVG drawing (its letters in the faces the file names, the fonts each face may be drawn in sent beside
 * it), the runs of its text with where each letter starts (to select, find and mark words on the page), and the
 * pictures it holds, fetched apart (they are most of a page's weight, and the same picture recurs).
 */
import { type ChildProcess, fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getFile } from '../storage.ts';
import { withoutSecrets } from '../util/env.ts';
import { errorMessage, log } from '../util/log.ts';
import { fnv } from './svg.ts';

/** A run of a page's text: its letters, where it stands (CSS pixels at the page's size), its size, and where each letter starts. */
export type Run = [text: string, x: number, y: number, w: number, h: number, size: number, chars: number[]];
export interface PagesManifest {
  /** The engine's name for the file's form: hwp, hwpx or hml. */
  format: string;
  /** Each page's width and height, in CSS pixels. */
  pages: [number, number][];
}
export interface DrawnPage {
  svg: string;
  fonts: Record<string, string[]>;
  runs: Run[];
}

export type PagesJob =
  | { id: number; op: 'open'; key: string; data: Uint8Array }
  | { id: number; op: 'page'; key: string; n: number; prefix: string; pictures: string }
  | { id: number; op: 'texts'; key: string };
export type PagesReply =
  | { id: number; ok: true; manifest?: PagesManifest; page?: ProcPage; texts?: string[] }
  | { id: number; ok: false; code: 'closed' | 'locked' | 'engine'; message: string };
/** Omit, on each member of a union. */
type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
interface ProcPage extends DrawnPage {
  pictures: { hash: string; mime: string; bytes: Uint8Array }[];
}

/** Why a file's pages could not be shown: it is locked with a password, or the engine could not draw it. */
export class PagesFailure extends Error {
  constructor(readonly why: 'locked' | 'engine' | 'timeout') {
    super(why);
  }
}

/** Formats drawn here. */
export const PAGED = new Set(['hwp', 'hwpx']);

const ENTRY = fileURLToPath(new URL('./pages-proc.ts', import.meta.url));
const OWN_FLAGS =
  /^--(?:experimental-transform-types|disable-warning=ExperimentalWarning|max-old-space-size=.*|inspect.*|debug.*)$/;
const TIMEOUT = { open: 45_000, page: 20_000, texts: 90_000 } as const;

// ── the drawing process ──

let proc: {
  child: ChildProcess;
  pending: Map<number, { resolve: (r: PagesReply) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>;
} | null = null;
let seq = 0;
/** Files the process has open now (by key): forgotten when it ends. */
const openNow = new Set<string>();

function start() {
  const child = fork(ENTRY, [], {
    execArgv: [
      ...process.execArgv.filter((a) => !OWN_FLAGS.test(a)),
      '--experimental-transform-types',
      '--disable-warning=ExperimentalWarning',
      '--max-old-space-size=1024',
    ],
    serialization: 'advanced',
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    env: withoutSecrets(),
  });
  const p = { child, pending: new Map() } as NonNullable<typeof proc>;
  child.on('message', (r: PagesReply) => {
    const task = p.pending.get(r.id);
    if (!task) return;
    p.pending.delete(r.id);
    clearTimeout(task.timer);
    task.resolve(r);
  });
  const ended = (why: string) => {
    if (proc === p) proc = null;
    openNow.clear();
    for (const task of p.pending.values()) {
      clearTimeout(task.timer);
      task.reject(new PagesFailure('engine'));
    }
    if (p.pending.size) log.warn('the page drawing process ended with requests waiting', { why });
    p.pending.clear();
  };
  child.once('exit', (code, signal) => ended(signal ?? `exit ${code}`));
  child.once('error', (e) => ended(errorMessage(e)));
  return p;
}

function ask(job: Without<PagesJob, 'id'>, timeout: number): Promise<PagesReply> {
  proc ??= start();
  const p = proc;
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      // A request that overruns holds every request behind it: the process is stopped, and started again.
      p.pending.delete(id);
      reject(new PagesFailure('timeout'));
      log.warn('a page took too long to draw; the drawing process is started again', { op: job.op });
      p.child.kill('SIGKILL');
    }, timeout);
    p.pending.set(id, { resolve, reject, timer });
    p.child.send({ ...job, id } as PagesJob, (e) => {
      if (!e) return;
      clearTimeout(timer);
      p.pending.delete(id);
      reject(new PagesFailure('engine'));
    });
  });
}

function failed(r: Extract<PagesReply, { ok: false }>): never {
  if (r.code === 'locked') throw new PagesFailure('locked');
  log.warn('a page could not be drawn', { message: r.message });
  throw new PagesFailure('engine');
}

// ── what is kept ──

/** A map that forgets what was used least recently once it holds more than it may (by count or by weight). */
class Recent<V> {
  private map = new Map<string, { v: V; w: number }>();
  private weight = 0;
  constructor(
    private max: number,
    private weigh: (v: V) => number = () => 1,
  ) {}
  get(k: string): V | undefined {
    const e = this.map.get(k);
    if (!e) return undefined;
    this.map.delete(k);
    this.map.set(k, e);
    return e.v;
  }
  set(k: string, v: V) {
    const old = this.map.get(k);
    if (old) {
      this.weight -= old.w;
      this.map.delete(k);
    }
    const w = this.weigh(v);
    this.map.set(k, { v, w });
    this.weight += w;
    while (this.weight > this.max && this.map.size > 1) {
      const [first, e] = this.map.entries().next().value!;
      this.map.delete(first);
      this.weight -= e.w;
    }
  }
}

const manifests = new Recent<PagesManifest>(512);
/** Pages as sent: their JSON, ready to go. */
const pages = new Recent<string>(96 * 1024 * 1024, (s) => s.length * 2);
const pictures = new Recent<{ mime: string; bytes: Uint8Array }>(160 * 1024 * 1024, (p) => p.bytes.length);
const texts = new Recent<string[]>(48 * 1024 * 1024, (t) => t.reduce((n, s) => n + s.length * 2, 0));
const running = new Map<string, Promise<unknown>>();

/** The same work asked for twice at once is done once. */
function once<T>(key: string, work: () => Promise<T>): Promise<T> {
  const now = running.get(key);
  if (now) return now as Promise<T>;
  const job = work().finally(() => running.delete(key));
  running.set(key, job);
  return job;
}

/** A file version, as these functions need it: the key it is known by here (its id) and where its bytes are. */
export interface PagedVersion {
  id: string;
  storage_key: string;
}

async function openFile(v: PagedVersion): Promise<PagesManifest> {
  return once(`open:${v.id}`, async () => {
    const data = new Uint8Array(await getFile(v.storage_key));
    const r = await ask({ op: 'open', key: v.id, data }, TIMEOUT.open);
    if (!r.ok) failed(r);
    openNow.add(v.id);
    manifests.set(v.id, r.manifest!);
    return r.manifest!;
  });
}

/** Asks the process something of an open file, opening it first where the process has it no longer. */
async function withFile(v: PagedVersion, job: Without<PagesJob, 'id' | 'key'>, timeout: number) {
  if (!openNow.has(v.id)) await openFile(v);
  let r = await ask({ ...job, key: v.id } as Without<PagesJob, 'id'>, timeout);
  if (!r.ok && r.code === 'closed') {
    openNow.delete(v.id);
    await openFile(v);
    r = await ask({ ...job, key: v.id } as Without<PagesJob, 'id'>, timeout);
  }
  if (!r.ok) failed(r);
  return r;
}

/** The file's pages: how many, and each one's size. */
export async function pagesOf(v: PagedVersion): Promise<PagesManifest> {
  return manifests.get(v.id) ?? openFile(v);
}

/** Where a page's pictures are fetched from: beside the page. */
export const picturesPath = (id: string, n: number) => `/api/versions/${encodeURIComponent(id)}/pages/${n}/pictures/`;

/** Page n drawn by the process: its JSON kept, and its pictures. */
function drawPage(v: PagedVersion, n: number): Promise<string> {
  return once(`page:${v.id}:${n}`, async () => {
    // The page's own prefix for its ids: the file's and the page's, so no two pages on a screen share one.
    const prefix = `k${fnv(v.id).slice(0, 6)}p${n}-`;
    const r = await withFile(v, { op: 'page', n, prefix, pictures: picturesPath(v.id, n) }, TIMEOUT.page);
    const { pictures: held, ...page } = r.page!;
    for (const p of held) pictures.set(`${v.id}:${p.hash}`, { mime: p.mime, bytes: p.bytes });
    const json = JSON.stringify(page satisfies DrawnPage);
    pages.set(`${v.id}:${n}`, json);
    return json;
  });
}

/** Page n (1-based) drawn, as the JSON sent for it; undefined past the last page. */
export async function drawnPage(v: PagedVersion, n: number): Promise<string | undefined> {
  const kept = pages.get(`${v.id}:${n}`);
  if (kept) return kept;
  const manifest = await pagesOf(v);
  if (!Number.isInteger(n) || n < 1 || n > manifest.pages.length) return undefined;
  return drawPage(v, n);
}

/** A picture of page n, by the name its drawing gives it; the page drawn again where the picture was let go. */
export async function pagePicture(
  v: PagedVersion,
  n: number,
  hash: string,
): Promise<{ mime: string; bytes: Uint8Array } | undefined> {
  const kept = pictures.get(`${v.id}:${hash}`);
  if (kept) return kept;
  const manifest = await pagesOf(v);
  if (!Number.isInteger(n) || n < 1 || n > manifest.pages.length) return undefined;
  await drawPage(v, n);
  return pictures.get(`${v.id}:${hash}`);
}

async function textsOf(v: PagedVersion): Promise<string[]> {
  const kept = texts.get(v.id);
  if (kept) return kept;
  return once(`texts:${v.id}`, async () => {
    const r = await withFile(v, { op: 'texts' }, TIMEOUT.texts);
    texts.set(v.id, r.texts!);
    return r.texts!;
  });
}

/** Each page's text as the reader lays the file out, in order: what a passage's page is found in. */
export const pageTexts = (v: PagedVersion): Promise<string[]> => textsOf(v);

/** Text as it is compared: no spacing, and no bars (a table's row is read as its cells with bars between). */
export const squash = (s: string) => s.replace(/[\s|]+/g, '');

/** The pages a word stands on (1-based, in order), its case set aside. */
export async function findInPages(v: PagedVersion, word: string): Promise<number[]> {
  const w = word.trim().toLowerCase();
  if (!w) return [];
  const all = await textsOf(v);
  const out: number[] = [];
  all.forEach((t, i) => {
    if (t.toLowerCase().includes(w)) out.push(i + 1);
  });
  return out;
}

/**
 * The page a passage starts on (1-based): where the longest head of it stands, its spacing set aside (a passage
 * read at ingest may be spaced otherwise than the printed runs, and its last words may differ). The same search as
 * the reader's page makes to mark it (web: components/PdfViewer.tsx coveredRuns).
 */
export async function locateInPages(v: PagedVersion, passage: string): Promise<number | null> {
  const needle = squash(passage);
  if (needle.length < 4) return null;
  const all = (await textsOf(v)).map(squash);
  for (const n of [needle.length, 160, 80, 40, 24, 12]) {
    if (n > needle.length) continue;
    const head = needle.slice(0, n);
    const at = all.findIndex((t) => t.includes(head));
    if (at >= 0) return at + 1;
  }
  return null;
}
