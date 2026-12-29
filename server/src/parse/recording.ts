/**
 * The sound of a recording, taken apart so that a transcription service can take it in.
 *
 * Nothing here decodes sound. A service takes one file of so many megabytes, and a meeting of two hours is more than that;
 * the video of it is mostly picture. So the sound is lifted out of the file as it is stored, frame by frame, and set into
 * files of its own, each a stretch of the recording a little longer than its share: what is said across a cut is whole in
 * one of the two (parse/transcribe.ts puts them together). MP4 and its kin (M4A, MOV), MP3, WAV and AAC are taken apart;
 * any other kind goes to the service as it came.
 */

/** A stretch of a recording, as a file of its own. Seconds from the beginning. */
export interface Stretch {
  from: number;
  to: number;
  data: Uint8Array;
  /** The name it is sent under: services go by it. */
  name: string;
}

/** Sound that can be cut: how long it is, how much of it there is, and any stretch of it as a file. */
interface Sound {
  seconds: number;
  bytes: number;
  cut: (from: number, to: number) => Pick<Stretch, 'data' | 'name'>;
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

function joined(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Frames one after another, each of a size and a length of time of its own. */
interface Frames {
  at: number[];
  size: number[];
  /** When each begins, in seconds, and the end of the last. */
  time: number[];
}

function framesSound(b: Uint8Array, f: Frames, name: string): Sound | undefined {
  const n = f.at.length;
  if (!n) return undefined;
  const from = (t: number) => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (f.time[mid + 1]! <= t) lo = mid + 1;
      else hi = mid;
    }
    return Math.min(lo, n - 1);
  };
  return {
    seconds: f.time[n]!,
    bytes: f.size.reduce((sum, s) => sum + s, 0),
    cut: (start, end) => {
      const parts: Uint8Array[] = [];
      for (let i = from(start); i < n && f.time[i]! < end; i++) parts.push(b.subarray(f.at[i]!, f.at[i]! + f.size[i]!));
      return { data: joined(parts), name };
    },
  };
}

