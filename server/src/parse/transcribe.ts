/**
 * What is said in a recording, as a transcription service hears it.
 *
 * The service is any that takes `POST /audio/transcriptions` as OpenAI defined it: OpenAI's own, Groq's, or a Whisper
 * model run beside this server (Speaches, vLLM, LocalAI). It is asked for the words and when each stretch of them was
 * said, and what it heard is read as captions are (parse/captions.ts): one paragraph for what is said without a break,
 * opened by its time, so that a page written from a meeting leads back to the moment in it.
 *
 * A service takes so many megabytes at once, so a recording goes in stretches that overlap (parse/recording.ts); of what
 * is heard twice, each half of the overlap is taken from the stretch that has more of its surroundings. The words are
 * kept by the file's checksum and the model: a file is read several times (its text, its profile, its quality), and is
 * listened to once. A stretch the service failed on is asked for again the next time, and only that one.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { config } from '../config.ts';
import { words } from '../content/index.ts';
import { mapLimit, Semaphore, sleep } from '../util/concurrency.ts';
import { errorMessage, log } from '../util/log.ts';
import type { CutLimits, Stretch, Taken } from './recording.ts';
import { ParseFailure } from './types.ts';

/** Words said in one go: seconds from the beginning of the recording, and who said them where the service tells voices apart. */
export interface Said {
  start: number;
  end: number;
  text: string;
  name?: string;
}

export interface Transcript {
  model: string;
  /** How long the recording is, where that is known. */
  seconds?: number;
  said: Said[];
  /** Stretches the service did not give the words of. */
  unheard: Array<{ from: number; to: number }>;
}

export const transcribeEnabled = (): boolean => !!(config.transcribe.baseUrl && config.transcribe.model);

/** How much two stretches have in common. A sentence is rarely longer, and what is said at a cut is whole in one of them. */
const SHARED_SECONDS = 20;
/** Stretches for a model that says no times: a minute, so that a page still leads back to the minute. */
const UNTIMED = { seconds: 60, shared: 5 };

const limitsFor = (untimed: boolean, seconds = config.transcribe.partMinutes * 60): CutLimits => ({
  bytes: config.transcribe.maxBytes,
  ...(untimed ? UNTIMED : { seconds, shared: Math.min(SHARED_SECONDS, seconds / 4) }),
});

interface Heard {
  text?: string;
  duration?: number;
  segments?: Array<{
    start?: number;
    end?: number;
    text?: string;
    speaker?: string;
    no_speech_prob?: number;
    avg_logprob?: number;
  }>;
}

/** Whisper's own rule for a stretch of silence it put words to. */
const imagined = (s: NonNullable<Heard['segments']>[number]) =>
  (s.no_speech_prob ?? 0) > 0.6 && (s.avg_logprob ?? 0) < -1;

/** The words of one stretch at their place in the recording. Services that give no times give the whole of it at once. */
export function saidIn(heard: Heard, stretch: Pick<Stretch, 'from' | 'to'>): Said[] {
  const out: Said[] = [];
  for (const s of heard.segments ?? []) {
    const text = (s.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text || imagined(s)) continue;
    // A model that lost its way says one thing over and over.
    if (out.at(-1)?.text === text && out.at(-2)?.text === text) continue;
    const start = stretch.from + (s.start ?? 0);
    out.push({ start, end: Math.max(start, stretch.from + (s.end ?? s.start ?? 0)), text, ...voice(s.speaker) });
  }
  const text = (heard.text ?? '').replace(/\s+/g, ' ').trim();
  if (!heard.segments?.length && text) out.push({ start: stretch.from, end: stretch.to, text });
  return out;
}
const voice = (name: string | undefined) => (name?.trim() ? { name: name.trim() } : {});

/** The letters of a text without what two hearings of the same words write differently, and where each stands. */
function letters(text: string): { plain: string; at: number[] } {
  const found = [...text.matchAll(/[\p{L}\p{N}]/gu)];
  return { plain: found.map((m) => m[0].toLowerCase()[0]).join(''), at: [...found.map((m) => m.index), text.length] };
}
/** As few letters as do not meet by chance: a syllable of Hangul says what two or three letters do. */
const same = (run: string) => run.length >= (/\p{Script=Latin}/u.test(run) ? 16 : 8);

