/**
 * Builders for the format tests: ZIP and OLE2 containers made in code, and the fixture files.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

export const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'formats');
export const STUB_SOFFICE = join(FIXTURES, 'stub-soffice.sh');

export const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(join(FIXTURES, name)));

export interface ZipEntry {
  /** The name, written as UTF-8 unless `raw` gives the bytes. */
  name: string;
  raw?: Uint8Array;
  data: string | Uint8Array;
  deflate?: boolean;
  /** Set the UTF-8 flag (bit 11). On by default for names without `raw`. */
  utf8?: boolean;
  /** Further flag bits (bit 0: encrypted). */
  flags?: number;
  /** An extra field for the central directory. */
  extra?: Uint8Array;
  /** Lie about the unpacked size. */
  declaredSize?: number;
}

export function makeZip(entries: ZipEntry[]): Uint8Array {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = Buffer.from(typeof e.data === 'string' ? Buffer.from(e.data, 'utf8') : e.data);
    const stored = e.deflate ? deflateRawSync(data) : data;
    const nameBytes = e.raw ? Buffer.from(e.raw) : Buffer.from(e.name, 'utf8');
    const extra = Buffer.from(e.extra ?? new Uint8Array(0));
    const utf8 = e.utf8 ?? !e.raw;
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0);
    fields.writeUInt16LE((utf8 ? 0x800 : 0) | (e.flags ?? 0), 2);
    fields.writeUInt16LE(e.deflate ? 8 : 0, 4);
    fields.writeUInt32LE(crc32(data), 10);
    fields.writeUInt32LE(stored.length, 14);
    fields.writeUInt32LE(e.declaredSize ?? data.length, 18);
    fields.writeUInt16LE(nameBytes.length, 22);
    const localFields = Buffer.from(fields);
    localFields.writeUInt16LE(0, 24);
    fields.writeUInt16LE(extra.length, 24);
    const head = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), localFields, nameBytes]);
    const tail = Buffer.alloc(16);
    tail.writeUInt32LE(offset, 12);
    central.push(
      Buffer.concat([Buffer.from([0x50, 0x4b, 0x01, 0x02, 20, 0]), fields, tail.subarray(2), nameBytes, extra]),
    );
    local.push(head, stored);
    offset += head.length + stored.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...local, directory, end]));
}

/** Info-ZIP's Unicode Path extra field (0x7075): the UTF-8 name beside a legacy one. */
export function unicodePathExtra(name: string, legacy: Uint8Array): Uint8Array {
  const utf8 = Buffer.from(name, 'utf8');
  const field = Buffer.alloc(4 + 5 + utf8.length);
  field.writeUInt16LE(0x7075, 0);
  field.writeUInt16LE(5 + utf8.length, 2);
  field[4] = 1;
  field.writeUInt32LE(crc32(legacy), 5);
  utf8.copy(field, 9);
  return new Uint8Array(field);
}

const SECTOR = 512;
const END = 0xfffffffe;
const NONE = 0xffffffff;

