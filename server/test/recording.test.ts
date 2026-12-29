/**
 * What is said in a recording (parse/recording.ts, parse/transcribe.ts): the sound taken apart into files a service
 * takes, the words put together from stretches that overlap, kept by the file, and asked for again only where nothing was
 * heard. A stand-in for a transcription service answers on a local port.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.ts';
import { detectFormat } from '../src/parse/index.ts';
import { parseIsolated } from '../src/parse/isolate.ts';
import { mp3Frame, sniffRecording, takeApart } from '../src/parse/recording.ts';
import { formatSpec, readable } from '../src/parse/registry.ts';
import { met, saidIn, together } from '../src/parse/transcribe.ts';

const text = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));
const be = (...n: number[]) => {
  const b = Buffer.alloc(n.length * 4);
  for (const [i, x] of n.entries()) b.writeUInt32BE(x, i * 4);
  return new Uint8Array(b);
};
const together8 = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));

/** A WAV of so many seconds at 1,000 samples a second, a byte each; each sample says which second it is of. */
function wavOf(seconds: number): Uint8Array {
  const b = Buffer.alloc(44 + seconds * 1000);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8, 'latin1');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(1000, 24);
  b.writeUInt32LE(1000, 28);
  b.writeUInt16LE(1, 32);
  b.writeUInt16LE(8, 34);
  b.write('data', 36, 'latin1');
  b.writeUInt32LE(seconds * 1000, 40);
  for (let i = 0; i < seconds * 1000; i++) b[44 + i] = Math.floor(i / 1000);
  return new Uint8Array(b);
}

/** Frames of an MP3 of 32 kbit/s at 16,000 samples a second (MPEG 2, layer III): 144 bytes and 36 ms each. */
function mp3Of(frames: number): Uint8Array {
  const b = new Uint8Array(frames * 144);
  for (let i = 0; i < frames; i++) {
    b.set([0xff, 0xf3, 0x48, 0xc0], i * 144);
    b[i * 144 + 4] = i % 251;
  }
  return b;
}

const box = (type: string, ...content: Uint8Array[]) => {
  const inner = together8(...content);
  return together8(be(inner.length + 8), text(type), inner);
};

/** A video as a camera writes one: a track of pictures, then one of sound in chunks between them, the index at the end. */
function videoOf(frames: number, { long = false } = {}): Uint8Array {
  const size = (i: number) => 20 + (i % 7);
  const head = box('ftyp', text('isom'), be(512), text('isomavc1'));
  const chunks: Uint8Array[] = [];
  const at: number[] = [];
  let place = head.length + 8;
  for (let i = 0; i < frames; i += 5) {
    const picture = new Uint8Array(400).fill(0xee);
    const sound = together8(
      ...Array.from({ length: Math.min(5, frames - i) }, (_, k) => new Uint8Array(size(i + k)).fill((i + k) % 256)),
    );
    place += picture.length;
    at.push(place);
    place += sound.length;
    chunks.push(picture, sound);
  }
  const rest = frames % 5;
  const track = (kind: string, ...stbl: Uint8Array[]) =>
    box(
      'trak',
      box('tkhd', new Uint8Array(84)),
      box(
        'mdia',
        box('mdhd', be(0, 0, 0, 1000, frames * 100, 0)),
        box('hdlr', be(0, 0), text(kind), be(0, 0, 0), new Uint8Array(1)),
        box('minf', box('stbl', ...stbl)),
      ),
    );
  const moov = box(
    'moov',
    box('mvhd', new Uint8Array(100)),
    track('vide', box('stsd', be(0, 1, 16), text('avc1'), be(0))),
    track(
      'soun',
      box('stsd', be(0, 1, 16), text('mp4a'), be(1)),
      box('stts', be(0, 1, frames, 100)),
      rest ? box('stsc', be(0, 2, 1, 5, 1, at.length, rest, 1)) : box('stsc', be(0, 1, 1, 5, 1)),
      box('stsz', be(0, 0, frames, ...Array.from({ length: frames }, (_, i) => size(i)))),
      long ? box('co64', be(0, at.length, ...at.flatMap((n) => [0, n]))) : box('stco', be(0, at.length, ...at)),
    ),
  );
  return together8(head, box('mdat', ...chunks), moov);
}