/**
 * Where two hearings of the same few seconds meet: at the last word of the longest run both have. The first ends before
 * the place given for it, and the second begins with it; what stands behind it in the first, or before it in the second,
 * was cut short. `together` says whether two places may be the same moment: an agenda is read out in the same words again
 * and again. Undefined where they have too little in common to say.
 */
export function met(
  first: string,
  second: string,
  together: (at: number, inSecond: number) => boolean = () => true,
): [number, number] | undefined {
  const a = letters(first);
  const b = letters(second);
  let best = { n: 0, a: 0, b: 0 };
  let row: number[] = [];
  for (let i = 1; i <= a.plain.length; i++) {
    const next = new Array<number>(b.plain.length + 1).fill(0);
    for (let j = 1; j <= b.plain.length; j++) {
      if (a.plain[i - 1] !== b.plain[j - 1] || !together(a.at[i - 1]!, b.at[j - 1]!)) continue;
      next[j] = (row[j - 1] ?? 0) + 1;
      if (next[j]! > best.n) best = { n: next[j]!, a: i, b: j };
    }
    row = next;
  }
  if (!same(a.plain.slice(best.a - best.n, best.a))) return undefined;
  // Back to where a word begins in the second; writing without spaces has none, and goes back to where the two agree.
  let back = 1;
  while (back < best.n && !/\s/.test(second[b.at[best.b - back]! - 1] ?? '')) back++;
  return [a.at[best.a - back]!, b.at[best.b - back]!];
}

/** How much of the words at a cut may be of the seconds two stretches share, by how fast they were said: with room, for nobody speaks evenly. */
const sharedLetters = (said: readonly Said[], seconds: number) => {
  const spoken = said.reduce((sum, s) => sum + (s.end - s.start), 0);
  return Math.ceil((said.reduce((sum, s) => sum + s.text.length, 0) / Math.max(spoken, 1)) * seconds * 1.6) + 20;
};
const lengthOf = (said: readonly Said[]) => said.map((s) => s.text).join(' ').length;

/**
 * The stretches as one recording. A service tells when a sentence was said to the second, or only that it fell within half a
 * minute, so two stretches are joined by the words both have; where they have none in common (a noise, a silence), the
 * first is heard up to the middle of what they share and the next from there.
 */
export function together(parts: ReadonlyArray<{ from: number; to: number; said: readonly Said[] }>): Said[] {
  let out: Said[] = [];
  let heardTo = Number.NEGATIVE_INFINITY;
  for (const part of parts) {
    let next = [...part.said];
    if (heardTo > part.from) {
      const seconds = heardTo - part.from;
      const tail = out.filter((s) => s.end > part.from);
      const head = next.filter((s) => s.start < heardTo);
      const skipped = Math.max(0, lengthOf(tail) - sharedLetters(tail, seconds));
      const [whenLast, whenFirst] = [clockOf(tail), clockOf(head)];
      const at = met(
        tail
          .map((s) => s.text)
          .join(' ')
          .slice(skipped),
        head
          .map((s) => s.text)
          .join(' ')
          .slice(0, sharedLetters(head, seconds)),
        (inTail, inHead) => Math.abs(whenLast(skipped + inTail) - whenFirst(inHead)) < SAME_MOMENT,
      );
      if (at) {
        out = [...out.slice(0, out.length - tail.length), ...upTo(tail, skipped + at[0])];
        next = [...from(head, at[1]), ...next.slice(head.length)];
      } else {
        const middle = (part.from + heardTo) / 2;
        const isBefore = (s: Said) => (s.start + s.end) / 2 < middle;
        out = out.filter(isBefore);
        next = next.filter((s) => !isBefore(s));
      }
    }
    out.push(...next);
    heardTo = part.to;
  }
  return out;
}
/** When about the letter at a place was said, going evenly through each sentence. */
function clockOf(said: readonly Said[]): (at: number) => number {
  const ends: number[] = [];
  for (const s of said) ends.push((ends.at(-1) ?? 0) + s.text.length + 1);
  return (at) => {
    const i = Math.max(
      0,
      ends.findIndex((end) => at < end),
    );
    const s = said[i]!;
    return s.start + ((at - (ends[i - 1] ?? 0)) / s.text.length) * (s.end - s.start);
  };
}
/** How far apart, in seconds, two hearings of one word may put it when each knows only its sentence's times. */
const SAME_MOMENT = 6;

