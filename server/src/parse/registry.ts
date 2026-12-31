/**
 * Every format this server takes in, in one place: what it is called, the names it
 * comes under, what reading it gives, and the function that reads it.
 *
 * Detection (index.ts) only ever returns a format listed here, and every entry has a
 * reader, so nothing can be accepted that nothing reads. The upload form's list of
 * accepted files (GET /api/formats), the watched folder's filter and
 * docs/FORMATS.md are all made from this list.
 *
 * To add a format: add its id to FileFormat, an entry here, its detection in
 * index.ts (by bytes when the format has a signature, by name only when it is text),
 * a fixture and tests in test/formats.test.ts, and a row in docs/FORMATS.md.
 */

import { words } from '../content/index.ts';
import { parseCaptions, saidAloud } from './captions.ts';
import { parseCalendar, parseContacts } from './cards.ts';
import { parseJson, parseXmlData } from './data.ts';
import { parseDocx } from './docx.ts';
import { parseOdg } from './drawing.ts';
import { parseEpub } from './epub.ts';
import { FigureSink, sniffImage } from './figures.ts';
import { heifEnabled, heifToJpeg } from './heif.ts';
import { parseHtml } from './html.ts';
import { parseHwp } from './hwp.ts';
import { parseTex } from './latex.ts';
import type { PdfLayout } from './layout.ts';
import { parseMail } from './mail.ts';
import { parseMarkdown } from './markdown.ts';
import { parseAdoc, parseNotebook, parseOrg, parseRst } from './markup.ts';
import { type ConvertTarget, officeConvert, officeEnabled, withSlideLooks } from './office.ts';
import { parsePdf } from './pdf.ts';
import { parsePpt } from './ppt.ts';
import { parsePptx } from './pptx.ts';
import { parseSettings } from './settings.ts';
import { parseCsv, parseWorkbook } from './sheet.ts';
import { parsePlain } from './text.ts';
import { type Transcript, transcribeEnabled } from './transcribe.ts';
import { type ParsedFile, ParseFailure, UnsupportedFormat } from './types.ts';
import { parseVisio } from './visio.ts';
import { openZip } from './zip.ts';

export type FileFormat =
  | 'pdf'
  | 'hwp'
  | 'hwpx'
  | 'hwp3'
  | 'docx'
  | 'doc'
  | 'odt'
  | 'pages'
  | 'rtf'
  | 'pptx'
  | 'ppt'
  | 'odp'
  | 'key'
  | 'xlsx'
  | 'xls'
  | 'ods'
  | 'xlsb'
  | 'csv'
  | 'tsv'
  | 'json'
  | 'xml'
  | 'html'
  | 'mht'
  | 'eml'
  | 'msg'
  | 'epub'
  | 'md'
  | 'rst'
  | 'adoc'
  | 'org'
  | 'tex'
  | 'ics'
  | 'vcf'
  | 'ipynb'
  | 'txt'
  | 'settings'
  | 'captions'
  | 'audio'
  | 'video'
  | 'visio'
  | 'vsd'
  | 'odg'
  | 'image'
  | 'heic'
  | 'tiff'
  | 'zip'
  | 'tar'
  | 'mbox';

export interface FormatSpec {
  id: FileFormat;
  /** File name extensions, lower case, without the dot; the first is the usual one. */
  extensions: string[];
  /** Media types, for the upload form. */
  mime: string[];
  /** What reading it gives. `pages`: what its numbered places are, when it has any. */
  reads: { text: boolean; tables: boolean; pages?: 'pages' | 'slides' | 'sheets'; figures: boolean };
  /** Read after LibreOffice converts it to this format; without a converter it is accepted and reported as unsupported. */
  converter?: ConvertTarget;
  /** Read with a program other than LibreOffice, and whether it is here; without it the same is reported. */
  program?: () => boolean;
  /** Read by a transcription service from what is said in it, and by nothing else; without one the same is reported. */
  transcribed?: true;
  /** Not read as one document: unpacked into uploads of its own (ingest/upload.ts). A mail is both. */
  container?: 'archive' | 'attachments';
  parse: (data: Uint8Array, opts?: ParseOptions) => Promise<ParsedFile>;
}

/** What a reading is given besides the bytes, asked for outside the reading process (parse/isolate.ts). */
export interface ParseOptions {
  /** PDF: where a layout model found the tables of the pages (parse/layout.ts). */
  layout?: PdfLayout;
  /** A recording: what the transcription service heard in it (parse/transcribe.ts). */
  transcript?: Transcript;
}

