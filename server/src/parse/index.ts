import { words } from '../content/index.ts';
import { ownPictures, PICTURE_DIGITS } from './cell-pictures.ts';
import { looksBinary } from './encoding.ts';
import { dropRepeatedFigures, sniffImage } from './figures.ts';
import { openCompound } from './ole.ts';
import { isPptx } from './pptx.ts';
import { type FileFormat, formatSpec, type ParseOptions } from './registry.ts';
import { type ParsedFile, UnsupportedFormat } from './types.ts';
import { openZip } from './zip.ts';

export type { FileFormat } from './registry.ts';

/** The streams of an OLE2 container, or none when its directory cannot be read. */
function compoundStreams(data: Uint8Array): string[] {
  try {
    return openCompound(data).names();
  } catch {
    return [];
  }
}

const startsWith = (b: Uint8Array, sig: number[] | string, at = 0) => {
  const bytes = typeof sig === 'string' ? [...Buffer.from(sig, 'latin1')] : sig;
  return b.length >= at + bytes.length && bytes.every((x, i) => b[at + i] === x);
};

/** Archives other than ZIP, by signature: refused with their name, so the person knows what to do. */
const OTHER_ARCHIVES: Array<[string, (b: Uint8Array) => boolean]> = [
  ['7z', (b) => startsWith(b, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])],
  ['RAR', (b) => startsWith(b, 'Rar!\x1a\x07')],
  ['ALZ', (b) => startsWith(b, 'ALZ\x01')],
  ['EGG', (b) => startsWith(b, 'EGGA')],
  ['GZIP', (b) => startsWith(b, [0x1f, 0x8b])],
  ['BZIP2', (b) => startsWith(b, 'BZh')],
  ['XZ', (b) => startsWith(b, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])],
  ['CAB', (b) => startsWith(b, 'MSCF')],
  ['TAR', (b) => startsWith(b, 'ustar', 257)],
];

/** Which ZIP-based format this is, by the parts in it. */
function zipFormat(b: Uint8Array, ext: string): FileFormat {
  if (isPptx(b)) return 'pptx';
  let names: string[] = [];
  let read: (name: string) => string = () => '';
  try {
    // Only small parts are read here; the budget keeps a bomb from going off during detection.
    const zip = openZip(b, { maxTotal: 1 << 20 });
    names = zip.names();
    read = (name) => {
      try {
        return Buffer.from(zip.read(name) ?? []).toString('latin1');
      } catch {
        return '';
      }
    };
  } catch {
    /* the directory cannot be read: the first bytes are all there is to go by */
  }
  const lower = new Set(names.map((n) => n.toLowerCase()));
  const mime = lower.has('mimetype') ? read('mimetype').trim() : '';
  if (
    mime === 'application/hwp+zip' ||
    lower.has('contents/content.hpf') ||
    [...lower].some((n) => n.startsWith('contents/section'))
  )
    return 'hwpx';
  if (mime.startsWith('application/vnd.oasis.opendocument.text')) return 'odt';
  if (mime.startsWith('application/vnd.oasis.opendocument.spreadsheet')) return 'ods';
  if (mime.startsWith('application/vnd.oasis.opendocument.presentation')) return 'odp';
  if (mime === 'application/epub+zip') return 'epub';
  const types = lower.has('[content_types].xml') ? read('[Content_Types].xml') : '';
  if (lower.has('word/document.xml') || types.includes('wordprocessingml.document')) return 'docx';
  // Binary workbooks (XLSB) and Apple's packages (Keynote, Pages, Numbers) have no reader here that was verified.
  if (lower.has('xl/workbook.bin')) throw new UnsupportedFormat('format', words.parse.unsupported(ext || 'xlsb'));
  if (lower.has('xl/workbook.xml') || types.includes('spreadsheetml.')) return 'xlsx';
  if (
    lower.has('index/document.iwa') ||
    lower.has('index.zip') ||
    lower.has('index.apxl') ||
    lower.has('index.apxl.gz')
  )
    throw new UnsupportedFormat('format', words.parse.unsupported(ext));
  if (!names.length) {
    if (ext === 'hwpx') return 'hwpx';
    if (ext === 'docx') return 'docx';
    const head = Buffer.from(b.subarray(0, Math.min(b.length, 4096))).toString('latin1');
    if (head.includes('mimetypeapplication/hwp+zip') || head.includes('Contents/')) return 'hwpx';
    if (head.includes('[Content_Types].xml') || head.includes('word/')) return 'docx';
    throw new UnsupportedFormat('archive', words.parse.zipNotDocument);
  }
  return 'zip';
}