/** What was said, joined by spaces, up to a place in it and from one. */
function upTo(said: readonly Said[], at: number): Said[] {
  let begins = 0;
  return said.flatMap((s) => {
    const text = s.text.slice(0, Math.max(0, at - begins)).trim();
    begins += s.text.length + 1;
    return text ? [{ ...s, text }] : [];
  });
}
function from(said: readonly Said[], at: number): Said[] {
  let begins = 0;
  return said.flatMap((s) => {
    const cut = Math.max(0, at - begins);
    const text = s.text.slice(cut).trim();
    // The words left of a sentence begin about as far into it as they stand.
    const start = s.start + (s.end - s.start) * Math.min(1, cut / s.text.length);
    begins += s.text.length + 1;
    return text ? [{ ...s, start, text }] : [];
  });
}

const TRIES = 3;
/** Answers another try may change: too many requests, and a service that is starting or fell over. */
const PASSING = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
const atOnce = new Semaphore(() => config.transcribe.concurrency);

/** Whether the model says when each thing was said. Known to be otherwise once it has refused to, or left it out. */
let untimed = false;
/** Longer than this, a stretch heard without times is cut again rather than kept (UNTIMED). */
const KEPT_UNTIMED = 90;
class NoTimes extends Error {}

async function ask(stretch: Stretch, format: 'verbose_json' | 'json'): Promise<Response> {
  const form = new FormData();
  form.append('file', new Blob([stretch.data as Uint8Array<ArrayBuffer>]), stretch.name);
  form.append('model', config.transcribe.model!);
  form.append('response_format', format);
  if (config.transcribe.language) form.append('language', config.transcribe.language);
  return fetch(`${config.transcribe.baseUrl!.replace(/\/+$/, '')}/audio/transcriptions`, {
    method: 'POST',
    body: form,
    headers: config.transcribe.apiKey ? { authorization: `Bearer ${config.transcribe.apiKey}` } : {},
    signal: AbortSignal.timeout(config.transcribe.timeoutMs),
  });
}

/** What the service hears in one stretch. Throws where it hears nothing of it after a few tries. */
export async function listen(stretch: Stretch): Promise<Said[]> {
  for (let tries = 1; ; tries++) {
    try {
      let res = await ask(stretch, untimed ? 'json' : 'verbose_json');
      if (res.status === 400 && !untimed) {
        const why = (await res.text()).slice(0, 300);
        res = await ask(stretch, 'json');
        if (!res.ok) throw new Refused(400, why);
      }
      if (!res.ok) throw new Refused(res.status, (await res.text()).slice(0, 300));
      const heard = (await res.json()) as Heard;
      if (!heard.segments?.length && heard.text?.trim()) {
        if (!untimed) log.info('the transcription model says no times', { model: config.transcribe.model });
        untimed = true;
        if (stretch.to - stretch.from > KEPT_UNTIMED) throw new NoTimes();
      }
      return saidIn(heard, stretch);
    } catch (e) {
      if (e instanceof NoTimes) throw e;
      const passing = !(e instanceof Refused) || PASSING.has(e.status);
      if (!passing || tries >= TRIES) throw e;
      await sleep(1000 * 4 ** (tries - 1));
    }
  }
}
class Refused extends Error {
  constructor(
    readonly status: number,
    said: string,
  ) {
    super(`transcription service: ${status} ${said}`);
  }
}

