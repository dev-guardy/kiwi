/**
 * A ZIP reader for the office formats that are ZIP packages (PPTX).
 *
 * The file is untrusted input, so the reader takes nothing on faith: the list of
 * entries comes from the central directory at the end of the file (the local
 * headers in front of each entry may lie or be missing their sizes), every offset
 * is checked against the buffer, and what comes out of inflation is capped. A
 * few kilobytes of deflate can declare a few megabytes and expand to gigabytes.
 */
import { crc32, inflateRawSync } from 'node:zlib';
import { words } from '../content/index.ts';
import { damagedFile } from './types.ts';

export interface Zip {
  /** Entry names in directory order, with forward slashes and no leading slash. */
  names(): string[];
  /** The bytes of an entry, or undefined when there is no such entry. Throws when the entry cannot be read. */
  read(name: string): Uint8Array | undefined;
  /** What the directory says of an entry: its size unpacked and packed, and whether it is encrypted. Claims, not facts. */
  info(name: string): { size: number; packed: number; encrypted: boolean } | undefined;
}

export interface ZipOptions {
  /** Most bytes all entries read from this archive may inflate to, together. */
  maxTotal?: number;
}

/** What a real presentation with video in it can reach; anything beyond is an attack or a mistake. */
const MAX_TOTAL = 200 * 1024 * 1024;
/** A package has tens to a few thousand parts. More than this is a directory made to exhaust memory. */
const MAX_ENTRIES = 100_000;

const EOCD = 0x06054b50;
const EOCD64_LOCATOR = 0x07064b50;
const EOCD64 = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

