/** The formats this server reads (GET /api/formats), and how they are named to whoever chooses files. */
import type { Key, Translate } from '../../i18n';
import { fmtBytes, fmtNum } from '../../util';

export interface Format {
  id: string;
  extensions: string[];
  reads: { text: boolean; tables: boolean; figures: boolean; pages?: 'pages' | 'slides' | 'sheets' };
  converter: string | null;
  transcribed: boolean;
  container: 'archive' | 'attachments' | null;
  available: boolean;
}

export interface Formats {
  extensions: string[];
  formats: Format[];
  limits?: { max_file_bytes: number; archive_files: number; max_unpacked_bytes: number; mail_attachments: number };
}

/** The families formats are named by on this page; a format the server adds later is named by its id. */
const FAMILY: Record<string, string> = {
  pdf: 'pdf',
  hwp: 'hwp',
  hwpx: 'hwp',
  hwp3: 'hwp',
  docx: 'word',
  doc: 'word',
  odt: 'word',
  rtf: 'word',
  pages: 'word',
  pptx: 'slides',
  ppt: 'slides',
  odp: 'slides',
  key: 'slides',
  xlsx: 'sheet',
  xls: 'sheet',
  ods: 'sheet',
  xlsb: 'sheet',
  csv: 'table',
  tsv: 'table',
  json: 'data',
  xml: 'data',
  ics: 'calendar',
  vcf: 'contacts',
  visio: 'drawing',
  vsd: 'drawing',
  odg: 'drawing',
  html: 'web',
  mht: 'web',
  eml: 'mail',
  msg: 'mail',
  mbox: 'mail',
  captions: 'captions',
  audio: 'audio',
  video: 'video',
  epub: 'epub',
  md: 'text',
  txt: 'text',
  settings: 'text',
  rst: 'text',
  adoc: 'text',
  org: 'text',
  tex: 'text',
  ipynb: 'notebook',
  image: 'image',
  tiff: 'image',
  heic: 'image',
  zip: 'zip',
  tar: 'zip',
};
export const familyName = (t: Translate, id: string) =>
  FAMILY[id] ? t(`files.fmt.${FAMILY[id]}` as Key) : id.toUpperCase();

/** The families of format that can be read here, each named once. */
const familiesOf = (t: Translate, formats: Formats): string[] => [
  ...new Set(formats.formats.filter((f) => f.available).map((f) => familyName(t, f.id))),
];

/** A limit is a round number: "100 MB", not "100.0 MB". */
export const roundBytes = (n: number) => fmtBytes(n).replace(/\.0(?=\s)/, '');

/** Kinds of file named before the rest are only counted. */
const NAMED = 5;

/** What can be read here, in a line: the first few kinds by name and how many there are, and how large a file may be. */
export function formatsLine(t: Translate, formats: Formats): string {
  const families = familiesOf(t, formats);
  const named = families.slice(0, NAMED).join(', ');
  return [
    families.length > NAMED
      ? t('files.formats.some', { list: named, n: fmtNum(families.length) })
      : t('files.formats', { list: named }),
    formats.limits && t('files.formats.size', { size: roundBytes(formats.limits.max_file_bytes) }),
  ]
    .filter(Boolean)
    .join(' · ');
}
