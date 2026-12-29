/**
 * What was said in a recording, as its captions keep it (parse/captions.ts), and mail saved from Outlook (parse/msg.ts).
 * The files are written out here, with invented people.
 */
import { describe, expect, it } from 'vitest';
import { parseCaptions } from '../src/parse/captions.ts';
import { detectFormat, parseFile } from '../src/parse/index.ts';
import { mailAttachments } from '../src/parse/mail.ts';
import { htmlInRtf, unpackRtf } from '../src/parse/msg.ts';
import { makeCompoundTree } from './helpers/formats.ts';

const bytes = (s: string) => new TextEncoder().encode(s);
const said = (s: string) => parseCaptions(bytes(s)).lines.map((l) => l.text);

describe('captions', () => {
  it('are one paragraph for what one voice says, with where it begins and whose it is', () => {
    const vtt = `WEBVTT

NOTE made by a meeting tool

1
00:00:01.000 --> 00:00:04.000
<v Rowan Pell>The lamp went out at two,

2
00:00:04.100 --> 00:00:07.000
<v Rowan Pell>and nobody rang the bell.

00:01:12.500 --> 00:01:15.000 align:start
<v Imani Frost>Who was on &amp; why?</v>
`;
    expect(detectFormat(bytes(vtt), 'talk.vtt')).toBe('captions');
    expect(said(vtt)).toEqual([
      '[00:00:01] Rowan Pell: The lamp went out at two, and nobody rang the bell.',
      '[00:01:12] Imani Frost: Who was on & why?',
    ]);
  });

  it('are read from SubRip, a name before a colon taken for a speaker where it comes again', () => {
    const srt = `1\r
00:00:01,000 --> 00:00:03,000\r
가온별: 등대 불이\r
\r
2\r
00:00:03,000 --> 00:00:05,000\r
꺼졌습니다.\r
\r
3\r
00:00:06,000 --> 00:00:08,000\r
한누리: 언제요?\r
\r
4\r
00:00:09,000 --> 00:00:11,000\r
가온별: 두 시쯤입니다.\r
`;
    expect(said(srt)).toEqual([
      '[00:00:01] 가온별: 등대 불이 꺼졌습니다.',
      '[00:00:06] 한누리: 언제요?',
      '[00:00:09] 가온별: 두 시쯤입니다.',
    ]);
  });

  it('open a new paragraph in a long speech, so that what is said late in it has its own time', () => {
    const time = (s: number) =>
      `00:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.000`;
    const speech = (line: (i: number) => string, name = '') =>
      `WEBVTT\n\n${Array.from({ length: 60 }, (_, i) => `${time(i * 5)} --> ${time(i * 5 + 5)}\n${name}${line(i)}`).join('\n\n')}\n`;
    const named = said(speech((i) => `The kiln was opened on day ${i} of the month.`, '<v Rowan Pell>'));
    expect(named.length).toBeGreaterThan(4);
    expect(named.every((l) => /^\[00:\d\d:\d\d\] Rowan Pell: The kiln/.test(l) && l.length < 500)).toBe(true);
    // Captions a machine made have no full stops to go by.
    const machine = said(speech((i) => `and then the kiln was opened on day ${i} of the month`));
    expect(machine.length).toBeGreaterThan(1);
    expect(Math.max(...machine.map((l) => l.length))).toBeLessThan(1300);
  });

  it('say once what is written over as the words come', () => {
    const rolling = `WEBVTT

00:01.000 --> 00:02.000
the keeper of the lamp

00:02.000 --> 00:03.000
the keeper of the lamp
<c>writes down the hour</c>

00:03.000 --> 00:04.000
writes down the hour
and shuts the book.

00:20.000 --> 00:21.000
Next morning it is read.
`;
    expect(said(rolling)).toEqual([
      '[00:01] the keeper of the lamp writes down the hour and shuts the book.',
      '[00:20] Next morning it is read.',
    ]);
    // Two words that meet are no repeat.
    expect(said('WEBVTT\n\n00:01.000 --> 00:02.000\nit is\n\n00:02.000 --> 00:03.000\nit is dark\n')).toEqual([
      '[00:01] it is it is dark',
    ]);
  });
});

