import { deflateSync } from 'node:zlib';
import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { detectFormat, parseFile } from '../src/parse/index.ts';
import { openCompound } from '../src/parse/ole.ts';
import { parsePpt } from '../src/parse/ppt.ts';
import { UnsupportedFormat } from '../src/parse/types.ts';

// ---------------------------------------------------------------------------
// A compound-file writer, enough to build fixtures: 512-byte sectors, one table
// sector, and every stream padded past the size below which streams go into the
// mini stream (trailing zeros in a stream are not read by anything).
// ---------------------------------------------------------------------------

const SECTOR = 512;
const END = 0xfffffffe;
const NONE = 0xffffffff;

function makeCompound(streams: Array<[name: string, data: Uint8Array]>): Uint8Array {
  const padded = streams.map(([name, data]) => {
    const out = new Uint8Array(Math.max(4096, Math.ceil(data.length / SECTOR) * SECTOR));
    out.set(data);
    return { name, data: out };
  });
  const fat: number[] = [0xfffffffd, END]; // sector 0 is the table itself, sector 1 the directory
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
  header.writeUInt16LE(9, 30); // sector size 512
  header.writeUInt16LE(6, 32); // mini sector size 64
  header.writeUInt32LE(1, 44); // one table sector
  header.writeUInt32LE(1, 48); // directory starts in sector 1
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

// ---------------------------------------------------------------------------
// PowerPoint records
// ---------------------------------------------------------------------------

type Bytes = Uint8Array | Buffer;
const u16 = (...values: number[]) => Buffer.from(new Uint16Array(values).buffer);
const u32 = (...values: number[]) => Buffer.from(new Uint32Array(values).buffer);
const i32 = (...values: number[]) => Buffer.from(new Int32Array(values).buffer);
const atom = (type: number, body: Bytes, instance = 0, version = 0) =>
  Buffer.concat([u16((instance << 4) | version, type), u32(body.length), body]);
const box = (type: number, kids: Bytes[], instance = 0) => atom(type, Buffer.concat(kids), instance, 0xf);

const chars = (text: string) => atom(0x0fa0, Buffer.from(text, 'utf16le'));
const latin = (text: string) => atom(0x0fa8, Buffer.from(text, 'latin1'));
const textHeader = (kind: number) => atom(0x0f9f, u32(kind));
const slidePersist = (persistId: number, slideId: number) => atom(0x03f3, u32(persistId, 0, 0, slideId, 0));
/** Paragraph runs: [characters, indent level, bullet on/off or as the master says]. Character runs are left out. */
const paragraphStyle = (runs: Array<[count: number, level: number, bullet?: boolean]>) =>
  atom(
    0x0fa1,
    Buffer.concat(
      runs.map(([count, level, bullet]) =>
        Buffer.concat([
          u32(count),
          u16(level),
          bullet === undefined ? u32(0) : Buffer.concat([u32(0x1), u16(bullet ? 1 : 0)]),
        ]),
      ),
    ),
  );

const shapeAtom = (flags = 0xa00, type = 1) => atom(0xf00a, u32(1025, flags), type, 2);
/** On the slide: top, left, right, bottom as 16-bit numbers. */
const anchor = (left: number, top: number, width = 2000, height = 300) =>
  atom(0xf010, Buffer.from(new Int16Array([top, left, left + width, top + height]).buffer));
/** In a group: left, top, right, bottom as 32-bit numbers. */
const childAnchor = (left: number, top: number, width: number, height: number) =>
  atom(0xf00f, i32(left, top, left + width, top + height));
const placeholder = (id: number) => box(0xf011, [atom(0x0bc3, Buffer.concat([i32(0), Buffer.from([id, 0, 0, 0])]))]);
const textbox = (...records: Bytes[]) => atom(0xf00d, Buffer.concat(records));
const outlineRef = (index: number) => atom(0x0f9e, i32(index));
const sp = (...records: Bytes[]) => box(0xf004, records);
/** Shape properties: plain values, then the data of the complex ones. */
function properties(type: number, props: Array<[id: number, value: number | Buffer]>) {
  const fixed = props.map(([id, value]) =>
    Buffer.concat([
      u16(typeof value === 'number' ? id : id | 0x8000),
      u32(typeof value === 'number' ? value : value.length),
    ]),
  );
  return atom(
    type,
    Buffer.concat([...fixed, ...props.map(([, value]) => (typeof value === 'number' ? Buffer.alloc(0) : value))]),
    props.length,
    3,
  );
}
const patriarch = sp(atom(0xf009, i32(0, 0, 0, 0), 0, 1), shapeAtom(0x5, 0));
const drawing = (...shapes: Bytes[]) =>
  box(0x040c, [box(0xf002, [atom(0xf008, u32(shapes.length + 1, 1025)), box(0xf003, [patriarch, ...shapes])])]);
const slideAtom = (notesId = 0) =>
  atom(0x03ef, Buffer.concat([u32(0), Buffer.alloc(8), u32(0x80000000, notesId), u16(0, 0)]), 0, 2);
const slide = (notesId: number, ...shapes: Bytes[]) => box(0x03ee, [slideAtom(notesId), drawing(...shapes)]);

/** Lays records end to end and remembers where each one starts. */
class Stream {
  private parts: Buffer[] = [];
  length = 0;
  add(record: Buffer): number {
    const at = this.length;
    this.parts.push(record);
    this.length += record.length;
    return at;
  }
  /** A save: the directory of what this save wrote, and the edit record that points at it and at the save before. */
  save(written: Array<[persistId: number, offset: number]>, previousEdit: number, encrypted = false): number {
    const directory = this.add(atom(0x1772, Buffer.concat(written.map(([id, offset]) => u32((1 << 20) | id, offset)))));
    return this.add(
      atom(
        0x0ff5,
        Buffer.concat([
          u32(256),
          u16(0),
          Buffer.from([0, 3]),
          u32(previousEdit, directory, 1, 10),
          u16(0, 0),
          encrypted ? u32(9) : Buffer.alloc(0),
        ]),
      ),
    );
  }
  bytes = () => Buffer.concat(this.parts);
}

const currentUser = (edit: number, token = 0xe391c05f) =>
  atom(0x0ff6, Buffer.concat([u32(0x14, token, edit), u16(0, 0x03f4), Buffer.from([3, 0, 0, 0])]));

function png(colour: string): Buffer {
  const canvas = createCanvas(160, 100);
  const g = canvas.getContext('2d');
  g.fillStyle = colour;
  g.fillRect(0, 0, 160, 100);
  g.fillStyle = '#fff';
  g.fillRect(20, 20, 30, 50);
  return canvas.toBuffer('image/png');
}

const photo = png('#070');
// The pictures stream: a PNG behind one checksum and a tag byte, then a drawing stored deflated behind its metafile header.
const pngBlip = atom(0xf01e, Buffer.concat([Buffer.alloc(16, 7), Buffer.from([0xff]), photo]), 0x6e0);
const emf = Buffer.alloc(120);
emf.writeUInt32LE(1, 0);
emf.write(' EMF', 40, 'latin1');
const packed = deflateSync(emf);
const emfBlip = atom(
  0xf01a,
  Buffer.concat([
    Buffer.alloc(16, 8),
    u32(emf.length),
    Buffer.alloc(24),
    u32(packed.length),
    Buffer.from([0, 0xfe]),
    packed,
  ]),
  0x3d4,
);
const pictures = Buffer.concat([pngBlip, emfBlip]);
const storeEntry = (kind: number, offset: number, size: number) =>
  atom(
    0xf007,
    Buffer.concat([Buffer.from([kind, kind]), Buffer.alloc(16, 7), u16(0xff), u32(size, 1, offset), Buffer.alloc(4)]),
    kind,
    2,
  );

const BODY_TEXT = 1;
const BODY = '첫째 항목\r둘째 항목\r하위 항목\r맺음말';

function makeDeck(opts: { encrypted?: boolean; staleCurrentUser?: boolean; plainMaster?: boolean } = {}): Uint8Array {
  const s = new Stream();
  const document = s.add(
    box(0x03e8, [
      atom(0x03e9, Buffer.concat([i32(5760, 4320, 4320, 5760), Buffer.alloc(24)]), 0, 1),
      box(0x040b, [
        box(0xf000, [
          box(0xf001, [storeEntry(6, 0, pngBlip.length), storeEntry(2, pngBlip.length, emfBlip.length)], 2),
        ]),
      ]),
      box(
        0x0ff0,
        [
          slidePersist(2, 256),
          textHeader(0),
          chars('현황\x0b보고'),
          textHeader(BODY_TEXT),
          chars(BODY),
          // Two top-level items, one a level down, and a closing paragraph with its bullet turned off.
          paragraphStyle([
            [12, 0],
            [6, 1],
            [4, 0, false],
          ]),
          slidePersist(3, 257),
          textHeader(0),
          latin('Second slide'),
        ],
        0,
      ),
      box(0x0ff0, [slidePersist(5, 0x80000000)], 1),
      box(0x0ff0, [slidePersist(4, 300)], 2),
    ]),
  );
  // The master's style for body text: five levels, and whether the first of them has a bullet.
  const master = s.add(
    box(0x03f8, [atom(0x0fa3, Buffer.concat([u16(5), u32(0x1), u16(opts.plainMaster ? 0 : 1)]), BODY_TEXT)]),
  );
  const first = s.add(
    slide(
      300,
      // Drawn in this order; read by position: the title is the heading, then body, text box, pictures.
      sp(shapeAtom(), anchor(300, 3600), textbox(textHeader(4), chars('글상자 본문'))),
      sp(shapeAtom(), anchor(300, 1000, 5000, 2000), placeholder(0x0e), textbox(outlineRef(1))),
      sp(shapeAtom(), anchor(300, 200), placeholder(0x0d), textbox(outlineRef(0))),
      sp(
        shapeAtom(0xa00, 75),
        properties(0xf00b, [
          [0x4104, 1],
          [0x0381, Buffer.from('조직도 사진\0', 'utf16le')],
        ]),
        anchor(300, 3900),
      ),
      sp(shapeAtom(0xa00, 75), properties(0xf00b, [[0x4104, 2]]), anchor(3000, 3900)),
      // The slide number: a placeholder, and once more as a plain text box whose "*" a record marks as the number.
      sp(shapeAtom(), anchor(5000, 4100), placeholder(0x08), textbox(textHeader(4), latin('*'), atom(0x0fd8, i32(0)))),
      sp(shapeAtom(), anchor(2500, 4100), textbox(textHeader(4), latin('- * -'), atom(0x0fd8, i32(2)))),
      // A deleted shape stays in the file until the next full save.
      sp(shapeAtom(0xa08), anchor(300, 3000), textbox(textHeader(4), chars('지운 도형'))),
    ),
  );
  const second = s.add(slide(0, sp(shapeAtom(), anchor(300, 1000), textbox(textHeader(4), chars('저장 전 문구')))));
  const notes = s.add(
    box(0x03f0, [
      atom(0x03f1, Buffer.concat([u32(256), u16(0, 0)]), 0, 1),
      drawing(
        sp(
          shapeAtom(),
          anchor(300, 3000),
          placeholder(0x0c),
          textbox(textHeader(2), chars('3분기 반등을 강조\r\r질문은 끝에')),
        ),
        sp(shapeAtom(), anchor(300, 100), placeholder(0x08), textbox(textHeader(4), latin('*'))),
      ),
    ]),
  );
  const firstEdit = s.save(
    [
      [1, document],
      [2, first],
      [3, second],
      [4, notes],
      [5, master],
    ],
    0,
  );

  // A second save: only the second slide changed, so only it is written again.
  const cellAt = (col: number, row: number, text: string, cols = 1, rows = 1) =>
    sp(shapeAtom(0xa02), childAnchor(col * 100, row * 40, cols * 100, rows * 40), textbox(textHeader(4), chars(text)));
  const tableGroup = box(0xf003, [
    sp(
      atom(0xf009, i32(0, 0, 300, 120), 0, 1),
      shapeAtom(0x201, 0),
      properties(0xf122, [[0x039f, 1]]),
      anchor(300, 2000, 3000, 1200),
    ),
    cellAt(1, 0, '인원', 2),
    cellAt(0, 0, '구분', 1, 2),
    cellAt(2, 1, '여'),
    cellAt(1, 1, '남'),
    cellAt(0, 2, '본부'),
    cellAt(1, 2, '12'),
    cellAt(2, 2, '8'),
    // A rule between rows: a shape without text and without height.
    sp(shapeAtom(0xa02, 20), childAnchor(0, 40, 300, 0)),
  ]);
  const rewritten = s.add(
    slide(
      0,
      sp(shapeAtom(), anchor(300, 1000), textbox(textHeader(4), chars('세\r로'))),
      tableGroup,
      sp(shapeAtom(), anchor(300, 3500), textbox(textHeader(4), chars('저장 후 문구'))),
    ),
  );
  const lastEdit = s.save([[3, rewritten]], firstEdit, opts.encrypted);

  return makeCompound([
    ['PowerPoint Document', s.bytes()],
    ['Current User', currentUser(opts.staleCurrentUser ? 4 : lastEdit)],
    ['Pictures', pictures],
  ]);
}

describe('compound file', () => {
  it('lists streams and reads them back', () => {
    const file = openCompound(
      makeCompound([
        ['First', Buffer.from('hello')],
        ['Second Stream', Buffer.alloc(5000, 3)],
      ]),
    );
    expect(file.names().sort()).toEqual(['First', 'Second Stream']);
    expect(Buffer.from(file.read('First')!.subarray(0, 5)).toString()).toBe('hello');
    expect(
      file
        .read('Second Stream')!
        .subarray(0, 5000)
        .every((b) => b === 3),
    ).toBe(true);
    expect(file.read('Missing')).toBeUndefined();
    expect(() => openCompound(new Uint8Array(600))).toThrow(/손상/);
  });

  it('does not follow a table that points back at itself', () => {
    const data = makeCompound([['Loop', Buffer.alloc(4096, 1)]]);
    // Make the stream's second sector point at its first.
    new DataView(data.buffer).setUint32(SECTOR + 3 * 4, 2, true);
    expect(openCompound(data).read('Loop')!.length).toBe(4096);
  });
});

describe('ppt', () => {
  it('is recognised by the stream inside, not by its name', () => {
    const deck = makeDeck();
    expect(detectFormat(deck, '보고.ppt')).toBe('ppt');
    expect(detectFormat(deck, '이름이 틀린.hwp')).toBe('ppt');
    expect(detectFormat(deck, 'noext')).toBe('ppt');
    // Other things in the same container are known by their streams too: Word and Excel 97–2003 are read through
    // the converter (test/formats.test.ts), whatever their name.
    const other = makeCompound([['WordDocument', Buffer.alloc(10)]]);
    expect(detectFormat(other, 'a.hwp')).toBe('doc');
    expect(detectFormat(other, 'a.doc')).toBe('doc');
    expect(detectFormat(makeCompound([['Workbook', Buffer.alloc(10)]]), 'a.xls')).toBe('xls');
    expect(() => detectFormat(makeCompound([['Unknown', Buffer.alloc(10)]]), 'a.doc')).toThrow(UnsupportedFormat);
    expect(() => detectFormat(makeCompound([['EncryptedPackage', Buffer.alloc(10)]]), 'a.pptx')).toThrow(/암호/);
  });

  it('reads the live slides: title, outline text, text boxes, pictures, notes', async () => {
    const parsed = await parsePpt(makeDeck());
    expect(parsed.format).toBe('ppt');
    expect(parsed.pageCount).toBe(2);
    expect(parsed.titleHint).toBe('현황 보고');
    expect(parsed.lines.filter((l) => l.heading).map((l) => [l.page, l.heading, l.text])).toEqual([
      [1, 2, '현황 보고'],
      [2, 2, 'Second slide'],
    ]);
    expect(parsed.lines.filter((l) => l.page === 1).map((l) => l.text)).toEqual([
      '현황 보고',
      '- 첫째 항목',
      '- 둘째 항목',
      '◦ 하위 항목',
      '맺음말',
      '글상자 본문',
      '조직도 사진',
      '발표자 노트: 3분기 반등을 강조',
      '발표자 노트: 질문은 끝에',
    ]);
    const figure = parsed.lines.find((l) => l.figure)!;
    expect(figure.figure).toMatchObject({ mime: 'image/png', width: 160, height: 100, caption: '조직도 사진' });
    expect(Buffer.from(parsed.media!.get(figure.figure!.hash)!.data)).toEqual(photo);
    // The drawing was unpacked far enough for the sink to see what it is.
    expect(parsed.warnings).toEqual(['벡터 그림(EMF·WMF) 1개는 변환할 수 없어 싣지 못함']);
  });

  it('reads the last saved version of a slide, and its table as a table', async () => {
    const parsed = await parseFile(makeDeck(), 'ppt');
    expect(parsed.lines.filter((l) => l.page === 2).map((l) => `${l.table ? 'T' : ' '} ${l.text}`)).toEqual([
      '  Second slide',
      '  세로',
      'T | 구분 | 인원 | 인원 |',
      'T | 구분 | 남 | 여 |',
      'T | 본부 | 12 | 8 |',
      '  저장 후 문구',
    ]);
    expect(parsed.lines.some((l) => l.text.includes('저장 전'))).toBe(false);
  });

  it('takes from the master whether top-level body text is a list', async () => {
    const parsed = await parsePpt(makeDeck({ plainMaster: true }));
    expect(parsed.lines.slice(1, 5).map((l) => l.text)).toEqual(['첫째 항목', '둘째 항목', '◦ 하위 항목', '맺음말']);
  });

  it('finds the last edit by itself when the pointer to it is wrong', async () => {
    const parsed = await parsePpt(makeDeck({ staleCurrentUser: true }));
    expect(parsed.lines.some((l) => l.text === '저장 후 문구')).toBe(true);
    expect(parsed.lines.some((l) => l.text.includes('저장 전'))).toBe(false);
  });

  it('says so when the file is password-protected', async () => {
    await expect(parsePpt(makeDeck({ encrypted: true }))).rejects.toThrow('암호가 걸린 파워포인트 문서는 읽을 수 없음');
  });
});
