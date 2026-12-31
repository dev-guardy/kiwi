import { words } from '../content/index.ts';
import { ownPictures, PICTURE_DIGITS } from './cell-pictures.ts';
import { decodeText, looksBinary } from './encoding.ts';
import { dropRepeatedFigures, sniffImage } from './figures.ts';
import { openCompound } from './ole.ts';
import { isPptx } from './pptx.ts';
import { readPrivate } from './private-use.ts';
import { sniffRecording } from './recording.ts';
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
  ['BZIP2', (b) => startsWith(b, 'BZh')],
  ['XZ', (b) => startsWith(b, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])],
  ['CAB', (b) => startsWith(b, 'MSCF')],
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
  if (mime.startsWith('application/vnd.oasis.opendocument.graphics')) return 'odg';
  if (mime === 'application/epub+zip') return 'epub';
  const types = lower.has('[content_types].xml') ? read('[Content_Types].xml') : '';
  if (lower.has('word/document.xml') || types.includes('wordprocessingml.document')) return 'docx';
  if (lower.has('visio/document.xml')) return 'visio';
  if (lower.has('xl/workbook.bin')) return 'xlsb';
  if (lower.has('xl/workbook.xml') || types.includes('spreadsheetml.')) return 'xlsx';
  // Apple's packages do not say which program wrote them, but by their name.
  if (
    ['index/document.iwa', 'index.zip', 'index.apxl', 'index.apxl.gz', 'index.xml', 'index.xml.gz'].some((n) =>
      lower.has(n),
    )
  ) {
    if (ext === 'key' || [...lower].some((n) => n.startsWith('index.apxl') || n.startsWith('index/slide')))
      return 'key';
    if (ext === 'pages') return 'pages';
    // Numbers: LibreOffice gets the figures of its tables wrong, which is worse than not reading them.
    if (ext === 'numbers') throw new UnsupportedFormat('format', words.parse.saveAs(ext, 'xlsx'));
    if (lower.has('index/document.iwa')) throw new UnsupportedFormat('format', words.parse.unsupported(ext));
  }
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
  vtt: 'captions',
  srt: 'captions',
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
  json: 'json',
  jsonl: 'json',
  ndjson: 'json',
  geojson: 'json',
  xml: 'xml',
  rss: 'xml',
  atom: 'xml',
  rst: 'rst',
  rest: 'rst',
  adoc: 'adoc',
  asciidoc: 'adoc',
  org: 'org',
  tex: 'tex',
  ltx: 'tex',
  ics: 'ics',
  ical: 'ics',
  vcf: 'vcf',
  vcard: 'vcf',
  ipynb: 'ipynb',
  log: 'txt',
  yaml: 'settings',
  yml: 'settings',
  toml: 'settings',
  ini: 'settings',
  cfg: 'settings',
  conf: 'settings',
};

/** Names of files that hold only sound, in containers that may hold a video as well. */
const SOUND_NAME = /^(?:m4a|m4b|weba|oga|opus|mp3|aac|amr)$/;

/** Names of office files, under which programs hand out a web page, a saved page or lines of text. */
const OFFICE_NAME = /^(?:xls[xmb]?|xlt|doc[xm]?|dot|ppt[xm]?|rtf|hwpx?)$/;

const MAIL_HEAD =
  /^(?:(?:Return-Path|Received|From|To|Subject|Date|Message-ID|MIME-Version|Delivered-To|Content-[\w-]+|X-[\w-]+):[^\n]*\r?\n(?:[ \t][^\n]*\r?\n)*)+/i;

/**
 * What a text is, by how it begins, whatever it is called: a report "saved as Excel" is as often as not a web page with
 * a table in it, or lines with tabs, under the name of a workbook.
 */
function textKind(b: Uint8Array, ext: string): FileFormat | undefined {
  const utf16 = (b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff);
  const head = (utf16 ? decodeText(b.subarray(0, 8192)) : Buffer.from(b.subarray(0, 4096)).toString('latin1')).replace(
    /^(?:\ufeff|\xef\xbb\xbf)/,
    '',
  );
  const mail = MAIL_HEAD.exec(head)?.[0];
  if (mail && /^MIME-Version:/im.test(mail) && /^Content-Type:\s*multipart\/related/im.test(mail)) return 'mht';
  if (mail && /^Subject:/im.test(mail) && /^From:/im.test(mail)) return 'eml';
  if (
    /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<(?:!doctype html|html|head|meta|body|style|table|div)[\s>]/i.test(
      head,
    )
  )
    return 'html';
  if (/^\s*<\?xml|^\s*<[\w-]+:?[\w-]*[\s>]/.test(head)) {
    // Office 2003 wrote its documents as XML; LibreOffice opens them as it opens the older files.
    if (/progid="Excel\.Sheet"|<(?:\w+:)?Workbook[^>]*office:spreadsheet/i.test(head)) return 'xls';
    if (/progid="Word\.Document"|<w:wordDocument/i.test(head)) return 'doc';
    return 'xml';
  }
  if (/^xl/.test(ext)) {
    const [line = ''] = head.split(/\r?\n/);
    return line.includes('\t') ? 'tsv' : line.includes(',') ? 'csv' : 'txt';
  }
  return ext && ext !== 'doc' && ext !== 'dot'
    ? undefined
    : /^\s*[[{]/.test(head) && /[\]}]\s*$/.test(Buffer.from(b.subarray(-64)).toString('latin1'))
      ? 'json'
      : 'txt';
}