describe('mail saved from Outlook', () => {
  const wide = (s: string) => new Uint8Array(Buffer.from(s, 'utf16le'));
  /** The list of a storage's fixed properties, after a head of 32 bytes. */
  const properties = (...values: Array<[tag: number, value: bigint]>) => {
    const b = Buffer.alloc(32 + values.length * 16);
    values.forEach(([tag, value], i) => {
      b.writeUInt16LE(tag, 32 + i * 16 + 2);
      b.writeBigUInt64LE(value, 32 + i * 16 + 8);
    });
    return new Uint8Array(b);
  };
  const HTML =
    '<p>당번표를 보냅니다.</p><table><tr><th>요일</th><th>당번</th></tr><tr><td>월</td><td>가온별</td></tr></table>';
  /** RTF as Outlook keeps it where it does not pack it, with the HTML it was made from inside. */
  const rtf = () => {
    const uni = (s: string) => [...s].map((c) => (c > '~' ? `\\u${c.charCodeAt(0)}?` : c)).join('');
    const body = HTML.replace(/<[^>]+>/g, (t) => `{\\*\\htmltag64 ${t}}`)
      .split(/(\{[^}]*\})/)
      .map((p) => (p.startsWith('{') ? p : `\\htmlrtf {\\f1 \\htmlrtf0 ${uni(p)}\\htmlrtf }\\htmlrtf0 `))
      .join('');
    const text = Buffer.from(`{\\rtf1\\ansi\\ansicpg949\\fromhtml1 {\\fonttbl{\\f0 Batang;}}${body}}`, 'latin1');
    const head = Buffer.alloc(16);
    head.writeUInt32LE(text.length + 12, 0);
    head.writeUInt32LE(text.length, 4);
    head.writeUInt32LE(0x414c454d, 8);
    return new Uint8Array(Buffer.concat([head, text]));
  };
  /** A day as the format counts it: tenths of a microsecond from 1601. */
  const ticks = (iso: string) => (BigInt(Date.parse(iso)) + 11_644_473_600_000n) * 10_000n;
  const PERSON = '__recip_version1.0_#00000000/';
  const FILE = '__attach_version1.0_#00000000/';
  const MAIL = '__attach_version1.0_#00000001/';
  const mail = makeCompoundTree([
    ['__properties_version1.0', properties([0x0039, ticks('2026-05-03T05:20:00Z')])],
    ['__substg1.0_0037001F', wide('5월 당번표')],
    ['__substg1.0_0042001F', wide('한누리')],
    ['__substg1.0_5D02001F', wide('nuri@harbour.example')],
    ['__substg1.0_1000001F', wide('당번표를 보냅니다. 요일 당번 월 가온별')],
    ['__substg1.0_10090102', rtf()],
    [`${PERSON}__properties_version1.0`, properties([0x0c15, 1n])],
    [`${PERSON}__substg1.0_3001001F`, wide('가온별')],
    [`${PERSON}__substg1.0_3003001E`, bytes('gaon@harbour.example')],
    [`${FILE}__properties_version1.0`, properties()],
    [`${FILE}__substg1.0_3707001F`, wide('지난 당번.txt')],
    [`${FILE}__substg1.0_37010102`, bytes('4월 3일 당번은 나래솔이다.')],
    [`${MAIL}__properties_version1.0`, properties()],
    [`${MAIL}__substg1.0_3001001F`, wide('등대 기름')],
    [`${MAIL}__substg1.0_3701000D/__properties_version1.0`, properties()],
    [`${MAIL}__substg1.0_3701000D/__substg1.0_0037001F`, wide('등대 기름')],
    [`${MAIL}__substg1.0_3701000D/__substg1.0_1000001F`, wide('기름은 열두 통 남았습니다.')],
  ]);

  it('is known by the streams in its container, and read as the mail it was, its table as one', async () => {
    expect(detectFormat(mail, '당번표.msg')).toBe('msg');
    const parsed = await parseFile(mail, 'msg');
    const text = parsed.lines.map((l) => l.text);
    expect(parsed.titleHint).toBe('5월 당번표');
    const all = text.join('\n');
    for (const s of ['한누리 <nuri@harbour.example>', '가온별 <gaon@harbour.example>', '2026'])
      expect(all).toContain(s);
    // The plain text beside it has lost the table; the HTML inside the RTF has it.
    expect(text).toContain('| 요일 | 당번 |');
    expect(text).toContain('| 월 | 가온별 |');
    // What is attached comes in as files of their own, the mail inside it as a mail.
    const attached = mailAttachments(mail);
    expect(attached.map((f) => f.name)).toEqual(['지난 당번.txt', '등대 기름.eml']);
    expect(new TextDecoder().decode(attached[0]!.data)).toBe('4월 3일 당번은 나래솔이다.');
    const inner = await parseFile(attached[1]!.data, 'eml');
    expect(inner.lines.map((l) => l.text)).toContain('기름은 열두 통 남았습니다.');
  });

  it('has its HTML taken out of the RTF round it, and nothing where the body was written as RTF', () => {
    expect(htmlInRtf(unpackRtf(rtf()))).toBe(HTML);
    expect(htmlInRtf('{\\rtf1\\ansi 등대}')).toBeUndefined();
    expect(unpackRtf(new Uint8Array(4))).toBe('');
  });

  it('unpacks what points back at the words before it', () => {
    // "lamp " and then four pointers of five letters to where it was written.
    const start = 207;
    const put = [...Buffer.from('lamp ')];
    const pointer = (at: number, length: number) => [(at >> 4) & 0xff, ((at & 0xf) << 4) | (length - 2)];
    const packed = Buffer.from([0b00100000, ...put, ...pointer(start, 5), ...Buffer.from('!!')]);
    const head = Buffer.alloc(16);
    head.writeUInt32LE(12 + packed.length, 0);
    head.writeUInt32LE(12, 4);
    head.writeUInt32LE(0x75465a4c, 8);
    expect(unpackRtf(new Uint8Array(Buffer.concat([head, packed])))).toBe('lamp lamp !!');
  });
});
