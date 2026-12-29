/**
 * Mail saved from Outlook (.msg), made into the mail it was: the MIME message a mail program sends (parse/mail.ts reads it).
 *
 * The file is a compound file (ole.ts) with a stream for each property of the message, named by the property's number and
 * its type, and a storage for each person it went to and each file attached. Its body is kept up to three times: as plain
 * text, as HTML, and, most often, as HTML wrapped in RTF and packed. The plain text has lost the tables, so the HTML is
 * taken out of its wrapping where there is no other.
 */
import { decodeText } from './encoding.ts';
import { type CompoundFile, openCompound } from './ole.ts';

/** Properties, by their numbers in the format's specification (MS-OXPROPS). */
const P = {
  subject: '0037',
  headers: '007D',
  sentFor: '0042',
  sentForAddress: '0065',
  sentForSmtp: '5D02',
  sender: '0C1A',
  senderAddress: '0C1F',
  senderSmtp: '5D01',
  cc: '0E03',
  to: '0E04',
  body: '1000',
  rtf: '1009',
  html: '1013',
  name: '3001',
  address: '3003',
  smtp: '39FE',
  file: '3701',
  shortName: '3704',
  longName: '3707',
  mime: '370E',
  contentId: '3712',
} as const;
const TAG = { sent: 0x0039, delivered: 0x0e06, recipient: 0x0c15, internetPage: 0x3fde, page: 0x3ffd } as const;
/** Mail within mail is read this deep. */
const MAX_DEPTH = 5;

/** Streams under one storage of the file: the message itself, a message attached to it, a file, a person. */
interface Store {
  bytes(property: string, type: string): Uint8Array | undefined;
  text(property: string): string | undefined;
  /** The value of a property of a fixed size, from the storage's own list of them. */
  number(tag: number): bigint | undefined;
}

const PROPERTIES = '__properties_version1.0';

function storeAt(file: CompoundFile, path: string, page?: string): Store {
  const list = file.read(`${path}${PROPERTIES}`);
  const values = new Map<number, bigint>();
  if (list) {
    const view = new DataView(list.buffer, list.byteOffset, list.byteLength);
    // Entries of 16 bytes after a head whose length depends on what the storage is: they end where the list ends.
    for (let o = list.length - 16; o >= 8; o -= 16)
      values.set(view.getUint16(o + 2, true), view.getBigUint64(o + 8, true));
  }
  const number = (tag: number) => values.get(tag);
  const bytes = (property: string, type: string) => file.read(`${path}__substg1.0_${property}${type}`);
  const charset = page ?? charsetOf(number(TAG.internetPage) ?? number(TAG.page));
  return {
    bytes,
    number,
    text(property) {
      const wide = bytes(property, '001F');
      const raw = wide ? new TextDecoder('utf-16le').decode(wide) : undefined;
      const narrow = raw === undefined ? bytes(property, '001E') : undefined;
      const text = raw ?? (narrow && decodeText(narrow, charset));
      return text?.replace(/\u0000+$/, '');
    },
  };
}

/** The name of a Windows code page, as text decoders know it. */
function charsetOf(page: bigint | undefined): string | undefined {
  const n = page === undefined ? 0 : Number(page & 0xffffffffn);
  if (n === 65001) return 'utf-8';
  if (n === 949 || n === 51949) return 'euc-kr';
  if (n === 932) return 'shift_jis';
  if (n === 936) return 'gbk';
  if (n === 950) return 'big5';
  if (n >= 1250 && n <= 1258) return `windows-${n}`;
  if (n >= 28591 && n <= 28605) return `iso-8859-${n - 28590}`;
  return undefined;
}

/** What packed RTF may point back at before anything is unpacked. */
const RTF_START =
  '{\\rtf1\\ansi\\mac\\deff0\\deftab720{\\fonttbl;}{\\f0\\fnil \\froman \\fswiss \\fmodern \\fscript \\fdecor MS Sans SerifSymbolArialTimes New RomanCourier{\\colortbl\\red0\\green0\\blue0\r\n\\par \\pard\\plain\\f0\\fs20\\b\\i\\u\\tab\\tx';
const PACKED = 0x75465a4c;
const AS_IT_IS = 0x414c454d;
const WINDOW = 4096;

/** RTF as Outlook packs it (LZFu): runs of eight letters or pointers into the last 4,096 bytes, told apart by a byte of flags. */
export function unpackRtf(data: Uint8Array): string {
  if (data.length < 16) return '';
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const size = view.getUint32(4, true);
  const kind = view.getUint32(8, true);
  if (kind === AS_IT_IS) return Buffer.from(data.subarray(16, 16 + size)).toString('latin1');
  if (kind !== PACKED) return '';
  const window = new Uint8Array(WINDOW);
  window.set(Buffer.from(RTF_START, 'latin1'));
  let at = RTF_START.length;
  const out: number[] = [];
  const put = (b: number) => {
    out.push(b);
    window[at] = b;
    at = (at + 1) % WINDOW;
  };
  for (let i = 16; i < data.length && out.length < size; ) {
    const flags = data[i++]!;
    for (let bit = 0; bit < 8 && i < data.length; bit++) {
      if (!(flags & (1 << bit))) {
        put(data[i++]!);
        continue;
      }
      const pointer = (data[i]! << 8) | (data[i + 1] ?? 0);
      i += 2;
      const from = pointer >> 4;
      if (from === at) return Buffer.from(out).toString('latin1');
      for (let k = 0; k < (pointer & 0xf) + 2; k++) put(window[(from + k) % WINDOW]!);
    }
  }
  return Buffer.from(out).toString('latin1');
}