/** An OLE2 compound file with up to three streams in the root storage. */
export function makeCompound(streams: Array<[name: string, data: Uint8Array]>): Uint8Array {
  const padded = streams.map(([name, data]) => {
    const out = new Uint8Array(Math.max(4096, Math.ceil(data.length / SECTOR) * SECTOR));
    out.set(data);
    return { name, data: out };
  });
  const fat: number[] = [0xfffffffd, END];
  const starts: number[] = [];
  for (const s of padded) {
    starts.push(fat.length);
    const count = s.data.length / SECTOR;
    for (let i = 0; i < count; i++) fat.push(i === count - 1 ? END : fat.length + 1);
  }
  if (fat.length > SECTOR / 4 || padded.length > 3) throw new Error('fixture too big for this writer');
  const header = Buffer.alloc(SECTOR, 0);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header);
  header.writeUInt16LE(0x3e, 24);
  header.writeUInt16LE(3, 26);
  header.writeUInt16LE(0xfffe, 28);
  header.writeUInt16LE(9, 30);
  header.writeUInt16LE(6, 32);
  header.writeUInt32LE(1, 44);
  header.writeUInt32LE(1, 48);
  header.writeUInt32LE(4096, 56);
  header.writeUInt32LE(END, 60);
  header.writeUInt32LE(END, 68);
  header.fill(0xff, 76);
  header.writeUInt32LE(0, 76);
  const table = Buffer.alloc(SECTOR, 0xff);
  for (const [i, v] of fat.entries()) table.writeUInt32LE(v, i * 4);
  const directory = Buffer.alloc(SECTOR, 0);
  const entry = (
    i: number,
    name: string,
    type: number,
    links: { right?: number; child?: number },
    start: number,
    size: number,
  ) => {
    const o = i * 128;
    directory.write(name, o, 'utf16le');
    directory.writeUInt16LE(name.length * 2 + 2, o + 64);
    directory[o + 66] = type;
    directory[o + 67] = 1;
    directory.writeUInt32LE(NONE, o + 68);
    directory.writeUInt32LE(links.right ?? NONE, o + 72);
    directory.writeUInt32LE(links.child ?? NONE, o + 76);
    directory.writeUInt32LE(start, o + 116);
    directory.writeUInt32LE(size, o + 120);
  };
  entry(0, 'Root Entry', 5, { child: 1 }, END, 0);
  for (const [i, s] of padded.entries())
    entry(i + 1, s.name, 2, { right: i + 1 < padded.length ? i + 2 : undefined }, starts[i]!, s.data.length);
  return new Uint8Array(Buffer.concat([header, table, directory, ...padded.map((s) => s.data)]));
}

/**
 * A compound file with streams in storages, each named by its path ("__attach_version1.0_#00000000/__substg1.0_…"):
 * as many as fit the 109 tables its head has room for, every one in sectors of its own at its true size.
 */
export function makeCompoundTree(streams: Array<[path: string, data: Uint8Array]>): Uint8Array {
  interface Node {
    name: string;
    children: Node[];
    data?: Uint8Array;
    id: number;
  }
  const root: Node = { name: 'Root Entry', children: [], id: 0 };
  const nodes = [root];
  for (const [path, data] of streams) {
    let at = root;
    const steps = path.split('/');
    for (const [k, name] of steps.entries()) {
      let next = at.children.find((c) => c.name === name);
      if (!next) {
        next = { name, children: [], id: nodes.length };
        at.children.push(next);
        nodes.push(next);
      }
      if (k === steps.length - 1) next.data = data;
      at = next;
    }
  }
  const sectorsOf = (bytes: number) => Math.max(1, Math.ceil(bytes / SECTOR));
  const directory = Buffer.alloc(sectorsOf(nodes.length * 128) * SECTOR, 0);
  const bodies = nodes.flatMap((n) => (n.data ? [{ n, count: sectorsOf(n.data.length) }] : []));
  const used = directory.length / SECTOR + bodies.reduce((sum, b) => sum + b.count, 0);
  let tables = 1;
  while (tables * (SECTOR / 4) < used + tables) tables++;
  const fat = new Array<number>(tables).fill(0xfffffffd);
  const chained = (count: number) => {
    const start = fat.length;
    for (let i = 0; i < count; i++) fat.push(i === count - 1 ? END : fat.length + 1);
    return start;
  };
  const directoryAt = chained(directory.length / SECTOR);
  const starts = new Map(bodies.map((b) => [b.n.id, chained(b.count)]));
  const siblings = new Map(nodes.flatMap((n) => n.children.map((c, i) => [c.id, n.children[i + 1]?.id])));
  for (const n of nodes) {
    const o = n.id * 128;
    directory.write(n.name, o, 'utf16le');
    directory.writeUInt16LE(n.name.length * 2 + 2, o + 64);
    directory[o + 66] = n === root ? 5 : n.data ? 2 : 1;
    directory[o + 67] = 1;
    directory.writeUInt32LE(NONE, o + 68);
    directory.writeUInt32LE(siblings.get(n.id) ?? NONE, o + 72);
    directory.writeUInt32LE(n.children[0]?.id ?? NONE, o + 76);
    directory.writeUInt32LE(starts.get(n.id) ?? END, o + 116);
    directory.writeUInt32LE(n.data?.length ?? 0, o + 120);
  }
  const header = Buffer.alloc(SECTOR, 0);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header);
  for (const [at, v] of [
    [24, 0x3e],
    [26, 3],
    [28, 0xfffe],
    [30, 9],
    [32, 6],
  ] as const)
    header.writeUInt16LE(v, at);
  // No stream is too small for a sector of its own (56).
  for (const [at, v] of [
    [44, tables],
    [48, directoryAt],
    [56, 0],
    [60, END],
    [68, END],
  ] as const)
    header.writeUInt32LE(v, at);
  header.fill(0xff, 76);
  for (let i = 0; i < tables; i++) header.writeUInt32LE(i, 76 + i * 4);
  const table = Buffer.alloc(tables * SECTOR, 0xff);
  for (const [i, v] of fat.entries()) table.writeUInt32LE(v, i * 4);
  const padded = bodies.map(({ n, count }) => {
    const out = Buffer.alloc(count * SECTOR, 0);
    out.set(n.data!);
    return out;
  });
  return new Uint8Array(Buffer.concat([header, table, directory, ...padded]));
}

