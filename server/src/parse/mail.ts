/**
 * Mail (.eml) and saved web pages (.mht, .mhtml), which are both MIME.
 *
 * A mail is read as a short document: its subject as the title, who sent it to whom
 * and when as its first lines, then its body (the HTML version when there is one,
 * for its tables; the plain text otherwise), then the names of its attachments.
 * Pictures inside the mail that the body shows (cid: references) are kept with it.
 *
 * Attachments are not read into the mail. Each is a document in its own right, with
 * its own versions and its own place in the wiki (the same regulation attached to
 * three mails is one document), so the upload takes them in as uploads of their own:
 * see `mailAttachments` and ingest/upload.ts. Nothing a mail points to outside itself
 * is fetched.
 */

import { config } from '../config.ts';
import { words } from '../content/index.ts';
import { parseCalendar } from './cards.ts';
import { decodeText, looksBinary } from './encoding.ts';
import { FigureSink } from './figures.ts';
import { declaredCharset, htmlLines } from './html.ts';
import { msgToMail } from './msg.ts';
import { letterLines } from './text.ts';
import { type Line, type ParsedFile, type ParseStats, UnsupportedFormat } from './types.ts';

interface Part {
  headers: Map<string, string>;
  type: string;
  params: Record<string, string>;
  disposition?: string;
  dispParams: Record<string, string>;
  /** The bytes of a leaf part, transfer encoding undone. */
  body: Uint8Array;
  children: Part[];
}

/** Multipart parts nest at most this deep; deeper ones are read as plain parts. The number of parts read is config.parse.mailParts. */
const MAX_DEPTH = 10;

const latin1 = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('latin1');
const bytesOf = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));

function decodeCharset(bytes: Uint8Array, charset: string | undefined): string {
  return decodeText(bytes, charset);
}

/** Encoded words (RFC 2047): =?charset?B?…?= and =?charset?Q?…?=. Adjacent words are one text, and may split a character between them. */
export function decodeWords(s: string): string {
  const EW = /=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g;
  let out = '';
  let last = 0;
  let pending: { charset: string; bytes: number[] } | null = null;
  const flush = () => {
    if (pending) out += decodeCharset(Uint8Array.from(pending.bytes), pending.charset);
    pending = null;
  };
  for (const m of s.matchAll(EW)) {
    const gap = s.slice(last, m.index);
    if (!(pending && /^\s*$/.test(gap))) {
      flush();
      out += gap;
    }
    const charset = m[1]!.split('*')[0]!.toLowerCase();
    const bytes =
      m[2] === 'B' || m[2] === 'b'
        ? [...Buffer.from(m[3]!, 'base64')]
        : [
            ...bytesOf(
              m[3]!
                .replace(/_/g, ' ')
                .replace(/=([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))),
            ),
          ];
    const p = pending as { charset: string; bytes: number[] } | null;
    if (p && p.charset === charset) p.bytes.push(...bytes);
    else {
      flush();
      pending = { charset, bytes };
    }
    last = m.index + m[0].length;
  }
  flush();
  return out + s.slice(last);
}

/** A header value as text: raw 8-bit bytes (UTF-8, or CP949 from older Korean mailers), then encoded words. */
export function headerText(raw: string): string {
  const text = /[\x80-\xff]/.test(raw) ? decodeText(bytesOf(raw)) : raw;
  return decodeWords(text).replace(/\s+/g, ' ').trim();
}