/** A control word with its number, an escaped byte, a mark of a group, or text. */
const RTF_TOKEN = /\\([a-z]+)(-?\d+)? ?|\\'([0-9a-f]{2})|\\([^a-z'])|([{}])|([^\\{}]+)/gi;

/** The HTML an RTF body was made from (`\fromhtml1`), or undefined where it was written as RTF. */
export function htmlInRtf(rtf: string): string | undefined {
  if (!/\\fromhtml1\b/.test(rtf.slice(0, 2000))) return undefined;
  const page = charsetOf(BigInt(/\\ansicpg(\d+)/.exec(rtf)?.[1] ?? 1252));
  let out = '';
  let bytes: number[] = [];
  const flush = () => {
    if (bytes.length) out += decodeText(Uint8Array.from(bytes), page);
    bytes = [];
  };
  /** Each group: whether what it holds is left out, and whether it is a tag of the HTML, whose words are always kept. */
  const groups: Array<{ skip: boolean; tag: boolean; shown: boolean }> = [{ skip: false, tag: false, shown: true }];
  /** Between \htmlrtf and \htmlrtf0 stands what only a reader of RTF is to see. */
  let hidden = false;
  let opening = false;
  let unicode = 0;
  for (const m of rtf.matchAll(RTF_TOKEN)) {
    const top = groups.at(-1)!;
    const [, word, number, hex, symbol, brace, text] = m;
    if (brace === '{') {
      groups.push({ ...top, tag: top.tag });
      opening = true;
      continue;
    }
    if (brace === '}') {
      if (groups.length > 1) groups.pop();
      opening = false;
      continue;
    }
    const first = opening;
    opening = symbol === '*';
    if (symbol === '*' && first) continue;
    if (word === 'htmltag') {
      top.tag = true;
      continue;
    }
    if (word === 'htmlrtf') {
      hidden = number !== '0';
      continue;
    }
    if (
      first &&
      word &&
      /^(?:mhtmltag|fonttbl|colortbl|stylesheet|info|pict|generator|listtable|listoverridetable|rsidtbl)$/.test(word)
    ) {
      top.skip = true;
      continue;
    }
    if (top.skip || (hidden && !top.tag)) continue;
    if (unicode && (hex || text)) {
      // The letter written for readers that know no Unicode.
      unicode = 0;
      if (hex) continue;
      flush();
      out += text!.slice(1).replace(/[\r\n]/g, '');
      continue;
    }
    if (hex) {
      bytes.push(parseInt(hex, 16));
      continue;
    }
    flush();
    if (text) out += text.replace(/[\r\n]/g, '');
    else if (word === 'par' || word === 'line') out += '\n';
    else if (word === 'tab') out += '\t';
    else if (word === 'u' && number) {
      out += String.fromCharCode((Number(number) + 65536) % 65536);
      unicode = 1;
    } else if (word && QUOTES[word]) out += QUOTES[word];
    else if (symbol === '~') out += '&nbsp;';
    else if (symbol === '_') out += '-';
    else if (symbol && /[\\{}]/.test(symbol)) out += symbol;
  }
  flush();
  return out.trim() || undefined;
}
const QUOTES: Record<string, string> = {
  lquote: '‘',
  rquote: '’',
  ldblquote: '“',
  rdblquote: '”',
  bullet: '•',
  endash: '–',
  emdash: '—',
};

