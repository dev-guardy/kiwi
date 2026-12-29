/**
 * Reading a file in a process of its own, with a time limit and a memory limit.
 *
 * Parsers run on untrusted bytes, and some of their work is synchronous: a hostile
 * file that makes one loop for minutes, or grow without end, would otherwise hold the
 * whole worker. A separate process can be stopped from outside whatever it is doing:
 * when the time runs out it is killed, with every converter process group it started;
 * when it reaches its heap limit V8 ends it, and only it. (A worker thread was tried
 * first: a thread that overshoots its heap limit in one allocation aborts the whole
 * process, worker included. A native crash in a parser's addon would do the same.)
 * The file's version is then marked failed, with the reason.
 *
 * Starting the process costs about what loading the parsers in it costs, a fraction of
 * a second, which is small beside the reading of a file's pictures that follows.
 */
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { config } from '../config.ts';
import { words } from '../content/index.ts';
import { withoutSecrets } from '../util/env.ts';
import { log } from '../util/log.ts';
import { layoutEnabled, type PdfLayout, pdfLayout } from './layout.ts';
import type { Probe } from './probe.ts';
import type { CutLimits, Taken } from './recording.ts';
import type { FileFormat } from './registry.ts';
import { type Transcript, transcribeEnabled, transcriptOf } from './transcribe.ts';
import { type ParsedFile, ParseFailure, UnsupportedFormat } from './types.ts';

export interface IsolateOptions {
  timeoutSeconds?: number;
  memoryMb?: number;
}

const ENTRY = fileURLToPath(new URL('./reader.ts', import.meta.url));
const OWN_FLAGS =
  /^--(?:experimental-transform-types|disable-warning=ExperimentalWarning|max-old-space-size=.*|max-semi-space-size=.*|inspect.*|debug.*)$/;

/**
 * The young generation's share of the limit, in MB a semi-space (V8 keeps three): a sixty-fourth of it, 1 to 32.
 * Left to V8 it is sized from the machine's memory, and on a large Linux server a reading limited to 16 MB of old
 * generation could still take 208 MB in all; with this, about 19.
 */
const semiSpaceMb = (memoryMb: number) => Math.min(32, Math.max(1, Math.round(memoryMb / 64)));

/**
 * The process loads the TypeScript sources itself: keep the loader this process runs with (tsx, vitest), and let Node
 * strip types where there is none. Its heap is held to `memoryMb`, the young generation with the old.
 */
const execArgv = (memoryMb: number) => [
  ...process.execArgv.filter((a) => !OWN_FLAGS.test(a)),
  '--experimental-transform-types',
  '--disable-warning=ExperimentalWarning',
  `--max-old-space-size=${Math.max(16, Math.round(memoryMb))}`,
  `--max-semi-space-size=${semiSpaceMb(memoryMb)}`,
];

/** What the parent asks of the reading process. */
export interface ReaderJob {
  job: 'parse' | 'probe' | 'cut';
  data: Uint8Array;
  format: FileFormat;
  /** PDF: where a layout model found the tables of its pages, asked for here and not in the reading process. */
  layout?: PdfLayout;
  /** A recording: what the transcription service heard in it, asked for here in the same way. */
  transcript?: Transcript;
  /** A recording to be taken apart: how large a piece may be. */
  limits?: CutLimits;
}

export type ReaderMessage =
  | { kind: 'process'; pid: number; alive: boolean }
  | { kind: 'done'; parsed: unknown }
  | { kind: 'error'; error: { type: string; message: string; status?: ParseFailure['status']; reason?: string } };

function revive(e: Extract<ReaderMessage, { kind: 'error' }>['error']): Error {
  if (e.type === 'ParseFailure') return new ParseFailure(e.status ?? 'failed', e.reason ?? 'error', e.message);
  if (e.type === 'UnsupportedFormat')
    return new UnsupportedFormat((e.reason ?? 'format') as UnsupportedFormat['reason'], e.message);
  return new Error(e.message);
}

const OUT_OF_MEMORY = /heap out of memory|Reached heap limit|Allocation failed/;
const FATAL = /<--- Last few GCs --->|FATAL ERROR:|# Fatal error/;