const MP3_KBPS = [
  // MPEG 1, layers II and III; MPEG 2 and 2.5, layers II and III.
  [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];
const MP3_HZ = [44_100, 48_000, 32_000];

/** The MP3 frame whose header stands at `at`: how long it is, in bytes and in seconds. */
export function mp3Frame(b: Uint8Array, at: number): { size: number; seconds: number } | undefined {
  if (at + 4 > b.length || b[at] !== 0xff || (b[at + 1]! & 0xe0) !== 0xe0) return undefined;
  const version = (b[at + 1]! >> 3) & 3;
  const layer = (b[at + 1]! >> 1) & 3;
  const rate = b[at + 2]! >> 4;
  const hz = (b[at + 2]! >> 2) & 3;
  if (version === 1 || (layer !== 1 && layer !== 2) || rate === 0 || rate === 15 || hz === 3) return undefined;
  const first = version === 3;
  const kbps = MP3_KBPS[first ? (layer === 2 ? 0 : 1) : 2]![rate]!;
  const sampleRate = MP3_HZ[hz]! / (first ? 1 : version === 2 ? 2 : 4);
  const samples = first || layer === 2 ? 1152 : 576;
  const size = Math.floor((samples / 8) * ((kbps * 1000) / sampleRate)) + ((b[at + 2]! >> 1) & 1);
  return { size, seconds: samples / sampleRate };
}

/** Where the sound begins after an ID3 tag, whose size is written seven bits to a byte. */
const afterTag = (b: Uint8Array): number =>
  ascii(b, 0, 3) === 'ID3' && b.length > 10
    ? 10 + ((b[6]! & 127) << 21) + ((b[7]! & 127) << 14) + ((b[8]! & 127) << 7) + (b[9]! & 127)
    : 0;

/** The frame of an AAC stream (ADTS) at `at`. */
const AAC_HZ = [96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8000, 7350];
export function aacFrame(b: Uint8Array, at: number): { size: number; seconds: number } | undefined {
  if (at + 7 > b.length || b[at] !== 0xff || (b[at + 1]! & 0xf6) !== 0xf0) return undefined;
  const hz = AAC_HZ[(b[at + 2]! >> 2) & 15];
  const size = ((b[at + 3]! & 3) << 11) | (b[at + 4]! << 3) | (b[at + 5]! >> 5);
  return hz && size > 7 ? { size, seconds: (1024 * ((b[at + 6]! & 3) + 1)) / hz } : undefined;
}

function streamed(b: Uint8Array, read: typeof mp3Frame, name: string): Sound | undefined {
  const f: Frames = { at: [], size: [], time: [0] };
  let at = afterTag(b);
  // Junk between frames is stepped over, and a file that is mostly junk is no such stream.
  let junk = 0;
  while (at + 4 <= b.length && junk < 65_536) {
    const frame = read(b, at);
    if (!frame || frame.size < 4) {
      at++;
      junk++;
      continue;
    }
    if (at + frame.size > b.length) break;
    f.at.push(at);
    f.size.push(frame.size);
    f.time.push(f.time.at(-1)! + frame.seconds);
    at += frame.size;
  }
  return framesSound(b, f, name);
}

/** A WAV file: the same header over any stretch of its samples. */
function wav(b: Uint8Array): Sound | undefined {
  const v = view(b);
  let fmt: Uint8Array | undefined;
  for (let at = 12; at + 8 <= b.length; ) {
    const id = ascii(b, at, 4);
    const size = v.getUint32(at + 4, true);
    if (id === 'fmt ') fmt = b.subarray(at + 8, at + 8 + size);
    if (id === 'data' && fmt && fmt.length >= 16) {
      const f = view(fmt);
      const rate = f.getUint32(8, true);
      const block = f.getUint16(12, true);
      if (!rate || !block) return undefined;
      // A recorder that was cut off leaves the size it hoped for.
      const data = b.subarray(at + 8, Math.min(b.length, at + 8 + size));
      const head = fmt;
      const place = (t: number) => Math.min(data.length, Math.floor((t * rate) / block) * block);
      return {
        seconds: data.length / rate,
        bytes: data.length,
        cut: (from, to) => {
          const sound = data.subarray(place(from), place(to));
          const out = joined([new Uint8Array(20 + head.length + 8), sound]);
          const o = view(out);
          out.set(Buffer.from('RIFF'), 0);
          o.setUint32(4, out.length - 8, true);
          out.set(Buffer.from('WAVEfmt '), 8);
          o.setUint32(16, head.length, true);
          out.set(head, 20);
          out.set(Buffer.from('data'), 20 + head.length);
          o.setUint32(24 + head.length, sound.length, true);
          return { data: out, name: 'part.wav' };
        },
      };
    }
    at += 8 + size + (size % 2);
  }
  return undefined;
}

/** The boxes of an MP4 between two places: what each is and where its content begins and ends. */
function* boxes(b: Uint8Array, from: number, to: number): Generator<{ type: string; from: number; to: number }> {
  const v = view(b);
  for (let at = from; at + 8 <= to; ) {
    const short = v.getUint32(at);
    const long = short === 1 && at + 16 <= to;
    const size = long ? Number(v.getBigUint64(at + 8)) : short === 0 ? to - at : short;
    if (size < 8 || at + size > to) return;
    yield { type: ascii(b, at + 4, 4), from: at + (long ? 16 : 8), to: at + size };
    at += size;
  }
}
const boxIn = (b: Uint8Array, within: { from: number; to: number } | undefined, type: string) =>
  within ? [...boxes(b, within.from, within.to)].find((x) => x.type === type) : undefined;

/** Sound an MP4 may hold that a copy of its frames plays as it is. */
const COPIED = new Set(['mp4a', 'alac', 'Opus', 'fLaC', 'samr', 'sawb']);

/** Numbers as an MP4 writes them. A long list is not spread into arguments, which a call takes only so many of. */
function numbers(n: readonly number[]): Uint8Array {
  const out = new Uint8Array(n.length * 4);
  const v = view(out);
  for (let i = 0; i < n.length; i++) v.setUint32(i * 4, n[i]!);
  return out;
}
const u32 = (...n: number[]) => numbers(n);
const box = (type: string, ...content: Uint8Array[]) => {
  const inner = joined(content);
  return joined([u32(inner.length + 8), Buffer.from(type), inner]);
};
/** The size a box is drawn at: none turned, none moved. */
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

interface Track {
  scale: number;
  described: Uint8Array;
  frames: Frames;
  /** How long each frame is, in the track's own units. */
  lasts: number[];
}

/** An M4A of these frames of a track. */
function m4a(b: Uint8Array, t: Track, first: number, end: number): Uint8Array {
  const sizes = t.frames.size.slice(first, end);
  const lasts = t.lasts.slice(first, end);
  const length = lasts.reduce((sum, n) => sum + n, 0);
  const ms = Math.round((length / t.scale) * 1000);
  const runs: number[] = [];
  for (const n of lasts) {
    if (runs.at(-1) === n) runs[runs.length - 2]!++;
    else runs.push(1, n);
  }
  const head = box('ftyp', Buffer.from('M4A '), u32(512), Buffer.from('M4A isommp42'));
  const moov = (soundAt: number) =>
    box(
      'moov',
      box('mvhd', u32(0, 0, 0, 1000, ms, 0x10000, 0x01000000, 0, 0), MATRIX, u32(0, 0, 0, 0, 0, 0, 2)),
      box(
        'trak',
        box('tkhd', u32(7, 0, 0, 1, 0, ms, 0, 0, 0, 0x01000000), MATRIX, u32(0, 0)),
        box(
          'mdia',
          box('mdhd', u32(0, 0, 0, t.scale, length, 0x55c40000)),
          box('hdlr', u32(0, 0), Buffer.from('soun'), u32(0, 0, 0), new Uint8Array(1)),
          box(
            'minf',
            box('smhd', u32(0, 0)),
            box('dinf', box('dref', u32(0, 1), box('url ', u32(1)))),
            box(
              'stbl',
              box('stsd', t.described),
              box('stts', u32(0, runs.length / 2), numbers(runs)),
              box('stsc', u32(0, 1, 1, sizes.length, 1)),
              box('stsz', u32(0, 0, sizes.length), numbers(sizes)),
              box('stco', u32(0, 1, soundAt)),
            ),
          ),
        ),
      ),
    );
  const soundAt = head.length + moov(0).length + 8;
  const sound = sizes.map((size, i) => b.subarray(t.frames.at[first + i]!, t.frames.at[first + i]! + size));
  return joined([head, moov(soundAt), box('mdat', joined(sound))]);
}

/** The track of sound in an MP4, its frames where they lie. Undefined where it has none, or keeps them another way. */
function soundTrack(b: Uint8Array): Track | undefined {
  const v = view(b);
  const moov = boxIn(b, { from: 0, to: b.length }, 'moov');
  if (!moov) return undefined;
  for (const trak of boxes(b, moov.from, moov.to)) {
    if (trak.type !== 'trak') continue;
    const mdia = boxIn(b, trak, 'mdia');
    const hdlr = boxIn(b, mdia, 'hdlr');
    const mdhd = boxIn(b, mdia, 'mdhd');
    if (!hdlr || !mdhd || ascii(b, hdlr.from + 8, 4) !== 'soun') continue;
    const stbl = boxIn(b, boxIn(b, mdia, 'minf'), 'stbl');
    const [stsd, stts, stsc, stsz, stco, co64] = ['stsd', 'stts', 'stsc', 'stsz', 'stco', 'co64'].map((type) =>
      boxIn(b, stbl, type),
    );
    if (!stsd || !stts || !stsc || !stsz || !(stco || co64) || !COPIED.has(ascii(b, stsd.from + 12, 4))) continue;
    const scale = v.getUint32(mdhd.from + (b[mdhd.from] === 1 ? 20 : 12));
    const count = v.getUint32(stsz.from + 8);
    const same = v.getUint32(stsz.from + 4);
    // A recording made of fragments has no list of its frames here.
    if (!scale || !count || (same ? count * same > b.length : stsz.from + 12 + count * 4 > stsz.to)) continue;
    const frames: Frames = { at: [], size: [], time: [0] };
    const lasts: number[] = [];
    let when = 0;
    for (let i = 0, left = 0, last = 0, run = 0; i < count; i++) {
      while (!left && run < v.getUint32(stts.from + 4)) {
        left = v.getUint32(stts.from + 8 + run * 8);
        last = v.getUint32(stts.from + 12 + run * 8);
        run++;
      }
      if (left) left--;
      lasts.push(last);
      when += last;
      frames.time.push(when / scale);
      frames.size.push(same || v.getUint32(stsz.from + 12 + i * 4));
    }
    const where = (stco ?? co64)!;
    const chunks = v.getUint32(where.from + 4);
    const runs = v.getUint32(stsc.from + 4);
    for (let chunk = 0, run = 0; chunk < chunks && frames.at.length < count; chunk++) {
      while (run + 1 < runs && v.getUint32(stsc.from + 8 + (run + 1) * 12) <= chunk + 1) run++;
      let at = stco ? v.getUint32(where.from + 8 + chunk * 4) : Number(v.getBigUint64(where.from + 8 + chunk * 8));
      for (let k = v.getUint32(stsc.from + 12 + run * 12); k > 0 && frames.at.length < count; k--) {
        frames.at.push(at);
        at += frames.size[frames.at.length - 1]!;
      }
    }
    const whole = frames.at.length === count && frames.at.every((at, i) => at + frames.size[i]! <= b.length);
    if (whole) return { scale, described: b.slice(stsd.from, stsd.to), frames, lasts };
  }
  return undefined;
}

function mp4(b: Uint8Array): Sound | undefined {
  const track = soundTrack(b);
  if (!track) return undefined;
  const { time, size } = track.frames;
  const place = (t: number) => {
    const i = time.findIndex((begins) => begins >= t);
    return i < 0 ? size.length : Math.min(i, size.length);
  };
  return {
    seconds: time.at(-1)!,
    bytes: size.reduce((sum, s) => sum + s, 0),
    cut: (from, to) => ({ data: m4a(b, track, Math.max(0, place(from)), place(to)), name: 'part.m4a' }),
  };
}

/** What a recording is by how it begins: the kinds a transcription service knows, and what their files are called. */
export function sniffRecording(b: Uint8Array): { ext: string; video: boolean } | undefined {
  const tag = ascii(b, 0, 4);
  if (tag === 'RIFF' && ascii(b, 8, 4) === 'WAVE') return { ext: 'wav', video: false };
  if (tag === 'RIFF' && ascii(b, 8, 4) === 'AVI ') return { ext: 'avi', video: true };
  if (tag === 'OggS') return { ext: 'ogg', video: false };
  if (tag === 'fLaC') return { ext: 'flac', video: false };
  if (ascii(b, 0, 5) === '#!AMR') return { ext: 'amr', video: false };
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3)
    return { ext: ascii(b, 0, 64).includes('matroska') ? 'mkv' : 'webm', video: true };
  if (ascii(b, 4, 4) === 'ftyp' || ascii(b, 4, 4) === 'moov' || ascii(b, 4, 4) === 'wide') {
    const brand = ascii(b, 8, 4);
    return { ext: /^M4[AB]/.test(brand) ? 'm4a' : brand === 'qt  ' ? 'mov' : 'mp4', video: !/^M4[AB]/.test(brand) };
  }
  const at = afterTag(b);
  // One frame's mark comes up by chance in any bytes; three that follow each other do not.
  const follow = (read: typeof mp3Frame) => {
    let place = at;
    for (let i = 0; i < 3; i++) {
      const frame = read(b, place);
      if (!frame) return false;
      place += frame.size;
    }
    return true;
  };
  if (follow(aacFrame)) return { ext: 'aac', video: false };
  if (follow(mp3Frame) || (at > 0 && streamed(b.subarray(0, at + 262_144), mp3Frame, '')))
    return { ext: 'mp3', video: false };
  return undefined;
}

