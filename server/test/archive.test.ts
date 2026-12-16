/**
 * Unpacking a ZIP of documents (parse/archive.ts): the names as the sender saw them,
 * whatever wrote the archive, and the limits that keep a hostile archive from costing
 * more than a document would.
 */
import { describe, expect, it } from 'vitest';
import { words } from '../src/content/index.ts';
import { safeName, type UnpackLimits, unpackZip } from '../src/parse/archive.ts';
import { detectFormat } from '../src/parse/index.ts';
import { makeZip, unicodePathExtra } from './helpers/formats.ts';

const hex = (h: string) => new Uint8Array(Buffer.from(h, 'hex'));
const limits: UnpackLimits = { files: 10, fileBytes: 1024 * 1024, totalBytes: 8 * 1024 * 1024, ratio: 200 };
const text = (data: Uint8Array) => Buffer.from(data).toString('utf-8');

describe('names in an archive', () => {
  it('reads names from Korean Windows (CP949, no UTF-8 flag)', () => {
    // "규정.txt" as Windows' built-in compression writes it on a Korean system.
    const zip = makeZip([{ name: '', raw: hex('b1d4c1a42e747874'), data: '본문' }]);
    const { members } = unpackZip(zip, limits);
    expect(members.map((m) => m.name)).toEqual(['규정.txt']);
    expect(text(members[0]!.data)).toBe('본문');
  });

  it('reads names from macOS (UTF-8 without the flag, decomposed) as composed text', () => {
    const nfd = '보고서/1분기 보고서.pdf'.normalize('NFD');
    expect(nfd).not.toBe(nfd.normalize('NFC'));
    const { members } = unpackZip(
      makeZip([{ name: '', raw: new Uint8Array(Buffer.from(nfd, 'utf8')), data: '%PDF-1.4' }]),
      limits,
    );
    expect(members[0]).toMatchObject({ name: '1분기 보고서.pdf', path: '보고서/1분기 보고서.pdf' });
    expect(members[0]!.name).toBe(members[0]!.name.normalize('NFC'));
  });

  it('prefers the Unicode name an archiver wrote beside a legacy one', () => {
    const legacy = hex('bfbec0ccb8a72e747874');
    const zip = makeZip([{ name: '', raw: legacy, data: 'x', extra: unicodePathExtra('새 이름.txt', legacy) }]);
    expect(unpackZip(zip, limits).members.map((m) => m.name)).toEqual(['새 이름.txt']);
  });

  it('leaves out what operating systems add, and keeps the rest of a folder tree', () => {
    const zip = makeZip([
      { name: '규정/', data: '' },
      { name: '규정/복무규정.txt', data: '복무' },
      { name: '__MACOSX/규정/._복무규정.txt', data: 'resource fork' },
      { name: '규정/.DS_Store', data: 'x' },
      { name: '.git/config', data: 'x' },
      { name: '규정/~$초안.docx', data: 'lock' },
      { name: '규정/Thumbs.db', data: 'x' },
    ]);
    const { members, skipped } = unpackZip(zip, limits);
    expect(members.map((m) => m.path)).toEqual(['규정/복무규정.txt']);
    expect(skipped).toEqual([]);
  });

  it('takes a name that climbs out of the archive by its last part only', () => {
    const zip = makeZip([
      { name: '../../../etc/cron.d/evil.txt', data: 'a' },
      { name: '/abs/olute.txt', data: 'b' },
      { name: 'C:\\Windows\\win.txt', data: 'c' },
    ]);
    const { members } = unpackZip(zip, limits);
    expect(members.map((m) => [m.name, m.path])).toEqual([
      ['evil.txt', 'etc/cron.d/evil.txt'],
      ['olute.txt', 'abs/olute.txt'],
      ['win.txt', 'C:/Windows/win.txt'],
    ]);
  });

  it('makes any name safe to show and keep', () => {
    expect(safeName('a/b/c.pdf')).toBe('c.pdf');
    expect(safeName('C:\\x\\y.doc')).toBe('y.doc');
    expect(safeName('')).toBe('file');
    expect(safeName('..')).toBe('file');
    expect(safeName('a\u0000b\u001b.txt')).toBe('ab.txt');
    expect(safeName(`${'한글'.normalize('NFD')}.hwp`)).toBe('한글.hwp');
    const long = safeName(`${'가'.repeat(300)}.hwpx`);
    expect(long).toHaveLength(200);
    expect(long.endsWith('.hwpx')).toBe(true);
  });

  it('is taken as an archive, not as a document, when it holds documents', () => {
    expect(detectFormat(makeZip([{ name: '', raw: hex('b1d4c1a42e747874'), data: 'x' }]), '묶음.zip')).toBe('zip');
  });
});