describe('a recording taken apart', () => {
  it('knows a recording by how it begins, whatever it is called', () => {
    expect(sniffRecording(wavOf(1))).toEqual({ ext: 'wav', video: false });
    expect(sniffRecording(mp3Of(4))).toEqual({ ext: 'mp3', video: false });
    expect(sniffRecording(videoOf(4))).toEqual({ ext: 'mp4', video: true });
    expect(sniffRecording(text('OggS\0\x02'))).toEqual({ ext: 'ogg', video: false });
    expect(sniffRecording(text('Minutes of the harbour board, 4 May'))).toBeUndefined();
    expect(detectFormat(wavOf(1), 'meeting')).toBe('audio');
    expect(detectFormat(videoOf(4), 'board.mp4')).toBe('video');
    // The app that records a voice may say "mp4" of a file with nothing but sound; the name knows better.
    expect(detectFormat(videoOf(4), 'memo.m4a')).toBe('audio');
    expect(detectFormat(text('RIFF is how a WAV file begins.'), 'notes.md')).toBe('md');
  });

  it('cuts a WAV into files that play by themselves, each sharing its end with the next', () => {
    const { seconds, stretches } = takeApart(wavOf(100), { bytes: 1e6, seconds: 40, shared: 10 });
    expect(seconds).toBe(100);
    expect(stretches.map((s) => [s.from, s.to])).toEqual([
      [0, 50],
      [40, 90],
      [80, 100],
    ]);
    const second = Buffer.from(stretches[1]!.data);
    expect(second.readUInt32LE(40)).toBe(50_000);
    expect([second[44], second.at(-1)]).toEqual([40, 89]);
    expect(takeApart(stretches[1]!.data, { bytes: 1e6, seconds: 100, shared: 10 }).seconds).toBe(50);
  });

  it('keeps each piece under what the service takes, however long the recording', () => {
    const { stretches } = takeApart(wavOf(200), { bytes: 40_000, seconds: 900, shared: 5 });
    expect(stretches.length).toBeGreaterThan(5);
    expect(Math.max(...stretches.map((s) => s.data.length))).toBeLessThanOrEqual(40_000);
    expect(stretches.at(-1)!.to).toBe(200);
  });

  it('cuts an MP3 between its frames, behind the tag players put before them', () => {
    expect(mp3Frame(mp3Of(1), 0)).toEqual({ size: 144, seconds: 0.036 });
    const tag = new Uint8Array(10 + 300);
    tag.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 2, 44]);
    const { seconds, stretches } = takeApart(together8(tag, mp3Of(1000)), { bytes: 1e6, seconds: 10, shared: 2 });
    expect(seconds).toBeCloseTo(36);
    expect(stretches).toHaveLength(4);
    for (const s of stretches) {
      expect(s.data.length % 144).toBe(0);
      expect(sniffRecording(s.data)?.ext).toBe('mp3');
    }
  });

  it.each([{ long: false }, { long: true }])('lifts the sound out of a video, without its pictures (%o)', (o) => {
    const video = videoOf(503, o);
    const { seconds, stretches } = takeApart(video, { bytes: 1e6, seconds: 20, shared: 2 });
    expect(seconds).toBeCloseTo(50.3);
    expect(stretches.map((s) => s.name)).toEqual(['part.m4a', 'part.m4a', 'part.m4a']);
    // Taken apart again, the second piece holds the frames that were at its place, whole and in order.
    const again = takeApart(stretches[1]!.data, { bytes: 1, seconds: 0.1, shared: 0 });
    expect(again.seconds).toBeCloseTo(22);
    const bytes = Buffer.from(stretches[1]!.data);
    const sound = bytes.subarray(bytes.indexOf('mdat') + 4);
    expect([sound[0], sound.at(-1)]).toEqual([200, 419 % 256]);
    expect(sound.includes(0xee) && !sound.subarray(0, 400).includes(0xee)).toBe(true);
  });

  it('sends a kind it cannot cut as it came, and none of it when it is too large', () => {
    const ogg = together8(text('OggS'), new Uint8Array(5000));
    expect(takeApart(ogg, { bytes: 6000, seconds: 60, shared: 5 }).stretches).toMatchObject([
      { name: 'recording.ogg' },
    ]);
    expect(takeApart(ogg, { bytes: 4000, seconds: 60, shared: 5 }).stretches).toEqual([]);
    // An index that points outside the file is not followed.
    const cut = videoOf(100);
    expect(takeApart(cut.subarray(0, cut.length - 300), { bytes: 1e6, seconds: 60, shared: 5 }).stretches).toHaveLength(
      1,
    );
  });
});

