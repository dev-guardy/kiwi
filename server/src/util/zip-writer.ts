/**
 * A ZIP writer that streams: each entry is compressed as its bytes arrive and leaves at once,
 * so an archive of any size passes through a small, fixed amount of memory.
 *
 * Every entry is deflated and followed by a data descriptor (general purpose bit 3): its
 * checksum and sizes come after the data instead of before it, which is what lets an entry
 * start before its end has been read. Deflate data marks its own end, so a reader that goes
 * front to back without the central directory still finds each descriptor. Names are UTF-8
 * (bit 11).
 *
 * No entry and no offset may reach 4 GiB: the writer refuses rather than write fields that
 * would wrap. Callers keep archives well below that, so entries never need ZIP64 fields. A
 * large wiki does have more than 65,535 pages, so the end record takes its ZIP64 form when
 * the number of entries needs it.
 */
import { pipeline } from 'node:stream/promises';
import { crc32, createDeflateRaw } from 'node:zlib';

const LOCAL = 0x04034b50;
const DESCRIPTOR = 0x08074b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const END64 = 0x06064b50;
const END64_LOCATOR = 0x07064b50;

const FLAG_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
const METHOD_DEFLATE = 8;
/** 2.0: deflate and data descriptors. */
const VERSION = 20;
/** 4.5: the ZIP64 end record. */
const VERSION_ZIP64 = 45;
/** Made on Unix (high byte 3), so the external attributes below are read as a file mode. */
const MADE_BY = (3 << 8) | VERSION_ZIP64;
/** A regular file, rw-r--r--. */
const FILE_MODE = (0o100644 << 16) >>> 0;

/** The largest value a 32-bit size or offset field holds. */
export const ZIP_FIELD_MAX = 0xffff_ffff;

export class ZipTooLarge extends Error {
  constructor() {
    super('the archive has reached 4 GiB, the most a ZIP without ZIP64 entries can address');
  }
}

interface Written {
  name: Buffer;
  crc: number;
  compressed: number;
  size: number;
  offset: number;
  time: number;
  date: number;
}

/** A name that unpacks inside the folder it is unpacked into: relative, forward slashes, no "." or ".." parts. */
function checkedName(name: string): Buffer {
  const parts = name.split('/');
  if (
    !name ||
    name.startsWith('/') ||
    name.includes('\\') ||
    name.includes('\0') ||
    parts.some((p) => p === '' || p === '.' || p === '..')
  ) {
    throw new Error(`not a safe entry name: ${JSON.stringify(name)}`);
  }
  const bytes = Buffer.from(name, 'utf8');
  if (bytes.length > 0xffff) throw new Error('entry name too long');
  return bytes;
}