export async function parseIsolated(
  data: Uint8Array,
  format: FileFormat,
  opts: IsolateOptions = {},
): Promise<ParsedFile> {
  // Where a PDF's tables are, asked of the layout service (parse/layout.ts) by this process: the reading process reads
  // the file and does nothing else. Its pages are counted in a process of their own, like any reading of the bytes.
  const layout =
    format === 'pdf' && layoutEnabled()
      ? await pdfLayout(data, async () => (await probeIsolated(data)).pages)
      : undefined;
  // What is said in a recording, the same way: a process of its own takes the file apart, this one asks the service.
  const transcript =
    (format === 'audio' || format === 'video') && transcribeEnabled()
      ? await transcriptOf(data, (limits) => isolated<Taken>({ job: 'cut', data, format, limits }, format, opts))
      : undefined;
  return isolated<ParsedFile>(
    { job: 'parse', data, format, ...(layout ? { layout } : {}), ...(transcript ? { transcript } : {}) },
    format,
    opts,
  );
}

/** A quick look at a PDF (parse/probe.ts), under a short time limit. */
export function probeIsolated(data: Uint8Array, opts: IsolateOptions = {}): Promise<Probe> {
  return isolated<Probe>({ job: 'probe', data, format: 'pdf' }, 'pdf', { timeoutSeconds: 20, memoryMb: 512, ...opts });
}

function isolated<T>(job: ReaderJob, format: FileFormat, opts: IsolateOptions): Promise<T> {
  const timeoutSeconds = opts.timeoutSeconds ?? config.parse.timeoutSeconds;
  const child = fork(ENTRY, [], {
    execArgv: execArgv(opts.memoryMb ?? config.parse.memoryMb),
    serialization: 'advanced',
    stdio: ['ignore', 'inherit', 'pipe', 'ipc'],
    env: withoutSecrets(),
  });
  // The process's log lines are passed on. What it says last is kept to tell running out of memory from
  // other deaths; V8's dump when it dies (heap statistics, a native stack) is kept but not passed on.
  let stderr = '';
  let dying = false;
  let outOfMemory = false;
  child.stderr?.on('data', (d: Buffer) => {
    const text = d.toString('utf-8');
    stderr = (stderr + text).slice(-4000);
    outOfMemory ||= OUT_OF_MEMORY.test(stderr);
    if (!dying && FATAL.test(text)) {
      dying = true;
      const before = text.slice(0, text.search(FATAL));
      if (before) process.stderr.write(before);
    } else if (!dying) process.stderr.write(d);
  });
  const groups = new Set<number>();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (err: Error | undefined, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const pid of groups) {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          /* already gone */
        }
      }
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      if (err) reject(err);
      else resolve(value!);
    };
    const timer = setTimeout(
      () => finish(new ParseFailure('failed', 'timeout', words.parse.parseTimedOut(timeoutSeconds))),
      timeoutSeconds * 1000,
    );
    child.on('message', (m: ReaderMessage) => {
      if (m.kind === 'process') {
        if (m.alive) groups.add(m.pid);
        else groups.delete(m.pid);
      } else if (m.kind === 'done') finish(undefined, m.parsed as T);
      else finish(revive(m.error));
    });
    child.once('error', (e) => finish(e));
    child.once('exit', (code, signal) => {
      // The output is read to its end before deciding why the process died.
      const decide = () => {
        if (settled) return;
        const memory = outOfMemory;
        log.warn('parse process ended', {
          format,
          code,
          signal,
          memory,
          stderr: dying ? undefined : stderr.trim().slice(-300) || undefined,
        });
        finish(
          memory
            ? new ParseFailure('failed', 'memory', words.parse.parseOutOfMemory)
            : new ParseFailure('failed', 'error', `${words.parse.noBody} (${signal ?? `exit ${code}`})`),
        );
      };
      if (child.stderr && !child.stderr.readableEnded) child.stderr.once('end', decide);
      else decide();
    });
    child.send(job, (e) => {
      if (e) finish(e);
    });
  });
}