/** A mailbox: "From " and who sent it and when, and the headers of the mail under it. */
const isMailbox = (b: Uint8Array): boolean =>
  startsWith(b, 'From ') &&
  /^From [^\r\n]*\d{4}[^\r\n]*\r?\n[\w-]+:/.test(Buffer.from(b.subarray(0, 2048)).toString('latin1'));

/** A message saved with the line its mailbox begins it with, and nothing after it: a mail, as its name says. */
const isOneMail = (b: Uint8Array): boolean =>
  !/\n\r?\nFrom [^\r\n]*\d{4}[^\r\n]*\r?\n[\w-]+:/.test(Buffer.from(b).toString('latin1'));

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
    if (has('__properties_version1.0')) return 'msg';
    // A password-protected DOCX, PPTX or XLSX is not a ZIP any more but a container around the encrypted package.
    if (has('EncryptedPackage')) throw new UnsupportedFormat('encrypted', words.parse.officeEncrypted);
    if (has('WordDocument')) return 'doc';
    if (has('Workbook') || has('Book')) return 'xls';
    if (has('VisioDocument')) return 'vsd';
    // Microsoft Works keeps its writing in a stream of its own, which LibreOffice reads.
    if (ext === 'wps' && (has('CONTENTS') || has('MN0'))) return 'doc';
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
  if (startsWith(b, [0x1f, 0x8b]) || startsWith(b, 'ustar', 257)) return 'tar';
  if (isMailbox(b)) return ext === 'eml' && isOneMail(b) ? 'eml' : 'mbox';
  const image = sniffImage(b);
  if (image === 'png' || image === 'jpeg' || image === 'webp' || image === 'gif' || image === 'bmp' || image === 'avif')
    return 'image';
  if (image === 'heif') return 'heic';
  // A recording by how it begins; a name of a text says what it is before two bytes that look like sound do.
  const recorded = TEXT_BY_EXT[ext] ? undefined : sniffRecording(b);
  if (recorded) return recorded.video && !SOUND_NAME.test(ext) ? 'video' : 'audio';
  if (image === 'tiff') return 'tiff';
  // A drawing in a page or in a text is part of it; one that is the whole file is a picture.
  if (image === 'svg' && (ext === 'svg' || !TEXT_BY_EXT[ext] || ext === 'xml')) return 'image';
  const text = TEXT_BY_EXT[ext];
  if (text) {
    if (looksBinary(b)) throw new UnsupportedFormat('notText', words.parse.notText);
    return text === 'xml' ? (textKind(b, ext) ?? text) : text;
  }
  // A name that says nothing of it, or that says an office file it is not: it is what it begins as.
  if ((!ext || OFFICE_NAME.test(ext)) && !looksBinary(b)) {
    const kind = textKind(b, ext);
    if (kind) return kind;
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
  await readPrivate(parsed.lines);
  const held = new Set([...(parsed.media?.keys() ?? [])].map((hash) => hash.slice(0, PICTURE_DIGITS)));
  const own = (text: string) => (text.includes('{{') ? ownPictures(text, held) : text);
  const lines = parsed.lines.map((l) => {
    const text = own(l.text);
    const whole = l.table ? unspreadRow(text) : unspread(text);
    return whole === l.text ? l : { ...l, text: whole };
  });
  // The rows of a long sheet kept to be found are read by the same rules.
  const records = parsed.records?.map((r) => ({
    ...r,
    head: r.head.map((h) => unspreadRow(own(h))),
    rows: r.rows.map((row) => ({ ...row, text: unspreadRow(own(row.text)) })),
  }));
  return { ...parsed, lines: dropRepeatedFigures(lines, parsed.pageCount), ...(records ? { records } : {}) };
}

export type { ParsedFile } from './types.ts';