/** Read the file after LibreOffice has converted it, and say so. `ext` is the name LibreOffice knows the format by, when it is not the id. */
const converted =
  (from: FileFormat, to: ConvertTarget, read: (bytes: Uint8Array) => Promise<ParsedFile>, ext: string = from) =>
  async (data: Uint8Array) => {
    const bytes = await officeConvert(data, ext, to);
    const parsed = await read(bytes);
    return { ...parsed, stats: { ...parsed.stats, convertedTo: to } };
  };

/** A recording as what is said in it, with where nothing was heard because the service failed. */
function recording(format: 'audio' | 'video', transcript: Transcript | undefined): ParsedFile {
  if (!transcript) throw new ParseFailure('unsupported', 'transcription_missing', words.parse.transcriptionMissing);
  const unheard = transcript.unheard.reduce((sum, p) => sum + Math.max(1, p.to - p.from), 0);
  return {
    format,
    lines: saidAloud(transcript.said).map((l) => ({ ...l, quality: ['from_recording'] })),
    warnings: unheard ? [words.parse.recordingUnheard(Math.ceil(unheard / 60))] : [],
    stats: unheard ? { secondsUnheard: Math.round(unheard) } : {},
  };
}

/** A TIFF is a scanner's or a fax's picture of pages: each page is read as a scanned page, whatever LibreOffice made of its size. */
const scannedPages = async (pdf: Uint8Array): Promise<ParsedFile> => {
  const parsed = await parsePdf(pdf);
  return {
    ...parsed,
    format: 'tiff',
    lines: parsed.lines
      .filter((l) => l.figure)
      .map((l) => ({ ...l, text: '', figure: { ...l.figure!, scan: true, caption: undefined } })),
    warnings: parsed.warnings.filter((w) => w !== words.parse.pdfNoText),
  };
};

/**
 * A document of Apple's Pages or Keynote. LibreOffice opens most of them; for one it does not, there is the picture of
 * its pages the program saves in the file for others to look at, where it was told to.
 */
const iwork =
  (from: FileFormat, to: ConvertTarget, read: (bytes: Uint8Array) => Promise<ParsedFile>) =>
  async (data: Uint8Array): Promise<ParsedFile> => {
    try {
      return await converted(from, to, read)(data);
    } catch (e) {
      const preview = openZip(data).read('QuickLook/Preview.pdf');
      if (!preview) throw e;
      return { ...(await parsePdf(preview)), format: from };
    }
  };

const deck = async (bytes: Uint8Array) => withSlideLooks(await parsePptx(bytes), bytes, 'pptx');
const sheet = (bytes: Uint8Array) => parseWorkbook(bytes);

/** A picture uploaded on its own: a photographed notice, a scanned page, a diagram. It is read like a scanned page. */
async function parseImage(data: Uint8Array): Promise<ParsedFile> {
  const sink = new FigureSink();
  const line = await sink.add(data, { page: 1, scan: true, force: true });
  if (!line) throw new UnsupportedFormat('image', words.parse.imageUnreadable);
  return { format: 'image', pageCount: 1, lines: [line], warnings: sink.warnings(), media: sink.media };
}

/** Archives are unpacked where they are taken in (ingest/upload.ts), and never read as one document. */
const unpacked = async (): Promise<ParsedFile> => {
  throw new UnsupportedFormat('archive', words.parse.zipNotDocument);
};

const all = { text: true, tables: true, figures: true } as const;

