/**
 * A reader for OLE2 compound files, the container of the binary office formats
 * (.ppt, .doc, .xls, and .hwp).
 *
 * The container is a small file system: fixed-size sectors chained through an
 * allocation table, a directory of named streams, and a second, finer-grained
 * table for streams too small to deserve whole sectors. Every chain is followed
 * with a limit on its length, because the tables come from the file and a table
 * that points back at itself would otherwise never end.
 */
import { words } from '../content/index.ts';
import { damagedFile } from './types.ts';

export interface CompoundFile {
  /** Stream paths, storages joined with '/': "PowerPoint Document", "Pictures". */
  names(): string[];
  read(name: string): Uint8Array | undefined;
}

const END_OF_CHAIN = 0xfffffffe;
const NO_STREAM = 0xffffffff;

const broken = (why: string) => damagedFile(words.parse.oleBroken(why));

const isCompoundFile = (b: Uint8Array) =>
  b.length >= 512 &&
  b[0] === 0xd0 &&
  b[1] === 0xcf &&
  b[2] === 0x11 &&
  b[3] === 0xe0 &&
  b[4] === 0xa1 &&
  b[5] === 0xb1 &&
  b[6] === 0x1a &&
  b[7] === 0xe1;

export function openCompound(data: Uint8Array): CompoundFile {
  if (!isCompoundFile(data)) throw broken(words.parse.ole.header);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u32 = (o: number) => (o + 4 <= data.length ? view.getUint32(o, true) : NO_STREAM);
  const sectorShift = view.getUint16(30, true);
  const miniShift = view.getUint16(32, true);
  if ((sectorShift !== 9 && sectorShift !== 12) || miniShift > sectorShift) throw broken(words.parse.ole.sectorSize);
  const sectorSize = 1 << sectorShift;
  const miniSize = 1 << miniShift;
  // Sector 0 starts after the header, which takes the room of one sector.
  const sectorAt = (n: number) => (n + 1) * sectorSize;
  const sectorCount = Math.max(0, Math.ceil(data.length / sectorSize) - 1);
  const perSector = sectorSize / 4;

  // The table of tables: 109 entries in the header, the rest in a chain of sectors of their own.
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const s = u32(76 + i * 4);
    if (s < sectorCount) fatSectors.push(s);
  }
  for (let s = u32(68), guard = 0; s < sectorCount && guard < sectorCount; guard++) {
    for (let i = 0; i < perSector - 1; i++) {
      const f = u32(sectorAt(s) + i * 4);
      if (f < sectorCount) fatSectors.push(f);
    }
    s = u32(sectorAt(s) + (perSector - 1) * 4);
  }
  const next = (s: number) => {
    const table = fatSectors[Math.floor(s / perSector)];
    return table === undefined ? END_OF_CHAIN : u32(sectorAt(table) + (s % perSector) * 4);
  };

  /** The sectors of a chain glued together, cut to `size` when it is known. */
  const chain = (start: number, size?: number): Uint8Array => {
    const sectors: number[] = [];
    const wanted = size === undefined ? sectorCount : Math.min(sectorCount, Math.ceil(size / sectorSize));
    for (let s = start; s < sectorCount && sectors.length < wanted; s = next(s)) sectors.push(s);
    const out = new Uint8Array(sectors.length * sectorSize);
    for (const [i, s] of sectors.entries())
      out.set(data.subarray(sectorAt(s), Math.min(data.length, sectorAt(s) + sectorSize)), i * sectorSize);
    return size === undefined || size >= out.length ? out : out.subarray(0, size);
  };

  const directory = chain(u32(48));
  const dir = new DataView(directory.buffer, directory.byteOffset, directory.byteLength);
  const entryCount = Math.floor(directory.length / 128);
  interface Entry {
    type: number;
    start: number;
    size: number;
  }
  const streams = new Map<string, Entry>();
  const utf16 = new TextDecoder('utf-16le');
  let root: Entry | undefined;
  // Entries of one storage form a binary tree of siblings; a storage points at the root of its children's tree.
  const visited = new Set<number>();
  const pending: Array<{ id: number; path: string }> = [{ id: 0, path: '' }];
  while (pending.length) {
    const { id, path } = pending.pop()!;
    if (id >= entryCount || visited.has(id)) continue;
    visited.add(id);
    const o = id * 128;
    const nameBytes = Math.max(0, Math.min(64, dir.getUint16(o + 64, true)) - 2);
    const name = utf16.decode(directory.subarray(o, o + nameBytes));
    const type = directory[o + 66]!;
    // Version 3 files leave the high half of the size undefined.
    const entry: Entry = {
      type,
      start: dir.getUint32(o + 116, true),
      size: sectorShift === 9 ? dir.getUint32(o + 120, true) : Number(dir.getBigUint64(o + 120, true)),
    };
    if (type === 5) root = entry;
    else {
      pending.push({ id: dir.getUint32(o + 68, true), path }, { id: dir.getUint32(o + 72, true), path });
      if (type === 2) streams.set(path + name, entry);
    }
    if (type === 5 || type === 1)
      pending.push({ id: dir.getUint32(o + 76, true), path: type === 5 ? '' : `${path}${name}/` });
  }

  // Small streams live in a stream of their own, the root's, cut into 64-byte pieces with their own table.
  const cutoff = u32(56);
  let mini: { stream: Uint8Array; table: DataView } | undefined;
  const miniParts = () => {
    if (!mini) {
      const table = chain(u32(60));
      mini = {
        stream: root ? chain(root.start, root.size) : new Uint8Array(0),
        table: new DataView(table.buffer, table.byteOffset, table.byteLength),
      };
    }
    return mini;
  };

  return {
    names: () => [...streams.keys()],
    read(name) {
      const e = streams.get(name);
      if (!e) return undefined;
      if (e.size > data.length) throw broken(words.parse.ole.streamLength);
      if (e.size >= cutoff) return chain(e.start, e.size);
      const { stream, table } = miniParts();
      const out = new Uint8Array(e.size);
      let filled = 0;
      for (let s = e.start, guard = 0; filled < e.size && guard <= e.size / miniSize; guard++) {
        if ((s + 1) * miniSize > stream.length) break;
        out.set(stream.subarray(s * miniSize, Math.min((s + 1) * miniSize, s * miniSize + e.size - filled)), filled);
        filled += miniSize;
        s = s * 4 + 4 <= table.byteLength ? table.getUint32(s * 4, true) : END_OF_CHAIN;
      }
      return out;
    },
  };
}
