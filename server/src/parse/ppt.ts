/**
 * PowerPoint 97-2003 presentations (.ppt).
 *
 * The file is a compound file whose main stream is a long run of records. Saving
 * does not rewrite it: PowerPoint appends the records that changed and a new
 * directory saying where the current version of each one is. Reading the stream
 * from the top would therefore find slides that were deleted and old wordings of
 * slides that were edited. This reader starts where PowerPoint starts: the
 * "Current User" stream points at the last edit, each edit points at the one
 * before it, and together their directories say where every live record is.
 *
 * A slide's text is kept in two places. Titles and body text, what the outline
 * view shows, sit in a list in the document record; other text sits in the shapes
 * of the slide's drawing. A placeholder shape only points into the list, so the
 * shapes are what gives the reading order and the list is where the words are.
 */
import { inflateSync } from 'node:zlib';
import { words } from '../content/index.ts';
import { cleanText } from './chart.ts';
import { FigureSink } from './figures.ts';
import { openCompound } from './ole.ts';
import {
  type Box,
  bulletLine,
  groupTransform,
  inReadingOrder,
  joinStacked,
  realDescription,
  saysSomething,
  type Transform,
} from './pptx.ts';
import { expandCells, rowLine, type TableCell } from './table.ts';
import type { Line, ParsedFile } from './types.ts';

/** Record types, as named in the format's specification. */
const T = {
  Document: 0x03e8,
  DocumentAtom: 0x03e9,
  Slide: 0x03ee,
  SlideAtom: 0x03ef,
  Notes: 0x03f0,
  SlidePersistAtom: 0x03f3,
  MainMaster: 0x03f8,
  DrawingGroup: 0x040b,
  Drawing: 0x040c,
  PlaceholderAtom: 0x0bc3,
  OutlineTextRefAtom: 0x0f9e,
  TextHeaderAtom: 0x0f9f,
  TextCharsAtom: 0x0fa0,
  StyleTextPropAtom: 0x0fa1,
  TxMasterStyleAtom: 0x0fa3,
  TextBytesAtom: 0x0fa8,
  SlideNumberAtom: 0x0fd8,
  SlideListWithText: 0x0ff0,
  UserEditAtom: 0x0ff5,
  PersistDirectoryAtom: 0x1772,
  DggContainer: 0xf000,
  BStoreContainer: 0xf001,
  DgContainer: 0xf002,
  SpgrContainer: 0xf003,
  SpContainer: 0xf004,
  BlipStoreEntry: 0xf007,
  GroupCoordinates: 0xf009,
  ShapeAtom: 0xf00a,
  Properties: 0xf00b,
  ClientTextbox: 0xf00d,
  ChildAnchor: 0xf00f,
  ClientAnchor: 0xf010,
  ClientData: 0xf011,
  BlipFirst: 0xf018,
  BlipLast: 0xf117,
  SecondaryProperties: 0xf121,
  TertiaryProperties: 0xf122,
} as const;

/** Kinds of text (TextHeaderAtom). */
const TITLE = 0;
const BODY = 1;
const CENTER_TITLE = 6;
const HALF_BODY = 7;
const QUARTER_BODY = 8;
const OTHER = 4;

/** Placeholders for the date, the slide number, the footer and the header: on every slide, about none of them. */
const isFurniture = (placeholder: number | undefined) =>
  placeholder !== undefined && placeholder >= 0x07 && placeholder <= 0x0a;

/** Shape properties this reader looks at. */
const P = { pictureBlip: 0x0104, fillType: 0x0180, fillBlip: 0x0186, description: 0x0381, table: 0x039f } as const;
const FILL_PICTURE = 3;

interface Rec {
  type: number;
  instance: number;
  /** First byte of the record's content, and the byte after its last. */
  start: number;
  end: number;
}