/** The words of a body written as RTF, where the file keeps no other. */
const wordsOfRtf = (rtf: string): string =>
  rtf
    .replace(/\{\\(?:\*|fonttbl|colortbl|stylesheet|info|pict)(?:[^{}]|\{[^{}]*\})*\}/g, '')
    .replace(/\\(?:par|line)\b ?/g, '\n')
    .replace(/\\u(-?\d+) ?(?:\\'[0-9a-f]{2}|\?)?/gi, (_, n: string) => String.fromCharCode((Number(n) + 65536) % 65536))
    .replace(/\\[a-z]+-?\d* ?|\\'[0-9a-f]{2}|[{}]/gi, '')
    .trim();

const base64 = (b: Uint8Array | string) =>
  Buffer.from(b as string)
    .toString('base64')
    .replace(/(.{76})/g, '$1\r\n');
const encoded = (text: string) =>
  /^[\x20-\x7e]*$/.test(text) ? text : `=?utf-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;

/** A file's time (tenths of a microsecond from 1601) as a mail writes one. */
function sentAt(ticks: bigint | undefined): string | undefined {
  if (!ticks) return undefined;
  const at = new Date(Number(ticks / 10_000n - 11_644_473_600_000n));
  return Number.isNaN(at.getTime()) ? undefined : at.toUTCString().replace('GMT', '+0000');
}

const mailbox = (name: string | undefined, address: string | undefined): string | undefined => {
  // An address inside an organization's own directory ("/O=…/CN=…") reaches nobody who reads it.
  const at = address?.includes('@') ? address.trim() : undefined;
  const bare = name?.replace(/^'(.*)'$/, '$1').trim();
  if (at && bare && bare !== at) return `${encoded(bare)} <${at}>`;
  return at ?? (bare ? encoded(bare) : undefined);
};

const storagesUnder = (names: string[], path: string, kind: string): string[] =>
  [
    ...new Set(
      names
        .filter((n) => n.startsWith(`${path}__${kind}_version1.0_#`))
        .map((n) => n.slice(0, n.indexOf('/', path.length) + 1)),
    ),
  ].sort();

function mailAt(file: CompoundFile, names: string[], path: string, depth: number): Uint8Array {
  const m = storeAt(file, path);
  const page = charsetOf(m.number(TAG.internetPage) ?? m.number(TAG.page));
  const head: string[] = [];
  const field = (name: string, value: string | undefined) => {
    if (value?.trim()) head.push(`${name}: ${value.replace(/[\r\n]+/g, ' ')}`);
  };
  const carried = m.text(P.headers) ?? '';
  const ofCarried = (name: string) => new RegExp(`^${name}:[ \\t]*(.*(?:\\r?\\n[ \\t].*)*)`, 'im').exec(carried)?.[1];
  const people = storagesUnder(names, path, 'recip').map((p) => {
    const r = storeAt(file, p, page);
    return {
      kind: Number((r.number(TAG.recipient) ?? 1n) & 0xffn),
      box: mailbox(r.text(P.name), r.text(P.smtp) ?? r.text(P.address)),
    };
  });
  const sentTo = (kind: number) => people.flatMap((p) => (p.kind === kind && p.box ? [p.box] : [])).join(', ');
  field('Subject', encoded(m.text(P.subject) ?? ''));
  field(
    'From',
    mailbox(
      m.text(P.sentFor) ?? m.text(P.sender),
      [P.sentForSmtp, P.senderSmtp, P.sentForAddress, P.senderAddress]
        .map((p) => m.text(p))
        .find((a) => a?.includes('@')),
    ) ?? ofCarried('From'),
  );
  field('To', sentTo(1) || encoded(m.text(P.to) ?? ''));
  field('Cc', sentTo(2) || encoded(m.text(P.cc) ?? ''));
  field('Date', ofCarried('Date') ?? sentAt(m.number(TAG.sent) ?? m.number(TAG.delivered)));

  const rtf = unpackRtf(m.bytes(P.rtf, '0102') ?? new Uint8Array());
  const kept = m.bytes(P.html, '0102');
  const html = kept ?? m.text(P.html) ?? htmlInRtf(rtf);
  const parts: string[] = [];
  if (html?.length)
    parts.push(
      `Content-Type: text/html${kept ? (page ? `; charset=${page}` : '') : '; charset=utf-8'}\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64(html)}`,
    );
  else
    parts.push(
      `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64(m.text(P.body) ?? wordsOfRtf(rtf))}`,
    );
  for (const p of storagesUnder(names, path, 'attach')) {
    const a = storeAt(file, p, page);
    const inside = `${p}__substg1.0_${P.file}000D/`;
    const mail = names.includes(`${inside}${PROPERTIES}`);
    const data = mail ? depth < MAX_DEPTH && mailAt(file, names, inside, depth + 1) : a.bytes(P.file, '0102');
    if (!data) continue;
    const called = (a.text(P.longName) || a.text(P.shortName) || a.text(P.name) || 'attachment').replace(
      /["\r\n]/g,
      '',
    );
    const name = mail && !/\.(?:eml|msg)$/i.test(called) ? `${called}.eml` : called;
    const id = a.text(P.contentId);
    parts.push(
      [
        `Content-Type: ${mail ? 'message/rfc822' : (a.text(P.mime) || 'application/octet-stream').replace(/[\r\n;]/g, '')}`,
        'Content-Transfer-Encoding: base64',
        `Content-Disposition: attachment; filename="${encoded(name)}"`,
        ...(id ? [`Content-ID: <${id.replace(/[<>\r\n]/g, '')}>`] : []),
        '',
        base64(data),
      ].join('\r\n'),
    );
  }
  const edge = `----=_msg_${depth}_${parts.length}_part`;
  head.push('MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${edge}"`);
  return new Uint8Array(
    Buffer.from(
      `${head.join('\r\n')}\r\n\r\n${parts.map((p) => `--${edge}\r\n${p}\r\n`).join('')}--${edge}--\r\n`,
      'utf8',
    ),
  );
}

/** The mail an Outlook file holds, as a mail program would send it. */
export function msgToMail(data: Uint8Array): Uint8Array {
  const file = openCompound(data);
  return mailAt(file, file.names(), '', 0);
}