function soundOf(b: Uint8Array): Sound | undefined {
  const kind = sniffRecording(b)?.ext;
  if (kind === 'wav') return wav(b);
  if (kind === 'mp3') return streamed(b, mp3Frame, 'part.mp3');
  if (kind === 'aac') return streamed(b, aacFrame, 'part.aac');
  if (kind === 'mp4' || kind === 'm4a' || kind === 'mov') return mp4(b);
  return undefined;
}

export interface CutLimits {
  /** The most a stretch may weigh. */
  bytes: number;
  /** How long a stretch is, before what it shares with the next. */
  seconds: number;
  /** How much two stretches that follow each other have in common. */
  shared: number;
}

/** What is sent of a recording: its sound in stretches, or the file as it is where it cannot be taken apart. */
export interface Taken {
  /** The length of the recording, where it can be told without decoding it. */
  seconds?: number;
  stretches: Stretch[];
}

export function takeApart(b: Uint8Array, limits: CutLimits): Taken {
  const kind = sniffRecording(b);
  let sound: Sound | undefined;
  try {
    sound = soundOf(b);
  } catch {
    // A file cut short, or put together some other way: the service may still make something of it.
  }
  if (!sound?.seconds)
    return {
      stretches: b.length <= limits.bytes ? [{ from: 0, to: 0, data: b, name: `recording.${kind?.ext ?? 'mp3'}` }] : [],
    };
  const { seconds } = sound;
  // Of a video only the sound goes; a sound file that is small enough goes as it came.
  if (!kind?.video && b.length <= limits.bytes && seconds <= limits.seconds + limits.shared)
    return { seconds, stretches: [{ from: 0, to: seconds, data: b, name: `recording.${kind?.ext}` }] };
  const rate = sound.bytes / seconds;
  const fits = (limits.bytes * 0.9) / rate - limits.shared;
  const length = Math.max(limits.shared, Math.min(limits.seconds, fits));
  const stretches: Stretch[] = [];
  for (let from = 0; from < seconds; from += length) {
    const to = Math.min(seconds, from + length + limits.shared);
    stretches.push({ from, to, ...sound.cut(from, to) });
    if (to >= seconds) break;
  }
  return { seconds, stretches };
}