/** A stream of records. Lengths come from the file, so every record is cut to what its parent, or the stream, really holds. */
function records(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const at = (o: number, limit = bytes.length): Rec | undefined => {
    if (o < 0 || o + 8 > limit) return undefined;
    const start = o + 8;
    return {
      type: view.getUint16(o + 2, true),
      instance: view.getUint16(o, true) >> 4,
      start,
      end: Math.min(limit, start + view.getUint32(o + 4, true)),
    };
  };
  const between = (from: number, to: number): Rec[] => {
    const out: Rec[] = [];
    for (let r = at(from, to); r; r = at(r.end, to)) out.push(r);
    return out;
  };
  const kids = (r: Rec | undefined) => (r ? between(r.start, r.end) : []);
  const kid = (r: Rec | undefined, type: number) => kids(r).find((k) => k.type === type);
  const fits = (r: Rec, o: number, n: number) => r.start + o + n <= r.end;
  return {
    bytes,
    at,
    between,
    kids,
    kid,
    u8: (r: Rec, o: number) => (fits(r, o, 1) ? view.getUint8(r.start + o) : 0),
    u16: (r: Rec, o: number) => (fits(r, o, 2) ? view.getUint16(r.start + o, true) : 0),
    i16: (r: Rec, o: number) => (fits(r, o, 2) ? view.getInt16(r.start + o, true) : 0),
    u32: (r: Rec, o: number) => (fits(r, o, 4) ? view.getUint32(r.start + o, true) : 0),
    i32: (r: Rec, o: number) => (fits(r, o, 4) ? view.getInt32(r.start + o, true) : 0),
  };
}

type Records = ReturnType<typeof records>;

/**
 * Where the current version of every record is. Edits are walked from the newest
 * back, and the first place found for a record is kept: older places are what the
 * record used to be.
 */