describe('the words of a recording', () => {
  it('leaves out what a model put to silence, and what it said over and over', () => {
    const said = saidIn(
      {
        segments: [
          { start: 0, end: 2, text: ' The kilns are closed. ' },
          { start: 2, end: 9, text: 'Thank you for watching', no_speech_prob: 0.9, avg_logprob: -1.4 },
          ...Array.from({ length: 6 }, (_, i) => ({ start: 9 + i, end: 10 + i, text: 'and then' })),
        ],
      },
      { from: 100, to: 120 },
    );
    expect(said.map((s) => [s.start, s.text])).toEqual([
      [100, 'The kilns are closed.'],
      [109, 'and then'],
      [110, 'and then'],
    ]);
  });

  it('says once what two stretches both hear, by the words where they agree and by the time where they do not', () => {
    const at = (start: number, end: number, text: string) => ({ start, end, text });
    // A service that knows only the half minute a sentence fell in.
    const coarse = together([
      {
        from: 0,
        to: 60,
        said: [at(0, 30, 'Item one is the roof.'), at(30, 60, 'Item two is the second kiln, which opens on Mon')],
      },
      {
        from: 40,
        to: 100,
        said: [at(40, 70, 'the second kiln, which opens on Monday at nine.'), at(70, 100, 'Item three is lunch.')],
      },
    ]);
    expect(coarse.map((s) => s.text).join(' ')).toBe(
      'Item one is the roof. Item two is the second kiln, which opens on Monday at nine. Item three is lunch.',
    );
    expect(coarse.map((s) => Math.round(s.start))).toEqual([0, 30, 60, 70]);
    const unlike = together([
      { from: 0, to: 60, said: [at(10, 12, 'first'), at(44, 46, 'twice'), at(57, 59, 'cut sh')] },
      { from: 40, to: 100, said: [at(41, 43, 'ut'), at(44, 46, 'twice'), at(56, 58, 'cut short'), at(80, 82, 'last')] },
    ]);
    expect(unlike.map((s) => s.text)).toEqual(['first', 'twice', 'cut short', 'last']);
  });

  it('meets at a word both have, whatever stops and capitals they write', () => {
    const joined = (a: string, b: string) => {
      const at = met(a, b);
      return at && [a.slice(0, at[0]), b.slice(at[1])];
    };
    expect(
      joined('The glaze is from Vale. We open the second kiln on Mon', 'the second kiln, on Monday at nine.'),
    ).toEqual(['The glaze is from Vale. We open the second kiln on ', 'Monday at nine.']);
    expect(
      joined(
        '가마는 월요일에 엽니다. 유약은 누리가 주문합',
        '일에 엽니다. 유약은 누리가 주문합니다. 다음은 전시입니다.',
      ),
    ).toEqual(['가마는 월요일에 엽니다. 유약은 누리가 ', '주문합니다. 다음은 전시입니다.']);
    // Writing without spaces.
    expect(joined('窯は月曜日の朝に開けます。釉薬は', '曜日の朝に開けます。釉薬は倉庫にあります。')).toEqual([
      '窯は月',
      '曜日の朝に開けます。釉薬は倉庫にあります。',
    ]);
    expect(met('Nothing here is said again.', 'Quite another matter.')).toBeUndefined();
  });
});