export const FORMATS: readonly FormatSpec[] = [
  {
    id: 'pdf',
    extensions: ['pdf'],
    mime: ['application/pdf'],
    reads: { ...all, pages: 'pages' },
    parse: (d, o) => parsePdf(d, o?.layout ? { layout: o.layout } : {}),
  },
  {
    id: 'hwp',
    // .hml is HWPML, the XML form; the same reader opens it.
    extensions: ['hwp', 'hml'],
    mime: ['application/x-hwp', 'application/haansofthwp', 'application/x-hwpml'],
    reads: { ...all, pages: 'pages' },
    parse: (d) => parseHwp(d, 'hwp'),
  },
  {
    id: 'hwpx',
    extensions: ['hwpx'],
    mime: ['application/hwp+zip', 'application/haansofthwpx'],
    reads: { ...all, pages: 'pages' },
    parse: (d) => parseHwp(d, 'hwpx'),
  },
  {
    id: 'hwp3',
    extensions: ['hwp'],
    mime: ['application/x-hwp'],
    reads: all,
    // Read by the engine that reads HWP 5 (parse/hwp.ts); LibreOffice, where there is one, reads what it cannot.
    parse: async (data) => {
      let read: ParsedFile | undefined;
      try {
        read = { ...(await parseHwp(data, 'hwp')), format: 'hwp3' };
      } catch (e) {
        if (e instanceof ParseFailure && e.status === 'encrypted') throw e;
      }
      if (read?.lines.length) return read;
      try {
        return await converted('hwp3', 'docx', parseDocx, 'hwp')(data);
      } catch (e) {
        if (read) return read;
        throw e;
      }
    },
  },
  {
    id: 'docx',
    extensions: ['docx', 'docm', 'dotx', 'dotm'],
    mime: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    reads: all,
    parse: parseDocx,
  },
  {
    id: 'doc',
    // .wps: WPS Writer keeps the same container, and Microsoft Works one LibreOffice reads.
    extensions: ['doc', 'dot', 'wps'],
    mime: ['application/msword'],
    reads: all,
    converter: 'docx',
    parse: converted('doc', 'docx', parseDocx),
  },
  {
    id: 'odt',
    extensions: ['odt', 'ott'],
    mime: ['application/vnd.oasis.opendocument.text'],
    reads: all,
    converter: 'docx',
    parse: converted('odt', 'docx', parseDocx),
  },
  {
    id: 'pages',
    extensions: ['pages'],
    mime: ['application/vnd.apple.pages'],
    reads: all,
    converter: 'docx',
    parse: iwork('pages', 'docx', parseDocx),
  },
  {
    id: 'rtf',
    extensions: ['rtf'],
    mime: ['application/rtf', 'text/rtf'],
    reads: all,
    converter: 'docx',
    parse: converted('rtf', 'docx', parseDocx),
  },
  {
    id: 'pptx',
    extensions: ['pptx', 'pptm', 'ppsx', 'potx'],
    mime: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    reads: { ...all, pages: 'slides' },
    parse: async (d) => withSlideLooks(await parsePptx(d), d, 'pptx'),
  },
  {
    id: 'ppt',
    extensions: ['ppt', 'pps', 'pot'],
    mime: ['application/vnd.ms-powerpoint'],
    reads: { ...all, pages: 'slides' },
    parse: async (d) => withSlideLooks(await parsePpt(d), d, 'ppt'),
  },
  {
    id: 'odp',
    extensions: ['odp', 'otp'],
    mime: ['application/vnd.oasis.opendocument.presentation'],
    reads: { ...all, pages: 'slides' },
    converter: 'pptx',
    parse: converted('odp', 'pptx', deck),
  },
  {
    id: 'key',
    extensions: ['key'],
    mime: ['application/vnd.apple.keynote'],
    reads: { ...all, pages: 'slides' },
    converter: 'pptx',
    parse: iwork('key', 'pptx', deck),
  },
  {
    id: 'xlsx',
    extensions: ['xlsx', 'xlsm', 'xltx', 'xltm'],
    mime: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    reads: { text: true, tables: true, pages: 'sheets', figures: false },
    parse: sheet,
  },
  {
    id: 'xls',
    extensions: ['xls', 'xlt'],
    mime: ['application/vnd.ms-excel'],
    reads: { text: true, tables: true, pages: 'sheets', figures: false },
    converter: 'xlsx',
    parse: converted('xls', 'xlsx', sheet),
  },
  {
    id: 'ods',
    extensions: ['ods', 'ots'],
    mime: ['application/vnd.oasis.opendocument.spreadsheet'],
    reads: { text: true, tables: true, pages: 'sheets', figures: false },
    converter: 'xlsx',
    parse: converted('ods', 'xlsx', sheet),
  },
  {
    id: 'xlsb',
    extensions: ['xlsb'],
    mime: ['application/vnd.ms-excel.sheet.binary.macroenabled.12'],
    reads: { text: true, tables: true, pages: 'sheets', figures: false },
    converter: 'xlsx',
    parse: converted('xlsb', 'xlsx', sheet),
  },
  {
    id: 'csv',
    extensions: ['csv'],
    mime: ['text/csv'],
    reads: { text: true, tables: true, figures: false },
    parse: async (d) => parseCsv(d, 'csv'),
  },
  {
    id: 'tsv',
    extensions: ['tsv', 'tab'],
    mime: ['text/tab-separated-values'],
    reads: { text: true, tables: true, figures: false },
    parse: async (d) => parseCsv(d, 'tsv'),
  },
  {
    id: 'json',
    extensions: ['json', 'jsonl', 'ndjson', 'geojson'],
    mime: ['application/json', 'application/x-ndjson'],
    reads: { text: true, tables: true, figures: false },
    parse: parseJson,
  },
  {
    id: 'xml',
    extensions: ['xml', 'rss', 'atom'],
    mime: ['application/xml', 'text/xml'],
    reads: { text: true, tables: true, figures: false },
    parse: parseXmlData,
  },
  {
    id: 'ics',
    extensions: ['ics', 'ical'],
    mime: ['text/calendar'],
    reads: { text: true, tables: true, figures: false },
    parse: parseCalendar,
  },
  {
    id: 'vcf',
    extensions: ['vcf', 'vcard'],
    mime: ['text/vcard'],
    reads: { text: true, tables: true, figures: false },
    parse: parseContacts,
  },
  {
    id: 'html',
    extensions: ['html', 'htm', 'xhtml', 'shtml'],
    mime: ['text/html', 'application/xhtml+xml'],
    reads: all,
    parse: parseHtml,
  },
  {
    id: 'mht',
    extensions: ['mht', 'mhtml'],
    mime: ['multipart/related', 'message/rfc822'],
    reads: all,
    parse: (d) => parseMail(d, 'mht'),
  },
  {
    id: 'eml',
    extensions: ['eml'],
    mime: ['message/rfc822'],
    reads: all,
    container: 'attachments',
    parse: (d) => parseMail(d, 'eml'),
  },
  {
    id: 'msg',
    extensions: ['msg'],
    mime: ['application/vnd.ms-outlook'],
    reads: all,
    container: 'attachments',
    parse: (d) => parseMail(d, 'msg'),
  },
  { id: 'epub', extensions: ['epub'], mime: ['application/epub+zip'], reads: all, parse: parseEpub },
  {
    id: 'md',
    extensions: ['md', 'markdown'],
    mime: ['text/markdown'],
    reads: all,
    parse: parseMarkdown,
  },
  {
    id: 'rst',
    extensions: ['rst', 'rest'],
    mime: ['text/x-rst'],
    reads: { text: true, tables: true, figures: false },
    parse: parseRst,
  },
  {
    id: 'adoc',
    extensions: ['adoc', 'asciidoc'],
    mime: ['text/asciidoc'],
    reads: { text: true, tables: true, figures: false },
    parse: parseAdoc,
  },
  {
    id: 'org',
    extensions: ['org'],
    mime: ['text/org'],
    reads: { text: true, tables: true, figures: false },
    parse: parseOrg,
  },
  {
    id: 'tex',
    extensions: ['tex', 'ltx'],
    mime: ['application/x-tex'],
    reads: all,
    parse: parseTex,
  },
  {
    id: 'ipynb',
    extensions: ['ipynb'],
    mime: ['application/x-ipynb+json'],
    reads: all,
    parse: parseNotebook,
  },
  {
    id: 'txt',
    // A log is read as the text it is.
    extensions: ['txt', 'text', 'log'],
    mime: ['text/plain'],
    reads: { text: true, tables: false, figures: false },
    parse: async (d) => parsePlain(d),
  },
  {
    id: 'settings',
    extensions: ['yaml', 'yml', 'toml', 'ini', 'cfg', 'conf'],
    mime: ['application/yaml', 'application/toml'],
    reads: { text: true, tables: false, figures: false },
    parse: async (d) => parseSettings(d),
  },
  {
    id: 'captions',
    extensions: ['vtt', 'srt'],
    mime: ['text/vtt', 'application/x-subrip'],
    reads: { text: true, tables: false, figures: false },
    parse: async (d) => parseCaptions(d),
  },
  {
    id: 'audio',
    extensions: ['m4a', 'mp3', 'wav', 'ogg', 'oga', 'opus', 'flac', 'aac', 'amr', 'm4b'],
    mime: ['audio/*'],
    reads: { text: true, tables: false, figures: false },
    transcribed: true,
    parse: async (_, opts) => recording('audio', opts?.transcript),
  },
  {
    id: 'video',
    extensions: ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', '3gp'],
    mime: ['video/*'],
    // What is said in it. What its picture shows is not read.
    reads: { text: true, tables: false, figures: false },
    transcribed: true,
    parse: async (_, opts) => recording('video', opts?.transcript),
  },
  {
    id: 'visio',
    extensions: ['vsdx', 'vsdm', 'vstx'],
    mime: ['application/vnd.ms-visio.drawing.main+xml', 'application/vnd.visio'],
    reads: { text: true, tables: false, pages: 'pages', figures: true },
    parse: parseVisio,
  },
  {
    id: 'vsd',
    extensions: ['vsd', 'vst'],
    mime: ['application/vnd.visio'],
    reads: { text: true, tables: false, pages: 'pages', figures: true },
    converter: 'odg',
    parse: converted('vsd', 'odg', (d) => parseOdg(d, 'vsd')),
  },
  {
    id: 'odg',
    extensions: ['odg', 'otg'],
    mime: ['application/vnd.oasis.opendocument.graphics'],
    reads: { ...all, pages: 'pages' },
    parse: (d) => parseOdg(d),
  },
  {
    id: 'image',
    extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'svg'],
    mime: ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif', 'image/svg+xml'],
    reads: { text: true, tables: true, pages: 'pages', figures: true },
    parse: parseImage,
  },
  {
    id: 'heic',
    extensions: ['heic', 'heif', 'hif'],
    mime: ['image/heic', 'image/heif'],
    reads: { text: true, tables: true, pages: 'pages', figures: true },
    program: heifEnabled,
    parse: async (d) => ({ ...(await parseImage(await heifToJpeg(d))), format: 'heic' }),
  },
  {
    id: 'tiff',
    extensions: ['tif', 'tiff'],
    mime: ['image/tiff'],
    reads: { text: true, tables: true, pages: 'pages', figures: true },
    converter: 'pdf',
    parse: converted('tiff', 'pdf', scannedPages, 'tif'),
  },
  {
    id: 'zip',
    extensions: ['zip'],
    mime: ['application/zip', 'application/x-zip-compressed'],
    reads: { text: false, tables: false, figures: false },
    container: 'archive',
    parse: unpacked,
  },
  {
    id: 'tar',
    extensions: ['tar', 'tgz', 'gz'],
    mime: ['application/x-tar', 'application/gzip'],
    reads: { text: false, tables: false, figures: false },
    container: 'archive',
    parse: unpacked,
  },
  {
    id: 'mbox',
    extensions: ['mbox'],
    mime: ['application/mbox'],
    reads: { text: false, tables: false, figures: false },
    container: 'archive',
    parse: unpacked,
  },
];