const TEXT_BY_EXT: Record<string, FileFormat> = {
  md: 'md',
  markdown: 'md',
  txt: 'txt',
  text: 'txt',
  csv: 'csv',
  tsv: 'tsv',
  tab: 'tsv',
  html: 'html',
  htm: 'html',
  xhtml: 'html',
  shtml: 'html',
  mht: 'mht',
  mhtml: 'mht',
  eml: 'eml',
};

/** An XML document whose root is HWPML: the declaration and a DOCTYPE with entities come first. */
function isHwpml(b: Uint8Array): boolean {
  const head = Buffer.from(b.subarray(0, 4096)).toString('utf8').replace(/^﻿/, '');
  return /^\s*</.test(head) && /<HWPML[\s>]/.test(head);
}

/**
 * Decide the format from the bytes first and the file name second: files on shared
 * drives are often misnamed, and the extension is user-controlled input. Text formats
 * have no signature, so for them the name decides, and binary content is refused.
 * Every format returned has an entry in registry.ts.
 */
export function detectFormat(data: Uint8Array, filename: string): FileFormat {
  const name = filename.normalize('NFC');
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const b = data;
  // A PDF may carry a few bytes of junk before its header; readers allow the first kilobyte.
  if (
    startsWith(b, '%PDF') ||
    (b.length > 1024 && Buffer.from(b.subarray(0, 1024)).toString('latin1').includes('%PDF-'))
  )
    return 'pdf';
  if (startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) || startsWith(b, [0xd0, 0xcf, 0x11, 0xe0])) {
    // Every binary office format uses this container; the streams in it say which one it is.
    const streams = compoundStreams(b);
    const has = (s: string) => streams.includes(s);
    if (has('PowerPoint Document')) return 'ppt';
    // A password-protected DOCX, PPTX or XLSX is not a ZIP any more but a container around the encrypted package.
    if (has('EncryptedPackage')) throw new UnsupportedFormat('encrypted', words.parse.officeEncrypted);
    if (has('WordDocument')) return 'doc';
    if (has('Workbook') || has('Book')) return 'xls';
    if (has('FileHeader') || ext === 'hwp' || ext === '') return 'hwp';
    // Only when the container itself cannot be read is the name all there is to go by.
    if (!streams.length && (ext === 'ppt' || ext === 'pps' || ext === 'pot')) return 'ppt';
    if (!streams.length && (ext === 'doc' || ext === 'dot')) return 'doc';
    if (!streams.length && (ext === 'xls' || ext === 'xlt')) return 'xls';
    throw new UnsupportedFormat('legacyOffice', words.parse.legacyOffice(ext));
  }
  // HWP 3.0 and older (한글 97): not a container, a signature of its own.
  if (startsWith(b, 'HWP Document File')) return 'hwp3';
  // HWPML, 한글's XML form, which 국가법령정보센터 and others hand out named .hwp: the HWP reader opens it.
  if (isHwpml(b)) return 'hwp';
  if (startsWith(b, '{\\rtf')) return 'rtf';
  if (
    startsWith(b, [0x50, 0x4b, 0x03, 0x04]) ||
    startsWith(b, [0x50, 0x4b, 0x05, 0x06]) ||
    startsWith(b, [0x50, 0x4b, 0x07, 0x08])
  )
    return zipFormat(b, ext);
  for (const [kind, test] of OTHER_ARCHIVES)
    if (test(b)) throw new UnsupportedFormat('archive', words.parse.archiveKind(kind));
  const image = sniffImage(b);
  if (image === 'png' || image === 'jpeg' || image === 'webp' || image === 'gif' || image === 'bmp') return 'image';
  if (image === 'tiff') return 'tiff';
  const text = TEXT_BY_EXT[ext];
  if (text) {
    if (looksBinary(b)) throw new UnsupportedFormat('notText', words.parse.notText);
    return text;
  }
  // Without a name that says, a page or a mail is known by how it begins.
  if (!ext && !looksBinary(b)) {
    const head = Buffer.from(b.subarray(0, 2048))
      .toString('latin1')
      .replace(/^﻿|^\xef\xbb\xbf/, '');
    if (/^\s*(?:<!doctype html|<html[\s>])/i.test(head)) return 'html';
    if (
      /^(?:(?:Return-Path|Received|From|To|Subject|Date|Message-ID|MIME-Version|Delivered-To|X-[\w-]+):[^\n]*\r?\n)+/i.test(
        head,
      ) &&
      /^Subject:/im.test(head) &&
      /^From:/im.test(head)
    )
      return 'eml';
  }
  throw new UnsupportedFormat('format', words.parse.unsupported(ext));
}