/** MS-DOS date and time, in the server's local time as ZIP tools expect; 1980 is the earliest they hold. */
function dosStamp(at: Date): { time: number; date: number } {
  const year = Math.min(2107, Math.max(1980, at.getFullYear()));
  return {
    time: (at.getHours() << 11) | (at.getMinutes() << 5) | Math.floor(at.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(),
  };
}

async function* chunksOf(content: Uint8Array | string | AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  if (typeof content === 'string') yield Buffer.from(content, 'utf8');
  else if (content instanceof Uint8Array) yield content;
  else yield* content;
}

export class ZipWriter {
  private offset = 0;
  private readonly entries: Written[] = [];
  private busy = false;

  /** Bytes of archive produced so far. */
  get bytes(): number {
    return this.offset;
  }

  /** Entries completed so far. */
  get count(): number {
    return this.entries.length;
  }

  /**
   * The bytes of one entry: header, compressed data, descriptor. They are produced only as the
   * consumer asks for them, so a slow reader of the archive slows the reading of the content
   * instead of piling it up. Entries are written one after another; the next may start only
   * when this one has been read to its end.
   */
  async *add(
    name: string,
    content: Uint8Array | string | AsyncIterable<Uint8Array>,
    opts: { modified?: Date; level?: number } = {},
  ): AsyncGenerator<Uint8Array> {
    if (this.busy) throw new Error('the previous entry has not been read to its end');
    this.busy = true;
    const nameBytes = checkedName(name);
    const { time, date } = dosStamp(opts.modified ?? new Date());
    const start = this.offset;
    if (start >= ZIP_FIELD_MAX) throw new ZipTooLarge();

    const header = Buffer.alloc(30);
    header.writeUInt32LE(LOCAL, 0);
    header.writeUInt16LE(VERSION, 4);
    header.writeUInt16LE(FLAG_DESCRIPTOR | FLAG_UTF8, 6);
    header.writeUInt16LE(METHOD_DEFLATE, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    // Checksum and sizes (14..25) stay zero here; the descriptor after the data carries them.
    header.writeUInt16LE(nameBytes.length, 26);
    yield* this.emit(Buffer.concat([header, nameBytes]));

    let crc = 0;
    let size = 0;
    let compressed = 0;
    const counted = async function* () {
      for await (const chunk of chunksOf(content)) {
        crc = crc32(chunk, crc);
        size += chunk.length;
        yield chunk;
      }
    };
    const deflate = createDeflateRaw({ level: opts.level ?? 6 });
    // The pipeline feeds the compressor while the loop below drains it. If the consumer stops
    // early, leaving the loop destroys the compressor, the pipeline then closes the source
    // (a file being read is closed), and its rejection is expected: it is caught here.
    const feeding = pipeline(counted(), deflate);
    feeding.catch(() => {});
    for await (const out of deflate as AsyncIterable<Buffer>) {
      compressed += out.length;
      if (size > ZIP_FIELD_MAX || this.offset + out.length >= ZIP_FIELD_MAX) {
        deflate.destroy();
        throw new ZipTooLarge();
      }
      yield* this.emit(out);
    }
    await feeding;

    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(DESCRIPTOR, 0);
    descriptor.writeUInt32LE(crc >>> 0, 4);
    descriptor.writeUInt32LE(compressed, 8);
    descriptor.writeUInt32LE(size, 12);
    yield* this.emit(descriptor);
    this.entries.push({ name: nameBytes, crc: crc >>> 0, compressed, size, offset: start, time, date });
    this.busy = false;
  }

  /** The central directory and the end record. Nothing may be added after it. */
  *finish(): Generator<Uint8Array> {
    if (this.busy) throw new Error('the last entry has not been read to its end');
    const dirStart = this.offset;
    for (const e of this.entries) {
      const rec = Buffer.alloc(46);
      rec.writeUInt32LE(CENTRAL, 0);
      rec.writeUInt16LE(MADE_BY, 4);
      rec.writeUInt16LE(VERSION, 6);
      rec.writeUInt16LE(FLAG_DESCRIPTOR | FLAG_UTF8, 8);
      rec.writeUInt16LE(METHOD_DEFLATE, 10);
      rec.writeUInt16LE(e.time, 12);
      rec.writeUInt16LE(e.date, 14);
      rec.writeUInt32LE(e.crc, 16);
      rec.writeUInt32LE(e.compressed, 20);
      rec.writeUInt32LE(e.size, 24);
      rec.writeUInt16LE(e.name.length, 28);
      // Extra field, comment, disk number and internal attributes (30..37) are zero.
      rec.writeUInt32LE(FILE_MODE, 38);
      rec.writeUInt32LE(e.offset, 42);
      yield* this.emit(Buffer.concat([rec, e.name]));
    }
    const dirSize = this.offset - dirStart;
    if (this.offset >= ZIP_FIELD_MAX) throw new ZipTooLarge();
    const count = this.entries.length;
    if (count > 0xffff) {
      const end64At = this.offset;
      const end64 = Buffer.alloc(56);
      end64.writeUInt32LE(END64, 0);
      // The size of the record after this field.
      end64.writeBigUInt64LE(44n, 4);
      end64.writeUInt16LE(MADE_BY, 12);
      end64.writeUInt16LE(VERSION_ZIP64, 14);
      // This disk and the directory's disk (16..23) are both 0.
      end64.writeBigUInt64LE(BigInt(count), 24);
      end64.writeBigUInt64LE(BigInt(count), 32);
      end64.writeBigUInt64LE(BigInt(dirSize), 40);
      end64.writeBigUInt64LE(BigInt(dirStart), 48);
      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(END64_LOCATOR, 0);
      locator.writeBigUInt64LE(BigInt(end64At), 8);
      locator.writeUInt32LE(1, 16);
      yield* this.emit(Buffer.concat([end64, locator]));
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(END, 0);
    end.writeUInt16LE(Math.min(count, 0xffff), 8);
    end.writeUInt16LE(Math.min(count, 0xffff), 10);
    end.writeUInt32LE(dirSize, 12);
    end.writeUInt32LE(dirStart, 16);
    yield* this.emit(end);
  }

  private *emit(bytes: Buffer): Generator<Uint8Array> {
    this.offset += bytes.length;
    yield bytes;
  }
}