/** The transcript kept for a file, and the stretches of it that were heard. */
interface Kept {
  model: string;
  seconds?: number;
  parts: Array<{ from: number; to: number; said?: Said[] }>;
}

/**
 * The words of a recording, from what is kept for the file or from the service. `take` takes the file apart, in a process
 * of its own; it is asked only where something has yet to be heard.
 */
export async function transcriptOf(data: Uint8Array, take: (limits: CutLimits) => Promise<Taken>): Promise<Transcript> {
  const sha = createHash('sha256').update(data).digest('hex');
  // What was heard of the file before, whichever way it was cut then.
  const before = { timed: await keptAt(pathOf(sha, false)), untimed: await keptAt(pathOf(sha, true)) };
  for (const kept of [before.timed, before.untimed]) if (kept?.parts.every((p) => p.said)) return transcript(kept);
  try {
    return await heardNow(sha, take, untimed, untimed ? before.untimed : before.timed);
  } catch (e) {
    if (!(e instanceof NoTimes)) throw e;
    return heardNow(sha, take, true, before.untimed);
  }
}

function pathOf(sha: string, cutUntimed: boolean): string {
  const { model, language } = config.transcribe;
  const asked = `${model}|${language ?? ''}|${JSON.stringify(limitsFor(cutUntimed))}`;
  const key = createHash('sha256').update(asked).digest('hex').slice(0, 16);
  return resolve(config.dataDir, 'transcripts', sha.slice(0, 2), `${sha}-${key}.json`);
}

const keptAt = (path: string): Promise<Kept | undefined> =>
  readFile(path, 'utf8').then(
    (text) => JSON.parse(text) as Kept,
    () => undefined,
  );

/** The stretches the service has yet to be asked for, asked for and kept. */
async function heardNow(
  sha: string,
  take: (limits: CutLimits) => Promise<Taken>,
  cutUntimed: boolean,
  kept: Kept | undefined,
): Promise<Transcript> {
  const taken = await take(limitsFor(cutUntimed));
  if (!taken.stretches.length)
    throw new ParseFailure(
      'failed',
      'recording_too_large',
      words.parse.recordingTooLarge(Math.round(config.transcribe.maxBytes / 1024 / 1024)),
    );
  let refused: unknown;
  const parts = await mapLimit(taken.stretches, config.transcribe.concurrency, async (stretch) => {
    const { from, to } = stretch;
    const before = kept?.parts.find((p) => p.from === from && p.to === to && p.said);
    if (before) return before;
    try {
      return { from, to, said: await atOnce.run(() => listen(stretch)) };
    } catch (e) {
      if (!(refused instanceof NoTimes)) refused = e;
      if (!(e instanceof NoTimes))
        log.warn('a stretch of a recording was not heard', { from, to, error: errorMessage(e) });
      return { from, to };
    }
  });
  if (refused instanceof NoTimes) throw refused;
  const now: Kept = { model: config.transcribe.model!, ...(taken.seconds ? { seconds: taken.seconds } : {}), parts };
  if (parts.some((p) => 'said' in p && p.said)) await keep(pathOf(sha, cutUntimed), now);
  // Nothing heard of any of it: the service is away, or cannot open such a file. The task is tried again, and says why.
  else throw refused instanceof Error ? refused : new Error('transcription service: no answer');
  return transcript(now);
}

const transcript = ({ model, seconds, parts }: Kept): Transcript => {
  const said = together(parts.flatMap((p) => (p.said ? [{ ...p, said: p.said }] : [])));
  const length = seconds ?? said.at(-1)?.end;
  return {
    model,
    ...(length ? { seconds: length } : {}),
    said,
    unheard: parts.filter((p) => !p.said).map(({ from, to }) => ({ from, to })),
  };
};

/** Written aside and moved into place whole, as a layout is (parse/layout.ts). */
async function keep(path: string, kept: Kept): Promise<void> {
  try {
    const aside = `${path}.${process.pid}.${Date.now()}.tmp`;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(aside, JSON.stringify(kept));
    await rename(aside, path);
  } catch (e) {
    log.warn('transcript not kept', { error: errorMessage(e) });
  }
}