function liveRecords(
  doc: Records,
  currentUser: Uint8Array | undefined,
): { record(id: number): Rec | undefined; documentRef: number } {
  const edit = (o: number) => {
    const r = doc.at(o);
    return r?.type === T.UserEditAtom ? r : undefined;
  };
  let start = 0;
  if (currentUser && currentUser.length >= 20) {
    const view = new DataView(currentUser.buffer, currentUser.byteOffset, currentUser.byteLength);
    if (view.getUint32(12, true) === 0xf3d1c4df) throw new Error(words.parse.pptEncrypted);
    start = view.getUint32(16, true);
  }
  if (!edit(start)) {
    // No usable pointer: the newest edit is the last one in the stream.
    for (const r of doc.between(0, doc.bytes.length)) if (r.type === T.UserEditAtom) start = r.start - 8;
  }
  const offsets = new Map<number, number>();
  let documentRef = 0;
  const seen = new Set<number>();
  for (let r = edit(start); r && !seen.has(r.start); r = edit(doc.u32(r, 8))) {
    seen.add(r.start);
    // An edit of an encrypted file carries one more field: the reference to its encryption record.
    if (r.end - r.start >= 32) throw new Error(words.parse.pptEncrypted);
    documentRef ||= doc.u32(r, 16);
    const dir = doc.at(doc.u32(r, 12));
    if (dir?.type !== T.PersistDirectoryAtom) continue;
    // Runs of consecutive ids: twenty bits of first id, twelve bits of count, then one offset per id.
    for (let o = 0; o + 4 <= dir.end - dir.start; ) {
      const head = doc.u32(dir, o);
      const first = head & 0xfffff;
      const count = head >>> 20;
      for (let k = 0; k < count; k++) if (!offsets.has(first + k)) offsets.set(first + k, doc.u32(dir, o + 4 + k * 4));
      o += 4 + count * 4;
    }
  }
  return { record: (id) => (offsets.has(id) ? doc.at(offsets.get(id)!) : undefined), documentRef };
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

interface Paragraph {
  text: string;
  level: number;
  /** What the paragraph itself says about having a bullet; undefined when it leaves that to the master. */
  bullet?: boolean;
}

interface TextBlock {
  kind: number;
  paragraphs: Paragraph[];
}

interface ParagraphRun {
  count: number;
  level: number;
  bullet?: boolean;
}

/** Whether a paragraph format turns the bullet on or off. `o` is where its mask is. */
function bulletFlag(doc: Records, r: Rec, o: number): boolean | undefined {
  return doc.u32(r, o) & 0x1 ? (doc.u16(r, o + 4) & 0x1) !== 0 : undefined;
}

/**
 * The paragraph part of a text's formatting: for each run of characters, how deep
 * its paragraphs are indented and whether they have a bullet. Each run lists only
 * the settings it changes, so its length depends on a mask of what is present.
 */
function paragraphRuns(doc: Records, r: Rec, chars: number): ParagraphRun[] {
  const runs: ParagraphRun[] = [];
  const size = r.end - r.start;
  // The runs cover the text and the paragraph mark that closes it.
  for (let o = 0, covered = 0; covered < chars + 1 && o + 10 <= size; ) {
    const count = doc.u32(r, o);
    const mask = doc.u32(r, o + 6);
    runs.push({ count, level: Math.min(4, doc.u16(r, o + 4)), bullet: bulletFlag(doc, r, o + 6) });
    covered += count;
    o += 10;
    if (mask & 0x000f) o += 2; // bullet flags
    if (mask & 0x0080) o += 2; // bullet character
    if (mask & 0x0010) o += 2; // bullet font
    if (mask & 0x0040) o += 2; // bullet size
    if (mask & 0x0020) o += 4; // bullet colour
    if (mask & 0x0800) o += 2; // alignment
    if (mask & 0x1000) o += 2; // line spacing
    if (mask & 0x2000) o += 2; // space before
    if (mask & 0x4000) o += 2; // space after
    if (mask & 0x0100) o += 2; // left margin
    if (mask & 0x0400) o += 2; // indent
    if (mask & 0x8000) o += 2; // default tab size
    if (mask & 0x100000) o += 2 + doc.u16(r, o) * 4; // tab stops
    if (mask & 0x010000) o += 2; // font alignment
    if (mask & 0x0e0000) o += 2; // wrapping
    if (mask & 0x200000) o += 2; // text direction
  }
  return runs;
}

/**
 * The texts in a run of sibling records: a header opens a text and says what kind
 * it is, the characters and their formatting follow. Text is stored as UTF-16, or
 * one byte per character when no character needs more. A paragraph ends at a
 * carriage return; a vertical tab is a line break inside one.
 */
function readTexts(doc: Records, recs: Rec[]): TextBlock[] {
  const blocks: Array<TextBlock & { raw: string; runs: ParagraphRun[] }> = [];
  for (const r of recs) {
    if (r.type === T.TextHeaderAtom) blocks.push({ kind: doc.u32(r, 0), raw: '', runs: [], paragraphs: [] });
    else if (r.type === T.TextCharsAtom || r.type === T.TextBytesAtom) {
      if (!blocks.length) blocks.push({ kind: OTHER, raw: '', runs: [], paragraphs: [] });
      blocks[blocks.length - 1]!.raw = new TextDecoder(r.type === T.TextCharsAtom ? 'utf-16le' : 'latin1').decode(
        doc.bytes.subarray(r.start, r.end),
      );
    } else {
      const block = blocks[blocks.length - 1];
      if (!block) continue;
      if (r.type === T.StyleTextPropAtom) block.runs = paragraphRuns(doc, r, block.raw.length);
      else if (r.type === T.SlideNumberAtom) {
        // The slide's number is a stand-in character in the text; this record says which one.
        const at = doc.i32(r, 0);
        if (at >= 0 && at < block.raw.length)
          block.raw = block.raw.slice(0, at) + PAGE_NUMBER + block.raw.slice(at + 1);
      }
    }
  }
  for (const block of blocks) block.paragraphs = toParagraphs(block.raw, block.runs);
  return blocks;
}

/** Stands where a text shows the number of its slide. Not a character any text contains. */
const PAGE_NUMBER = '\ufffe';

function toParagraphs(raw: string, runs: ParagraphRun[]): Paragraph[] {
  const out: Paragraph[] = [];
  let offset = 0;
  let run = 0;
  let covered = runs[0]?.count ?? 0;
  for (const piece of raw.split('\r')) {
    while (run < runs.length - 1 && offset >= covered) covered += runs[++run]!.count;
    offset += piece.length + 1;
    const text = cleanText(piece.replaceAll(PAGE_NUMBER, ' '));
    // Decks without a slide-number placeholder draw the number in a text box; it is furniture all the same.
    if (!text || (piece.includes(PAGE_NUMBER) && !saysSomething(text))) continue;
    out.push({ text, level: runs[run]?.level ?? 0, bullet: runs[run]?.bullet });
  }
  return joinStacked(out);
}

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

interface Shape {
  /** Place on the slide. */
  box?: Box;
  /** Place among its siblings, before the groups above it are applied. */
  frame?: Box;
  flip: { h: boolean; v: boolean };
  placeholder?: number;
  text?: TextBlock;
  /** Number of the picture in the document's picture store, from 1. */
  picture?: number;
  description?: string;
  /** A group: the shapes in it. */
  kids?: Shape[];
  /** The group is a table and its shapes are the cells. */
  table?: boolean;
}

interface Property {
  value: number;
  data?: Uint8Array;
}

/** A shape's property table: fixed-size entries, then the data of those too big for an entry, in the same order. */
function properties(doc: Records, sp: Rec): Map<number, Property> {
  const out = new Map<number, Property>();
  for (const r of doc.kids(sp)) {
    if (r.type !== T.Properties && r.type !== T.SecondaryProperties && r.type !== T.TertiaryProperties) continue;
    let data = r.start + r.instance * 6;
    for (let i = 0; i < r.instance && (i + 1) * 6 <= r.end - r.start; i++) {
      const id = doc.u16(r, i * 6);
      const value = doc.u32(r, i * 6 + 2);
      if (id & 0x8000) {
        out.set(id & 0x3fff, { value, data: doc.bytes.subarray(Math.min(data, r.end), Math.min(data + value, r.end)) });
        data += value;
      } else out.set(id & 0x3fff, { value });
    }
  }
  return out;
}

function readShape(doc: Records, sp: Rec, outer: Transform, outline: TextBlock[]): Shape | undefined {
  const atom = doc.kid(sp, T.ShapeAtom);
  const flags = atom ? doc.u32(atom, 4) : 0;
  if (flags & 0x8) return undefined; // deleted, kept in the file only until the next full save
  const shape: Shape = { flip: { h: (flags & 0x40) !== 0, v: (flags & 0x80) !== 0 } };

  // A shape on the slide is anchored in slide units, top first; one in a group in the group's units, left first.
  const client = doc.kid(sp, T.ClientAnchor);
  const inGroup = doc.kid(sp, T.ChildAnchor);
  if (inGroup) {
    const [l, t, r, b] = [0, 4, 8, 12].map((o) => doc.i32(inGroup, o)) as [number, number, number, number];
    shape.frame = { x: l, y: t, w: r - l, h: b - t };
  } else if (client) {
    const wide = client.end - client.start >= 16;
    const [t, l, r, b] = [0, 1, 2, 3].map((i) => (wide ? doc.i32(client, i * 4) : doc.i16(client, i * 2))) as [
      number,
      number,
      number,
      number,
    ];
    shape.frame = { x: l, y: t, w: r - l, h: b - t };
  }
  if (shape.frame) shape.box = outer(shape.frame);

  const placeholder = doc.kid(doc.kid(sp, T.ClientData), T.PlaceholderAtom);
  if (placeholder) shape.placeholder = doc.u8(placeholder, 4);

  const textbox = doc.kid(sp, T.ClientTextbox);
  if (textbox) {
    const inside = doc.kids(textbox);
    const ref = inside.find((k) => k.type === T.OutlineTextRefAtom);
    // A placeholder's words are in the document's outline list; the shape holds their number in that list.
    shape.text = ref ? outline[doc.i32(ref, 0)] : readTexts(doc, inside)[0];
  }

  const props = properties(doc, sp);
  const picture =
    props.get(P.pictureBlip)?.value ??
    (props.get(P.fillType)?.value === FILL_PICTURE ? props.get(P.fillBlip)?.value : undefined);
  if (picture) shape.picture = picture;
  const description = props.get(P.description)?.data;
  if (description) shape.description = new TextDecoder('utf-16le').decode(description).replace(/\0[\s\S]*$/, '');
  if ((props.get(P.table)?.value ?? 0) & 0x1) shape.table = true;
  return shape;
}

/** A group: its first shape is the group itself and gives the coordinate space of the others. */
function readGroup(doc: Records, spgr: Rec, outer: Transform, outline: TextBlock[], depth = 0): Shape {
  const members = doc.kids(spgr);
  const head = members.find((k) => k.type === T.SpContainer);
  const self = head ? readShape(doc, head, outer, outline) : undefined;
  const coords = doc.kid(head, T.GroupCoordinates);
  const [l, t, r, b] = [0, 4, 8, 12].map((o) => (coords ? doc.i32(coords, o) : 0)) as [number, number, number, number];
  const inner =
    self?.frame && coords ? groupTransform(self.frame, { x: l, y: t, w: r - l, h: b - t }, self.flip, outer) : outer;
  const kids: Shape[] = [];
  for (const k of members) {
    if (k === head) continue;
    const shape =
      k.type === T.SpgrContainer
        ? depth < 32
          ? readGroup(doc, k, inner, outline, depth + 1)
          : undefined
        : k.type === T.SpContainer
          ? readShape(doc, k, inner, outline)
          : undefined;
    if (shape) kids.push(shape);
  }
  return { flip: { h: false, v: false }, box: self?.box, kids, table: self?.table };
}

/** The shapes drawn on a slide or a notes page. The background is a shape outside the tree and is left out. */
function drawingShapes(doc: Records, container: Rec, outline: TextBlock[]): Shape[] {
  const tree = doc.kid(doc.kid(doc.kid(container, T.Drawing), T.DgContainer), T.SpgrContainer);
  return tree ? (readGroup(doc, tree, (box) => box, outline).kids ?? []) : [];
}

const allShapes = (shapes: Shape[]): Shape[] => shapes.flatMap((s) => (s.kids ? allShapes(s.kids) : [s]));

/**
 * A table is stored as a group of text boxes, one per cell, with lines drawn
 * between them. Rows and columns are found from where the boxes begin; a box
 * that reaches past the next beginning is a merged cell.
 */
function tableLines(cells: Shape[], page: number): Line[] | undefined {
  const boxed = cells.filter(
    (c): c is Shape & { frame: Box } =>
      !!c.frame && !c.kids && (c.text !== undefined || (c.frame.w > 0 && c.frame.h > 0)),
  );
  const starts = (values: number[]) => {
    const out: number[] = [];
    // Edges that should coincide can be a unit or two apart.
    for (const v of [...values].sort((a, b) => a - b)) if (!out.length || v - out[out.length - 1]! > 4) out.push(v);
    return out;
  };
  const xs = starts(boxed.map((c) => c.frame.x));
  const ys = starts(boxed.map((c) => c.frame.y));
  if (xs.length < 2 || !ys.length) return undefined;
  const index = (edges: number[], v: number) =>
    Math.max(
      0,
      edges.findLastIndex((e) => e <= v + 4),
    );
  const covered = (edges: number[], from: number, to: number) =>
    Math.max(1, edges.filter((e) => e > from - 4 && e < to - 4).length);
  const rows: Array<Array<TableCell & { col: number }>> = ys.map(() => []);
  for (const c of boxed) {
    const f = c.frame;
    rows[index(ys, f.y)]!.push({
      col: index(xs, f.x),
      paras: c.text?.paragraphs.map((p) => p.text) ?? [],
      rowSpan: covered(ys, f.y, f.y + f.h),
      colSpan: covered(xs, f.x, f.x + f.w),
    });
  }
  const grid = expandCells(rows.map((row) => row.sort((a, b) => a.col - b.col)));
  return grid.filter((row) => row.some(Boolean)).map((row) => ({ text: rowLine(row), table: true, page }));
}

// ---------------------------------------------------------------------------
// Pictures
// ---------------------------------------------------------------------------

/** No drawing in a slide deck inflates to more than this; a metafile that claims to is not one. */
const MAX_METAFILE = 64 * 1024 * 1024;

/** A bitmap stored without its file header, as Windows keeps it in memory, made into a .bmp file. */
function dibToBmp(dib: Uint8Array): Uint8Array {
  if (dib.length < 40) return dib;
  const view = new DataView(dib.buffer, dib.byteOffset, dib.byteLength);
  const headerSize = view.getUint32(0, true);
  const bits = view.getUint16(14, true);
  const colours = view.getUint32(32, true) || (bits <= 8 ? 1 << bits : 0);
  // The three colour masks of a 16- or 32-bit bitmap follow the oldest header as if they were a palette.
  const masks = headerSize === 40 && view.getUint32(16, true) === 3 ? 12 : 0;
  const out = new Uint8Array(14 + dib.length);
  const head = new DataView(out.buffer);
  out[0] = 0x42;
  out[1] = 0x4d;
  head.setUint32(2, out.length, true);
  head.setUint32(10, 14 + headerSize + masks + colours * 4, true);
  out.set(dib, 14);
  return out;
}

/**
 * The picture in a blip record, as the bytes of an image file. Bitmaps are stored
 * as the file that was inserted, behind a checksum or two; drawings (EMF, WMF,
 * PICT) are stored deflated behind a header that says how.
 */
function decodeBlip(stream: Records, r: Rec): Uint8Array | undefined {
  // One checksum identifies the picture; a second is present when the instance number is odd.
  const checksums = r.instance & 1 ? 32 : 16;
  if (r.type >= 0xf01a && r.type <= 0xf01c) {
    const saved = stream.u32(r, checksums + 28);
    const body = stream.bytes.subarray(
      Math.min(r.end, r.start + checksums + 34),
      Math.min(r.end, r.start + checksums + 34 + saved),
    );
    if (stream.u8(r, checksums + 32) !== 0) return body;
    try {
      return inflateSync(body, { maxOutputLength: MAX_METAFILE });
    } catch {
      return undefined;
    }
  }
  const body = stream.bytes.subarray(Math.min(r.end, r.start + checksums + 1), r.end);
  return r.type === 0xf01f ? dibToBmp(body) : body;
}

/**
 * The document's picture store: a numbered list of entries, each saying where in
 * the "Pictures" stream its picture is. Shapes refer to pictures by number, so a
 * logo on forty slides is stored, and decoded here, once.
 */
function pictureStore(doc: Records, document: Rec, stream: Records | undefined) {
  const store = doc.kid(doc.kid(doc.kid(document, T.DrawingGroup), T.DggContainer), T.BStoreContainer);
  const entries = doc.kids(store);
  const decoded = new Map<number, Uint8Array | undefined>();
  const blip = (r: Rec | undefined) => (r && r.type >= T.BlipFirst && r.type <= T.BlipLast ? r : undefined);
  return (index: number): Uint8Array | undefined => {
    if (decoded.has(index)) return decoded.get(index);
    const entry = entries[index - 1];
    let bytes: Uint8Array | undefined;
    const bare = blip(entry);
    if (bare) bytes = decodeBlip(doc, bare);
    else if (entry?.type === T.BlipStoreEntry) {
      // The entry either carries the picture after its name or gives its offset in the pictures stream.
      const embedded = blip(doc.at(entry.start + 36 + doc.u8(entry, 33), entry.end));
      const delayed = blip(stream?.at(doc.u32(entry, 28)));
      bytes = embedded ? decodeBlip(doc, embedded) : stream && delayed ? decodeBlip(stream, delayed) : undefined;
    }
    decoded.set(index, bytes);
    return bytes;
  };
}

// ---------------------------------------------------------------------------
// The presentation
// ---------------------------------------------------------------------------

interface SlideEntry {
  persistId: number;
  slideId: number;
  /** The slide's texts in the outline list, in the order shapes refer to them. */
  texts: TextBlock[];
}

/** A list of slides (or masters, or notes pages) in the document record: each entry is followed by its outline texts. */
function slideList(doc: Records, document: Rec, instance: number): SlideEntry[] {
  const list = doc.kids(document).find((k) => k.type === T.SlideListWithText && k.instance === instance);
  const entries: Array<SlideEntry & { recs: Rec[] }> = [];
  for (const r of doc.kids(list)) {
    if (r.type === T.SlidePersistAtom)
      entries.push({ persistId: doc.u32(r, 0), slideId: doc.u32(r, 12), texts: [], recs: [] });
    else entries[entries.length - 1]?.recs.push(r);
  }
  for (const e of entries) e.texts = readTexts(doc, e.recs);
  return entries;
}

export async function parsePpt(data: Uint8Array): Promise<ParsedFile> {
  const file = openCompound(data);
  const main = file.read('PowerPoint Document');
  if (!main) throw new Error(words.parse.pptNoBody);
  const doc = records(main);
  const live = liveRecords(doc, file.read('Current User'));
  const document = live.record(live.documentRef);
  if (document?.type !== T.Document) throw new Error(words.parse.pptNoBody);

  const warnings: string[] = [];
  const sink = new FigureSink();
  const lines: Line[] = [];
  const pictures = file.read('Pictures');
  const picture = pictureStore(doc, document, pictures && records(pictures));
  let lost = 0;

  const slides = slideList(doc, document, 0);
  const masters = new Map(slideList(doc, document, 1).map((m) => [m.slideId, m.persistId]));
  const notesPages = new Map(slideList(doc, document, 2).map((n) => [n.slideId, n]));
  // The document's first fact is the size of a slide, width then height.
  const size = doc.kid(document, T.DocumentAtom);
  const pageHeight = size ? doc.i32(size, 4) : 0;

  /**
   * Whether top-level body text is a list on slides of this master. Only the first
   * level is looked up: deeper levels are lists in every template seen, and reading
   * them means stepping over character formats that vary between versions.
   */
  const listByMaster = new Map<number, boolean>();
  const bodyIsList = (masterId: number, hops = 0): boolean => {
    const known = listByMaster.get(masterId);
    if (known !== undefined) return known;
    const master = live.record(masters.get(masterId) ?? -1);
    let answer = true;
    if (master?.type === T.MainMaster) {
      const style = doc.kids(master).find((k) => k.type === T.TxMasterStyleAtom && k.instance === BODY);
      // The style opens with the number of levels; the first level's paragraph format follows.
      answer = (style && bulletFlag(doc, style, 2)) ?? true;
    } else if (master?.type === T.Slide && hops < 2) {
      // A title master is a slide that follows a main master.
      const atom = doc.kid(master, T.SlideAtom);
      if (atom) answer = bodyIsList(doc.u32(atom, 12), hops + 1);
    }
    listByMaster.set(masterId, answer);
    return answer;
  };

  let titleHint: string | undefined;
  for (const [i, entry] of slides.entries()) {
    const page = i + 1;
    const slide = live.record(entry.persistId);
    const atom = slide?.type === T.Slide ? doc.kid(slide, T.SlideAtom) : undefined;
    const shapes = slide?.type === T.Slide ? drawingShapes(doc, slide, entry.texts) : [];
    if (slide?.type !== T.Slide) warnings.push(words.parse.slideUnreadable(page));

    const flat = allShapes(shapes);
    const isTitle = (t: TextBlock | undefined) =>
      !!t && (t.kind === TITLE || t.kind === CENTER_TITLE) && t.paragraphs.length > 0;
    const title = [...flat.map((s) => s.text), ...entry.texts].find(isTitle);
    const heading = title?.paragraphs.map((p) => p.text).join(' ');
    if (page === 1) titleHint = heading;
    lines.push({ text: heading ?? words.deck.slide(page), heading: 2, page });

    const listAtTop = atom ? bodyIsList(doc.u32(atom, 12)) : true;
    const written = new Set<TextBlock | undefined>([title]);
    const writeText = (text: TextBlock | undefined) => {
      // A text reached twice (a shape and the outline list both lead to it) is written once.
      if (!text || written.has(text)) return;
      written.add(text);
      const body = text.kind === BODY || text.kind === HALF_BODY || text.kind === QUARTER_BODY;
      for (const p of text.paragraphs) {
        const bullet = p.bullet ?? (body && (p.level > 0 || listAtTop));
        lines.push({ text: bullet ? bulletLine(p.text, p.level) : p.text, page });
      }
    };
    const write = async (group: Shape[]) => {
      for (const shape of inReadingOrder(group, pageHeight)) {
        if (shape.kids) {
          const rows = shape.table ? tableLines(shape.kids, page) : undefined;
          if (rows) lines.push(...rows);
          else await write(shape.kids);
          continue;
        }
        if (shape.picture) {
          const bytes = picture(shape.picture);
          const line = bytes ? await sink.add(bytes, { page, caption: realDescription(shape.description) }) : undefined;
          if (!bytes) lost++;
          if (line) lines.push(line);
        }
        if (!isFurniture(shape.placeholder)) writeText(shape.text);
      }
    };
    for (const shape of flat) if (isFurniture(shape.placeholder)) written.add(shape.text);
    await write(shapes);
    // Outline text that no shape claimed is still text of the slide.
    for (const text of entry.texts) writeText(text);

    const notesEntry = atom ? notesPages.get(doc.u32(atom, 16)) : undefined;
    const notes = notesEntry ? live.record(notesEntry.persistId) : undefined;
    if (notes?.type === T.Notes) {
      // The notes page also shows the slide in miniature and its number; only what the speaker wrote is kept.
      for (const shape of allShapes(drawingShapes(doc, notes, notesEntry!.texts))) {
        if (isFurniture(shape.placeholder)) continue;
        for (const p of shape.text?.paragraphs ?? []) lines.push({ text: `${words.deck.notes} ${p.text}`, page });
      }
    }
  }

  if (lost) warnings.push(words.parse.picturesLost(lost));
  warnings.push(...sink.warnings());
  if (!slides.length) warnings.push(words.parse.pptNoSlides);
  return { format: 'ppt', pageCount: slides.length, lines, titleHint, warnings, media: sink.media };
}