/** "type/subtype; a=b; c*=utf-8''%ED%95%9C" → the value and its parameters, RFC 2231 continuations joined. */
function parameters(raw: string): { value: string; params: Record<string, string> } {
  const parts: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '"') quoted = !quoted;
    if (ch === '\\' && quoted) {
      cur += raw[++i] ?? '';
      continue;
    }
    if (ch === ';' && !quoted) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  parts.push(cur);
  const params: Record<string, string> = {};
  const extended = new Map<string, Array<{ n: number; v: string; encoded: boolean }>>();
  for (const p of parts.slice(1)) {
    const eq = p.indexOf('=');
    if (eq < 0) continue;
    const key = p.slice(0, eq).trim().toLowerCase();
    let v = p.slice(eq + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
    const star = /^([^*]+)(?:\*(\d+))?(\*)?$/.exec(key);
    if (star && (star[2] !== undefined || star[3])) {
      const name = star![1]!;
      const list = extended.get(name) ?? [];
      list.push({ n: Number(star![2] ?? 0), v, encoded: !!star![3] });
      extended.set(name, list);
    } else params[key] = v;
  }
  for (const [name, list] of extended) {
    list.sort((a, b) => a.n - b.n);
    let charset = 'utf-8';
    const bytes: number[] = [];
    list.forEach((x, k) => {
      let v = x.v;
      if (x.encoded && k === 0) {
        const m = /^([^']*)'[^']*'(.*)$/.exec(v);
        if (m) {
          charset = m[1] || charset;
          v = m[2]!;
        }
      }
      if (x.encoded)
        bytes.push(...bytesOf(v.replace(/%([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))));
      else bytes.push(...Buffer.from(v, 'utf-8'));
    });
    params[name] = decodeCharset(Uint8Array.from(bytes), charset);
  }
  return { value: parts[0]!.trim().toLowerCase(), params };
}

function headerBlock(raw: string): Map<string, string> {
  const headers = new Map<string, string>();
  for (const line of raw.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim());
  }
  return headers;
}

function transferDecode(body: string, encoding: string): Uint8Array {
  if (encoding === 'base64') return new Uint8Array(Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64'));
  if (encoding === 'quoted-printable')
    return bytesOf(
      body.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))),
    );
  return bytesOf(body);
}

function parsePart(raw: string, depth: number, count: { parts: number; skipped: number }): Part {
  const sep = /\r?\n\r?\n/.exec(raw);
  const head = sep ? raw.slice(0, sep.index) : raw;
  const rest = sep ? raw.slice(sep.index + sep[0].length) : '';
  const headers = headerBlock(head);
  const ct = parameters(headers.get('content-type') ?? 'text/plain');
  const cd = headers.has('content-disposition') ? parameters(headers.get('content-disposition')!) : undefined;
  const part: Part = {
    headers,
    type: ct.value || 'text/plain',
    params: ct.params,
    disposition: cd?.value,
    dispParams: cd?.params ?? {},
    body: new Uint8Array(),
    children: [],
  };
  count.parts++;
  const boundary = ct.params.boundary;
  if (part.type.startsWith('multipart/') && boundary && depth < MAX_DEPTH) {
    const marker = `--${boundary}`;
    // Boundary lines start a line: at the very start of the body, or after a line break.
    let pos = rest.startsWith(marker) ? 0 : rest.indexOf(`\n${marker}`) + 1 || -1;
    while (pos >= 0) {
      const after = pos + marker.length;
      // The closing delimiter has two more hyphens; what follows it is an epilogue.
      if (rest.startsWith('--', after)) break;
      const lineEnd = rest.indexOf('\n', after);
      if (lineEnd < 0) break;
      const next = rest.indexOf(`\n${marker}`, lineEnd);
      // Beyond the limit, parts are counted and not read.
      if (count.parts >= config.parse.mailParts) {
        count.skipped++;
        pos = next < 0 ? -1 : next + 1;
        continue;
      }
      part.children.push(
        parsePart(rest.slice(lineEnd + 1, next < 0 ? rest.length : next).replace(/\r$/, ''), depth + 1, count),
      );
      pos = next < 0 ? -1 : next + 1;
    }
    return part;
  }
  part.body = transferDecode(rest, (headers.get('content-transfer-encoding') ?? '').trim().toLowerCase());
  return part;
}

export function parseMime(data: Uint8Array, count = { parts: 0, skipped: 0 }): Part {
  return parsePart(latin1(data), 0, count);
}

const leaves = (p: Part): Part[] => (p.children.length ? p.children.flatMap(leaves) : [p]);

const nameOf = (p: Part): string | undefined => {
  const raw = p.dispParams.filename ?? p.params.name;
  return raw ? headerText(raw).normalize('NFC') : undefined;
};

/** The part the mail is read from: the HTML version of the body when there is one. */
function chooseBody(p: Part): Part | undefined {
  if (p.disposition === 'attachment') return undefined;
  if (!p.children.length) return p.type === 'text/html' || (p.type === 'text/plain' && !nameOf(p)) ? p : undefined;
  if (p.type === 'multipart/alternative') {
    const found = p.children.map(chooseBody).filter((x): x is Part => !!x);
    return found.find((x) => x.type === 'text/html') ?? found[0];
  }
  if (p.type === 'multipart/related') {
    const start = p.params.start?.replace(/[<>]/g, '');
    const root =
      (start && p.children.find((c) => c.headers.get('content-id')?.replace(/[<>]/g, '').trim() === start)) ||
      p.children[0];
    return root ? chooseBody(root) : undefined;
  }
  for (const c of p.children) {
    const b = chooseBody(c);
    if (b) return b;
  }
  return undefined;
}

const SIGNATURES = new Set([
  'application/pkcs7-signature',
  'application/x-pkcs7-signature',
  'application/pgp-signature',
  'application/pgp-keys',
]);

/** A calendar that asks, answers or calls off is a part of the letter; one that only lists its events is a file of its own. */
const isInvitation = (p: Part): boolean =>
  (p.type === 'text/calendar' || /\.ics$/i.test(nameOf(p) ?? '')) &&
  /^METHOD:(?!PUBLISH)/im.test(Buffer.from(p.body.subarray(0, 2000)).toString('latin1'));

interface Mail {
  root: Part;
  body?: Part;
  /** Pictures the body shows, by cid: address and by location. */
  resources: Map<string, Uint8Array>;
  attachments: Array<{ name: string; data: Uint8Array; type: string }>;
  /** What it asks its readers to come to, which mail programs send beside the letter, often twice. */
  invitation?: Uint8Array;
  /** Parts beyond the limit, not read. */
  skipped: number;
}

function readMail(data: Uint8Array): Mail {
  const count = { parts: 0, skipped: 0 };
  const root = parseMime(data, count);
  const body = chooseBody(root);
  const resources = new Map<string, Uint8Array>();
  for (const l of leaves(root)) {
    const id = l.headers.get('content-id')?.replace(/[<>]/g, '').trim();
    if (id) resources.set(`cid:${id}`, l.body);
    const loc = l.headers.get('content-location')?.trim();
    if (loc) {
      resources.set(loc, l.body);
      const base = loc.split(/[\\/]/).pop();
      if (base && !resources.has(base)) resources.set(base, l.body);
    }
  }
  const html =
    body?.type === 'text/html' ? decodeCharset(body.body, body.params.charset ?? declaredCharset(body.body)) : '';
  const attachments: Mail['attachments'] = [];
  let invitation: Uint8Array | undefined;
  let n = 0;
  for (const l of leaves(root)) {
    if (isInvitation(l)) {
      invitation ??= l.body;
      continue;
    }
    if (l === body || SIGNATURES.has(l.type) || l.type.startsWith('multipart/')) continue;
    const id = l.headers.get('content-id')?.replace(/[<>]/g, '').trim();
    const shown = !!id && html.includes(`cid:${id}`);
    const name = nameOf(l);
    const forwarded = l.type === 'message/rfc822';
    if (shown) continue;
    if (l.disposition !== 'attachment' && !name && !forwarded) continue;
    n++;
    const ext = forwarded ? 'eml' : (l.type.split('/')[1] ?? 'bin').replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin';
    attachments.push({ name: name || `attachment-${n}.${ext}`, data: l.body, type: l.type });
  }
  return { root, body, resources, attachments, invitation, skipped: count.skipped };
}

/** A mail as a mail program sends it: one saved from Outlook is made into that first (msg.ts). */
const asSent = (data: Uint8Array): Uint8Array => (data[0] === 0xd0 && data[1] === 0xcf ? msgToMail(data) : data);

/** The files attached to a mail, each to be taken in as an upload of its own. */
export function mailAttachments(data: Uint8Array): Array<{ name: string; data: Uint8Array }> {
  let sent: Uint8Array;
  try {
    sent = asSent(data);
  } catch {
    // An Outlook file that cannot be opened is reported where it is read.
    return [];
  }
  return readMail(sent).attachments.map(({ name, data }) => ({ name, data }));
}

export async function parseMail(file: Uint8Array, format: 'eml' | 'msg' | 'mht'): Promise<ParsedFile> {
  const data = asSent(file);
  if (looksBinary(data.subarray(0, 4096))) throw new UnsupportedFormat('notText', words.parse.notText);
  const mail = readMail(data);
  const h = mail.root.headers;
  const lines: Line[] = [];
  const stats: ParseStats = {};
  const warnings: string[] = [];
  const subject = h.has('subject') ? headerText(h.get('subject')!) : undefined;
  if (format !== 'mht') {
    if (subject) lines.push({ text: subject, heading: 1 });
    const label = words.parse.mail;
    const field = (name: string, title: string) => {
      const v = h.get(name);
      if (v) lines.push({ text: `${title}: ${headerText(v).replace(/"([^"<>]*)"/g, '$1')}` });
    };
    field('from', label.from);
    field('to', label.to);
    field('cc', label.cc);
    field('date', label.date);
  }
  const sink = new FigureSink();
  let titleHint = format === 'mht' ? undefined : subject;
  const body = mail.body;
  if (body?.type === 'text/html') {
    const r = await htmlLines(
      decodeCharset(body.body, body.params.charset ?? declaredCharset(body.body)),
      {
        resolve: (src) =>
          mail.resources.get(src) ??
          mail.resources.get(
            src
              .split(/[\\/?#]/)
              .filter(Boolean)
              .pop() ?? '',
          ),
      },
      sink,
    );
    lines.push(...r.lines);
    titleHint ??= r.titleHint;
    if (r.linked) {
      stats.remoteSkipped = r.linked;
      warnings.push(words.parse.mailNotFetched(r.linked));
    }
  } else if (body) {
    const flowed = /^flowed$/i.test(body.params.format ?? '') && { delsp: /^yes$/i.test(body.params.delsp ?? '') };
    lines.push(...letterLines(decodeCharset(body.body, body.params.charset), flowed || undefined));
  }
  if (mail.invitation) lines.push(...(await parseCalendar(mail.invitation)).lines);
  if (mail.skipped) stats.partsSkipped = mail.skipped;
  if (format !== 'mht' && mail.attachments.length)
    lines.push({ text: `${words.parse.mail.attachments}: ${mail.attachments.map((a) => a.name).join(', ')}` });
  warnings.push(...sink.warnings());
  return {
    format,
    lines,
    titleHint,
    warnings,
    media: sink.media,
    stats,
    ...(format !== 'mht' && !titleHint ? { untitled: true as const } : {}),
  };
}
