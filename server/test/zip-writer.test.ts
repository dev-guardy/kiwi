/**
 * The streaming ZIP writer, read back by the reader the parsers use (which checks every
 * entry's size and checksum) and by the end record's own numbers.
 */
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openZip } from '../src/parse/zip.ts';
import { ZipWriter } from '../src/util/zip-writer.ts';

async function collect(gen: AsyncIterable<Uint8Array> | Iterable<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const chunk of gen) parts.push(chunk);
  return Buffer.concat(parts);
}

async function* pieces(data: Buffer, size: number): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size);
}

describe('ZipWriter', () => {
  it('writes entries that read back byte for byte, whatever their size or source', async () => {
    const zip = new ZipWriter();
    const big = randomBytes(3 * 1024 * 1024 + 17);
    const text = '한글 이름과 본문 — UTF-8\n'.repeat(500);
    const parts = [
      await collect(zip.add('pages/한글-이름.md', text)),
      await collect(zip.add('empty.txt', new Uint8Array(0))),
      await collect(zip.add('originals/a/random.bin', pieces(big, 64 * 1024), { level: 1 })),
      await collect(zip.finish()),
    ];
    const archive = Buffer.concat(parts);
    expect(zip.bytes).toBe(archive.length);
    const read = openZip(archive);
    expect(read.names()).toEqual(['pages/한글-이름.md', 'empty.txt', 'originals/a/random.bin']);
    expect(Buffer.from(read.read('pages/한글-이름.md')!).toString('utf8')).toBe(text);
    expect(read.read('empty.txt')!.length).toBe(0);
    expect(Buffer.from(read.read('originals/a/random.bin')!).equals(big)).toBe(true);
  });

  it('marks names as UTF-8 and puts sizes after the data, so entries can start before their end is known', async () => {
    const zip = new ZipWriter();
    const archive = Buffer.concat([await collect(zip.add('a.txt', 'abc')), await collect(zip.finish())]);
    const flags = archive.readUInt16LE(6);
    expect(flags & 0x0800).toBe(0x0800);
    expect(flags & 0x0008).toBe(0x0008);
    // The local header leaves checksum and sizes empty; the descriptor after the data has them.
    expect(archive.readUInt32LE(14)).toBe(0);
    expect(archive.indexOf(Buffer.from([0x50, 0x4b, 0x07, 0x08]))).toBeGreaterThan(30);
  });

  it('refuses names that would unpack outside the folder they are unpacked into', async () => {
    for (const name of ['/etc/passwd', '../up.txt', 'a/../../b', 'a\\b', 'a//b', './a', '']) {
      const zip = new ZipWriter();
      await expect(collect(zip.add(name, 'x')), name).rejects.toThrow(/not a safe entry name/);
    }
  });

  it('writes the ZIP64 end record once there are more entries than the classic one can count', async () => {
    const zip = new ZipWriter();
    const n = 0x10000 + 3;
    const parts: Buffer[] = [];
    for (let i = 0; i < n; i++) parts.push(await collect(zip.add(`p/${i}.md`, `${i}`, { level: 0 })));
    parts.push(await collect(zip.finish()));
    const archive = Buffer.concat(parts);
    // The classic record says "see the ZIP64 record"; the reader follows the locator to it.
    const end = archive.length - 22;
    expect(archive.readUInt32LE(end)).toBe(0x06054b50);
    expect(archive.readUInt16LE(end + 10)).toBe(0xffff);
    expect(archive.readUInt32LE(end - 20)).toBe(0x07064b50);
    const read = openZip(archive);
    expect(read.names()).toHaveLength(n);
    expect(Buffer.from(read.read(`p/${n - 1}.md`)!).toString()).toBe(`${n - 1}`);
  }, 120_000);

  it('closes the source when the reader of the archive stops early', async () => {
    let closed = false;
    async function* endless(): AsyncGenerator<Uint8Array> {
      try {
        for (;;) yield randomBytes(64 * 1024);
      } finally {
        closed = true;
      }
    }
    const zip = new ZipWriter();
    let read = 0;
    for await (const chunk of zip.add('endless.bin', endless(), { level: 0 })) {
      read += chunk.length;
      if (read > 1024 * 1024) break;
    }
    // The pipeline closes the source on its way down; give it the turn it needs.
    await new Promise((r) => setTimeout(r, 50));
    expect(closed).toBe(true);
  });
});