const byId = new Map(FORMATS.map((f) => [f.id, f]));

export const formatSpec = (id: string): FormatSpec | undefined => byId.get(id as FileFormat);

/** The media type a file's bytes were recognised as: the format's own, or for a picture the kind of picture. */
export function sniffedMime(data: Uint8Array, format: FileFormat): string {
  if (format === 'image') {
    const b = data;
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
    if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
    if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
    if (b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
    const kind = sniffImage(b);
    if (kind === 'avif') return 'image/avif';
    if (kind === 'svg') return 'image/svg+xml';
  }
  return formatSpec(format)?.mime[0] ?? 'application/octet-stream';
}

/** Every extension some format comes under. */
export const acceptedExtensions = (): string[] => [...new Set(FORMATS.flatMap((f) => f.extensions))].sort();

/** Whether a file name names a format taken in (a file without an extension may be an HWP file: its bytes decide). */
export function acceptedName(filename: string): boolean {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0) return true;
  return acceptedExtensions().includes(filename.slice(dot + 1).toLowerCase());
}

/** Whether this server can read a format now: one read through another program is accepted without it, and reported as unsupported until it is installed. */
export function readable(f: FormatSpec): boolean {
  if (f.converter) return officeEnabled();
  if (f.transcribed) return transcribeEnabled();
  return f.program?.() ?? true;
}

/** The list the upload form and the files page show: what is taken in, and whether this server can read it now. */
export function formatList() {
  return FORMATS.map((f) => ({
    id: f.id,
    extensions: f.extensions,
    mime: f.mime,
    reads: f.reads,
    converter: f.converter ?? (f.program ? 'jpeg' : null),
    transcribed: f.transcribed ?? false,
    container: f.container ?? null,
    available: readable(f),
  }));
}
