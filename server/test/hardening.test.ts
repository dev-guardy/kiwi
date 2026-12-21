import { describe, expect, it } from 'vitest';
import { ownPictures } from '../src/parse/cell-pictures.ts';
import { FigureSink, MAX_OPENED_PIXELS, pixelsOf } from '../src/parse/figures.ts';
import { parseFile } from '../src/parse/index.ts';
import { withoutSecrets } from '../src/util/env.ts';

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
const le24 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
const pad = (bytes: number[], to = 40) =>
  new Uint8Array([...bytes, ...new Array(Math.max(0, to - bytes.length)).fill(0)]);

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IHDR = [0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
const png = (w: number, h: number) => pad([...PNG_SIGNATURE, ...IHDR, ...be32(w), ...be32(h), 8, 6]);
const gif = (w: number, h: number) => pad([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, ...le16(w), ...le16(h)]);
const bmp = (w: number, h: number) =>
  pad([0x42, 0x4d, ...new Array(16).fill(0), ...le16(w), 0, 0, ...le16(h & 0xffff), h < 0 ? 255 : 0, h < 0 ? 255 : 0]);
const jpeg = (w: number, h: number) =>
  pad([
    0xff,
    0xd8,
    // An APP0 segment first, as a camera writes one, then the frame header.
    0xff,
    0xe0,
    0x00,
    0x10,
    ...new Array(14).fill(0),
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    (h >> 8) & 255,
    h & 255,
    (w >> 8) & 255,
    w & 255,
  ]);
const webpX = (w: number, h: number) =>
  pad([
    ...[0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50],
    ...[0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, 0, 0, 0, 0],
    ...le24(w - 1),
    ...le24(h - 1),
  ]);
const webpL = (w: number, h: number) => {
  const bits = (w - 1) | ((h - 1) << 14);
  return pad([
    ...[0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50],
    ...[0x56, 0x50, 0x38, 0x4c, 0, 0, 0, 0, 0x2f],
    bits & 255,
    (bits >>> 8) & 255,
    (bits >>> 16) & 255,
    (bits >>> 24) & 255,
  ]);
};

describe('a picture is measured before it is opened', () => {
  it('reads the size each format gives in its header', () => {
    expect(pixelsOf(png(640, 480), 'png')).toBe(640 * 480);
    expect(pixelsOf(gif(320, 200), 'gif')).toBe(320 * 200);
    expect(pixelsOf(bmp(100, -50), 'bmp')).toBe(100 * 50);
    expect(pixelsOf(jpeg(1024, 768), 'jpeg')).toBe(1024 * 768);
    expect(pixelsOf(webpX(3000, 2000), 'webp')).toBe(3000 * 2000);
    expect(pixelsOf(webpL(1200, 900), 'webp')).toBe(1200 * 900);
  });

  it('does not open a picture that says it is larger than any picture may be', async () => {
    const bomb = png(60_000, 60_000);
    expect(pixelsOf(bomb, 'png')).toBeGreaterThan(MAX_OPENED_PIXELS);
    const sink = new FigureSink();
    expect(await sink.add(bomb, { force: true })).toBeUndefined();
    expect(sink.skipped.unreadable).toBe(1);
  });
});

describe("a file's text names only its own pictures", () => {
  it('takes out a token whose picture the file does not hold', () => {
    const held = new Set(['aaaaaaaaaaaaaaaa']);
    expect(ownPictures('| 사진 | {{그림:aaaaaaaaaaaaaaaa}} | {{그림:bbbbbbbbbbbbbbbb}} |', held)).toBe(
      '| 사진 | {{그림:aaaaaaaaaaaaaaaa}} |  |',
    );
  });

  it('keeps no token a text file spells for itself', async () => {
    const text = '이름 | 사진\n홍길동 | {{그림:0123456789abcdef}}\n';
    const parsed = await parseFile(new TextEncoder().encode(text), 'txt');
    expect(parsed.lines.map((l) => l.text).join('\n')).not.toContain('{{그림');
  });
});

describe('what a process reading untrusted bytes is given of the environment', () => {
  it('leaves out every address and key that reaches another system', () => {
    const env = withoutSecrets({
      DATABASE_URL: 'postgres://u:p@db/kiwi',
      OPENSEARCH_URL: 'https://u:p@search',
      LLM_API_KEY: 'k',
      VISION_API_KEY: 'k',
      KIWI_SERVICE_TOKEN: 't',
      OIDC_CLIENT_SECRET: 's',
      KIWI_ADMIN_PASSWORD: 'p',
      AWS_SECRET_ACCESS_KEY: 'k',
      GOOGLE_APPLICATION_CREDENTIALS: '/k.json',
      PATH: '/usr/bin',
      HOME: '/home/kiwi',
      LANG: 'C.UTF-8',
      SOFFICE_PATH: '/usr/bin/soffice',
      PARSE_TIMEOUT_SECONDS: '180',
      DOCKER_HOST: 'unix:///var/run/docker.sock',
    });
    expect(Object.keys(env).sort()).toEqual(
      ['DOCKER_HOST', 'HOME', 'LANG', 'PARSE_TIMEOUT_SECONDS', 'PATH', 'SOFFICE_PATH'].sort(),
    );
  });
});