/** A minimal XLSX with one sheet of the given rows (inline strings and numbers). */
export function makeXlsx(rows: Array<Array<string | number>>, opts: { name?: string } = {}): Uint8Array {
  const col = (k: number) => {
    let s = '';
    for (let n = k + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
  };
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const body = rows
    .map(
      (r, i) =>
        `<row r="${i + 1}">${r.map((v, k) => (typeof v === 'number' ? `<c r="${col(k)}${i + 1}"><v>${v}</v></c>` : `<c r="${col(k)}${i + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`)).join('')}</row>`,
    )
    .join('');
  const ns =
    'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return makeZip([
    {
      name: '[Content_Types].xml',
      data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
    },
    {
      name: '_rels/.rels',
      data: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    },
    {
      name: 'xl/workbook.xml',
      data: `<workbook ${ns}><sheets><sheet name="${esc(opts.name ?? 'Sheet1')}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: `<worksheet ${ns}><sheetData>${body}</sheetData></worksheet>`,
      deflate: true,
    },
  ]);
}

/**
 * A PDF of text pages in Helvetica (ASCII only), each line placed at x, y in points on an A4 page.
 * `pageLabels`: the catalog's /PageLabels number tree, as PDF source ("<< /Nums [0 << /S /r >>] >>").
 */
export function makeTextPdf(
  pages: Array<Array<{ x: number; y: number; text: string; size?: number }>>,
  opts: {
    pageLabels?: string;
    rules?: Array<Array<[number, number, number, number]>>;
    /**
     * Pages turned on their side (/Rotate 90), the text drawn turned the other way so that it reads upright as shown:
     * each run's x, y is then where it stands in the page's own space, its letters running up the page.
     */
    rotate?: boolean;
    /** Sheets laid on their side, as those with two pages on them are: 842 points wide and 595 high. */
    landscape?: boolean;
  } = {},
): Uint8Array {
  const objects: string[] = [
    `<< /Type /Catalog /Pages 2 0 R${opts.pageLabels ? ` /PageLabels ${opts.pageLabels}` : ''} >>`,
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  for (const [p, lines] of pages.entries()) {
    const n = objects.length + 1;
    // Ruled lines, as tables draw them: x1 y1 x2 y2.
    const rules = (opts.rules?.[p] ?? []).map(([x1, y1, x2, y2]) => `0.5 w ${x1} ${y1} m ${x2} ${y2} l S`);
    const content = [
      ...rules,
      ...lines.map((l) => {
        const at = opts.rotate ? `0 1 -1 0 ${l.x} ${l.y} Tm` : `${l.x} ${l.y} Td`;
        return `BT /F1 ${l.size ?? 10} Tf ${at} (${l.text.replace(/[\\()]/g, (c) => `\\${c}`)}) Tj ET`;
      }),
    ].join('\n');
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${opts.landscape ? '842 595' : '595 842'}]${opts.rotate ? ' /Rotate 90' : ''} /Resources << /Font << /F1 3 0 R >> >> /Contents ${n + 1} 0 R >>`,
    );
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  }
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}