interface Entry {
  name: string;
  method: number;
  encrypted: boolean;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

const { zip: damage } = words.parse;
const broken = (why: string) => damagedFile(words.parse.zipBroken(why));

export function openZip(data: Uint8Array, opts: ZipOptions = {}): Zip {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u16 = (o: number) => view.getUint16(o, true);
  const u32 = (o: number) => view.getUint32(o, true);
  // Sizes above 2^53 cannot be real in a buffer that fits in memory; Number is exact below that.
  const u64 = (o: number) => Number(view.getBigUint64(o, true));

  // The end record is the last thing in the file except for a comment of at most 65535 bytes.
  let end = -1;
  for (let o = data.length - 22; o >= Math.max(0, data.length - 22 - 0xffff); o--) {
    if (u32(o) === EOCD) {
      end = o;
      break;
    }
  }
  if (end < 0) throw broken(damage.noDirectory);
  let count = u16(end + 10);
  let dirSize = u32(end + 12);
  let dirOffset = u32(end + 16);
  // ZIP64: the real numbers are in a second end record that a locator just before this one points to.
  if (
    (count === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff) &&
    end >= 20 &&
    u32(end - 20) === EOCD64_LOCATOR
  ) {
    const at = u64(end - 20 + 8);
    if (at + 56 <= data.length && u32(at) === EOCD64) {
      count = u64(at + 32);
      dirSize = u64(at + 40);
      dirOffset = u64(at + 48);
    }
  }
  if (count > MAX_ENTRIES) throw broken(damage.tooManyEntries);
  if (dirOffset + dirSize > data.length) throw broken(damage.directoryPlace);

  const entries = new Map<string, Entry>();
  const utf8 = new TextDecoder('utf-8');
  const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
  // Names without the UTF-8 flag are in the writer's code page; on Korean Windows that is CP949.
  // macOS writes UTF-8 without setting the flag, and CP949 names are almost never valid UTF-8,
  // so a name that decodes as UTF-8 is taken as UTF-8.
  const legacy = new TextDecoder('euc-kr');
  const nameOf = (flags: number, raw: Uint8Array, extra: Uint8Array): string => {
    if (flags & 0x800) return utf8.decode(raw);
    // Info-ZIP's Unicode Path field carries the UTF-8 name beside a legacy one.
    const ev = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
    for (let x = 0; x + 4 <= extra.length; ) {
      const id = ev.getUint16(x, true);
      const len = ev.getUint16(x + 2, true);
      if (id === 0x7075 && len > 5 && x + 4 + len <= extra.length && extra[x + 4] === 1) {
        try {
          return strictUtf8.decode(extra.subarray(x + 9, x + 4 + len));
        } catch {
          /* a damaged field: fall back to the name itself */
        }
      }
      x += 4 + len;
    }
    try {
      return strictUtf8.decode(raw);
    } catch {
      return legacy.decode(raw);
    }
  };
  let o = dirOffset;
  for (let i = 0; i < count; i++) {
    if (o + 46 > data.length || u32(o) !== CENTRAL) throw broken(damage.directoryEntry);
    const flags = u16(o + 8);
    const nameLen = u16(o + 28);
    const extraLen = u16(o + 30);
    const commentLen = u16(o + 32);
    const next = o + 46 + nameLen + extraLen + commentLen;
    if (next > data.length) throw broken(damage.directoryEntry);
    const entry: Entry = {
      name: nameOf(
        flags,
        data.subarray(o + 46, o + 46 + nameLen),
        data.subarray(o + 46 + nameLen, o + 46 + nameLen + extraLen),
      )
        .replace(/\\/g, '/')
        .replace(/^\/+/, ''),
      method: u16(o + 10),
      encrypted: (flags & 0x1) !== 0,
      crc: u32(o + 16),
      compressedSize: u32(o + 20),
      size: u32(o + 24),
      localOffset: u32(o + 42),
    };
    // ZIP64 extra field: the 8-byte values stand in, in this order, for each 4-byte field that is all ones.
    for (let x = o + 46 + nameLen; x + 4 <= o + 46 + nameLen + extraLen; ) {
      const id = u16(x);
      const len = u16(x + 2);
      if (id === 0x0001) {
        let p = x + 4;
        /** The next 8-byte value, or NaN past the end of the field. */
        const take = () => {
          if (p + 8 > x + 4 + len) return NaN;
          const value = u64(p);
          p += 8;
          return value;
        };
        if (entry.size === 0xffffffff) entry.size = take();
        if (entry.compressedSize === 0xffffffff) entry.compressedSize = take();
        if (entry.localOffset === 0xffffffff) entry.localOffset = take();
      }
      x += 4 + len;
    }
    // A directory is an entry too; it has no bytes worth reading.
    if (!entry.name.endsWith('/')) entries.set(entry.name, entry);
    o = next;
  }

  // Part names in office packages are case-insensitive, and some writers do not keep the case they declare.
  const byLower = new Map<string, Entry>();
  for (const e of entries.values()) if (!byLower.has(e.name.toLowerCase())) byLower.set(e.name.toLowerCase(), e);

  const budget = opts.maxTotal ?? MAX_TOTAL;
  // An entry read twice is still one entry: only its first reading counts against the budget.
  const counted = new Set<Entry>();
  let total = 0;

  return {
    names: () => [...entries.keys()],
    info(name) {
      const e = entries.get(name) ?? byLower.get(name.toLowerCase());
      return e ? { size: e.size, packed: e.compressedSize, encrypted: e.encrypted } : undefined;
    },
    read(name) {
      const e = entries.get(name) ?? byLower.get(name.toLowerCase());
      if (!e) return undefined;
      if (e.encrypted) throw new Error(words.parse.zipEncrypted);
      if (!Number.isFinite(e.size + e.compressedSize + e.localOffset)) throw broken(damage.entrySize);
      const at = e.localOffset;
      if (at + 30 > data.length || u32(at) !== LOCAL) throw broken(damage.entryPlace);
      // The local header repeats the name and has extra fields of its own, of a length only it knows.
      const start = at + 30 + u16(at + 26) + u16(at + 28);
      if (start + e.compressedSize > data.length) throw broken(damage.entryLength);
      const raw = data.subarray(start, start + e.compressedSize);
      const left = budget - total + (counted.has(e) ? e.size : 0);
      // Once one entry has overrun, nothing more is inflated: each further try would cost as much as the first.
      const bomb = () => {
        total = budget;
        counted.clear();
        return new Error(words.parse.zipBomb);
      };
      let out: Uint8Array;
      if (e.method === 0) {
        if (raw.length > left) throw bomb();
        out = raw;
      } else if (e.method === 8) {
        // The declared size is only a claim; the cap is what stops the inflation.
        if (e.size > left) throw bomb();
        try {
          out = inflateRawSync(raw, { maxOutputLength: Math.max(1, Math.min(left, e.size)) });
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw bomb();
          throw broken(damage.inflate);
        }
      } else throw broken(damage.method(e.method));
      if (out.length !== e.size || crc32(out) !== e.crc) throw broken(damage.checksum);
      if (!counted.has(e)) {
        counted.add(e);
        total += out.length;
      }
      return out;
    },
  };
}

/**
 * A ZIP of these entries, stored as they are (no compression), in memory: a package a reader that wants a whole file
 * is given again with one of its parts changed (parse/text.ts, a Word document with its charts marked). Names are
 * UTF-8; no entry and no archive here comes near the limits of the fields.
 */
export function storedZip(entries: ReadonlyArray<readonly [string, Uint8Array]>): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const n = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(EOCD, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}