describe('a transcription service', () => {
  const asked: Array<{ name: string; format: string; model: string; key?: string }> = [];
  const state = { failing: '', plain: false, down: false };
  let server: Server;
  let dir: string;
  const before = { ...config.transcribe, dataDir: config.dataDir };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kiwi-transcripts-'));
    server = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on('data', (d: Buffer) => parts.push(d));
      req.on('end', () => {
        const body = Buffer.concat(parts);
        const said = body.toString('latin1');
        const field = (name: string) => new RegExp(`name="${name}"\r\n\r\n([^\r]*)`).exec(said)?.[1] ?? '';
        const ask = {
          name: /filename="([^"]*)"/.exec(said)?.[1] ?? '',
          format: field('response_format'),
          model: field('model'),
          key: req.headers.authorization,
        };
        asked.push(ask);
        // A sample of the stand-in's WAV is the second it was said in: the first one says where the stretch begins.
        const first = body[body.indexOf('data', body.indexOf('WAVEfmt ')) + 8] ?? 0;
        if (state.down) return void res.writeHead(401).end('no such key');
        if (state.plain && ask.format !== 'json') return void res.writeHead(400).end('unsupported response_format');
        if (state.failing && state.failing === String(first)) return void res.writeHead(422).end('cannot decode');
        res.setHeader('content-type', 'application/json');
        if (ask.format === 'json') return void res.end(JSON.stringify({ text: `Said from ${first}.` }));
        res.end(
          JSON.stringify({
            segments: [
              { start: 12, end: 14, text: `Item ${first + 12}.`, speaker: 'Marrow' },
              { start: 30, end: 33, text: `Item ${first + 30}.`, speaker: 'Vale' },
            ],
          }),
        );
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    Object.assign(config, { dataDir: dir });
  });
  beforeEach(() => {
    asked.length = 0;
    Object.assign(state, { failing: '', plain: false, down: false });
    Object.assign(config.transcribe, {
      baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/`,
      model: 'listener',
      apiKey: 'a-key',
      partMinutes: 1,
      maxBytes: 1e6,
      timeoutMs: 10_000,
    });
  });
  afterAll(async () => {
    const { dataDir, ...transcribe } = before;
    Object.assign(config.transcribe, transcribe);
    Object.assign(config, { dataDir });
    await new Promise((done) => server.close(done));
    await rm(dir, { recursive: true, force: true });
  });

  it('reads a recording as what is said in it, each paragraph under its time, and asks once', async () => {
    const wav = wavOf(130);
    const read = await parseIsolated(wav, 'audio');
    expect(read.format).toBe('audio');
    expect(read.lines.map((l) => l.text)).toEqual([
      '[0:12] Marrow: Item 12.',
      '[0:30] Vale: Item 30.',
      '[1:12] Marrow: Item 72.',
      '[1:30] Vale: Item 90.',
    ]);
    expect(read.stats).toEqual({});
    expect(asked).toHaveLength(2);
    expect(asked[0]).toEqual({ name: 'part.wav', format: 'verbose_json', model: 'listener', key: 'Bearer a-key' });
    await parseIsolated(wav, 'audio');
    expect(asked).toHaveLength(2);
  });

  it('says how much was not heard, and asks again only for that', async () => {
    state.failing = '60';
    const wav = wavOf(131);
    const read = await parseIsolated(wav, 'audio');
    expect(read.lines.map((l) => l.text)).toEqual(['[0:12] Marrow: Item 12.', '[0:30] Vale: Item 30.']);
    expect(read.stats?.secondsUnheard).toBe(71);
    expect(read.warnings).toHaveLength(1);
    state.failing = '';
    asked.length = 0;
    const again = await parseIsolated(wav, 'audio');
    expect(asked).toHaveLength(1);
    expect(again.lines).toHaveLength(4);
    expect(again.stats).toEqual({});
  });

  it('fails, to be tried again, when the service gives nothing at all', async () => {
    state.down = true;
    await expect(parseIsolated(wavOf(20), 'audio')).rejects.toThrow(/401 no such key/);
    state.down = false;
    expect((await parseIsolated(wavOf(20), 'audio')).lines.length).toBeGreaterThan(0);
  });

  it('says what to do with a recording too large to send and of a kind that is not cut', async () => {
    Object.assign(config.transcribe, { maxBytes: 1000 });
    const ogg = together8(text('OggS'), new Uint8Array(5000));
    await expect(parseIsolated(ogg, 'audio')).rejects.toMatchObject({
      reason: 'recording_too_large',
      status: 'failed',
    });
  });

  it('is not needed to take a recording in, and is named as what is missing', async () => {
    Object.assign(config.transcribe, { baseUrl: undefined });
    expect(readable(formatSpec('video')!)).toBe(false);
    await expect(parseIsolated(wavOf(3), 'audio')).rejects.toMatchObject({
      reason: 'transcription_missing',
      status: 'unsupported',
    });
  });

  // Last: a service that refuses times once is not asked for them again.
  it('takes the words alone from a model that says no times, a minute at a time', async () => {
    state.plain = true;
    const wav = wavOf(290);
    Object.assign(config.transcribe, { partMinutes: 4 });
    const read = await parseIsolated(wav, 'audio');
    expect(read.lines.map((l) => l.text)).toEqual([
      '[0:00] Said from 0.',
      '[1:00] Said from 60.',
      '[2:00] Said from 120.',
      '[3:00] Said from 180.',
      '[4:00] Said from 240.',
    ]);
    asked.length = 0;
    await parseIsolated(wav, 'audio');
    await parseIsolated(wavOf(20), 'audio');
    expect(asked.map((a) => a.format)).toEqual(['json']);
  }, 30_000);
});