describe('limits on an archive', () => {
  it('takes at most so many files and says which were left', () => {
    const zip = makeZip(Array.from({ length: 5 }, (_, i) => ({ name: `${i + 1}.txt`, data: `문서 ${i + 1}` })));
    const { members, skipped } = unpackZip(zip, { ...limits, files: 3 });
    expect(members.map((m) => m.name)).toEqual(['1.txt', '2.txt', '3.txt']);
    expect(skipped).toEqual([
      { name: '4.txt', why: words.parse.archiveTooMany(3), reason: 'tooMany' },
      { name: '5.txt', why: words.parse.archiveTooMany(3), reason: 'tooMany' },
    ]);
  });

  it('does not open a member that inflates far beyond its packed size', () => {
    const zeros = new Uint8Array(4 * 1024 * 1024);
    const zip = makeZip([
      { name: 'bomb.txt', data: zeros, deflate: true },
      { name: 'ok.txt', data: '정상' },
    ]);
    const { members, skipped } = unpackZip(zip, { ...limits, fileBytes: 8 * 1024 * 1024 });
    expect(members.map((m) => m.name)).toEqual(['ok.txt']);
    expect(skipped).toEqual([{ name: 'bomb.txt', why: words.parse.archiveRatio, reason: 'ratio' }]);
  });

  it('stops inflating at the budget for the whole archive, and at a member that is larger than it says', () => {
    const block = (n: number) => new Uint8Array(Buffer.from('가나다라마바사'.repeat(n)));
    const zip = makeZip([
      { name: 'a.txt', data: block(1000), deflate: true },
      { name: 'b.txt', data: block(1000), deflate: true },
      { name: 'c.txt', data: block(10) },
    ]);
    const { members, skipped } = unpackZip(zip, { ...limits, totalBytes: 30_000 });
    expect(members.map((m) => m.name)).toEqual(['a.txt']);
    expect(skipped).toEqual([
      { name: 'b.txt', why: words.parse.zipBomb, reason: 'bomb' },
      { name: 'c.txt', why: words.parse.zipBomb, reason: 'bomb' },
    ]);
    // The directory says 100 bytes; the data inflates to 21,000. Inflation stops at what was declared.
    const liar = makeZip([{ name: 'liar.txt', data: block(1000), deflate: true, declaredSize: 100 }]);
    const lied = unpackZip(liar, limits);
    expect(lied.members).toEqual([]);
    expect(lied.skipped).toEqual([{ name: 'liar.txt', why: words.parse.zipBomb, reason: 'bomb' }]);
  });

  it('refuses members too large for a file, and encrypted ones', () => {
    const zip = makeZip([
      { name: 'big.txt', data: new Uint8Array(2048).fill(0x41) },
      { name: 'secret.txt', data: 'x', flags: 1 },
      { name: 'small.txt', data: '작음' },
    ]);
    const { members, skipped } = unpackZip(zip, { ...limits, fileBytes: 1024 });
    expect(members.map((m) => m.name)).toEqual(['small.txt']);
    expect(skipped).toEqual([
      { name: 'big.txt', why: words.parse.fileTooLarge(0), reason: 'tooLarge' },
      { name: 'secret.txt', why: words.parse.zipEncrypted, reason: 'encrypted' },
    ]);
  });

  it('unpacks a full archive quickly', () => {
    const zip = makeZip(
      Array.from({ length: 200 }, (_, i) => ({
        name: `문서/${String(i).padStart(3, '0')}.txt`,
        data: `제${i}조 본문 `.repeat(200),
        deflate: true,
      })),
    );
    const t = performance.now();
    const { members } = unpackZip(zip, { ...limits, files: 200 });
    expect(members).toHaveLength(200);
    expect(performance.now() - t).toBeLessThan(2000);
  });
});