/**
 * Text as it can be kept and read: without the characters a database text cannot hold (U+0000) or that
 * show as nothing (the other control codes, but for tabs and line breaks), and with a half of a surrogate
 * pair that lost its other half replaced. Files put such things in their text (a PDF whose font maps a
 * glyph to NUL, a cell pasted from a terminal), and one of them made the whole file unreadable: the
 * database refused the passage, and with it the document.
 */
export const storable = (text: string): string =>
  text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');

/** Every text in what a parser returns, made storable, wherever it stands (a line, a caption, a header taken out as furniture); the pictures' bytes are left as they are. */
function storableAll<T>(value: T): T {
  if (typeof value === 'string') return storable(value) as T;
  if (Array.isArray(value)) return value.map(storableAll) as T;
  if (value === null || typeof value !== 'object' || value instanceof Map || ArrayBuffer.isView(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, storableAll(v)])) as T;
}

/**
 * A word set with its letters spread across a line or a table's cell, as a title or a column's head is set to fill its
 * width ("목      차", "검 사 항 목", "당 직 근 무 일 지"): the word, its letters together, so that it is found and read as the
 * word it is. Only a line or a cell that is such a word and nothing else, three syllables or more apart, or two set
 * wide apart: in a line of a form's fields, "년 월 일" are three fields and stay so. Pure.
 */
const SPREAD = /^\p{Script=Hangul}(?:\s+\p{Script=Hangul}){2,}$|^\p{Script=Hangul}\s{2,}\p{Script=Hangul}$/u;
export const unspread = (text: string): string => (SPREAD.test(text.trim()) ? text.replace(/\s+/g, '') : text);
/** A table row's cells, each made whole as `unspread` makes a line (parse/table.ts, rowLine). Pure. */
const unspreadRow = (row: string): string =>
  /^\| .* \|$/.test(row) ? `| ${row.slice(2, -2).split(' | ').map(unspread).join(' | ')} |` : unspread(row);

export async function parseFile(data: Uint8Array, format: FileFormat, opts: ParseOptions = {}): Promise<ParsedFile> {
  const spec = formatSpec(format);
  if (!spec) throw new UnsupportedFormat('format', words.parse.unsupported(format));
  const parsed = storableAll(await spec.parse(data, opts));
  const held = new Set([...(parsed.media?.keys() ?? [])].map((hash) => hash.slice(0, PICTURE_DIGITS)));
  const lines = parsed.lines.map((l) => {
    const text = l.text.includes('{{') ? ownPictures(l.text, held) : l.text;
    const whole = l.table ? unspreadRow(text) : unspread(text);
    return whole === l.text ? l : { ...l, text: whole };
  });
  return { ...parsed, lines: dropRepeatedFigures(lines, parsed.pageCount) };
}

export type { ParsedFile } from './types.ts';
