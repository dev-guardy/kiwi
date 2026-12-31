/**
 * Formats beyond the office's own: drawings, photographs of phones, files of data, the other ways of writing a manual,
 * notebooks, archives in archives and mailboxes; and files that are not what their names say. Everything here is made in
 * the test; what real files of each came to is in docs/FORMATS.md.
 */
import { chmodSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { words } from '../src/content/index.ts';
import { openArchives, type UnpackLimits, unpack } from '../src/parse/archive.ts';
import { parseOdg } from '../src/parse/drawing.ts';
import { canvas, FigureSink, heldAs, pixelsOf, sniffImage } from '../src/parse/figures.ts';
import { heifToJpeg } from '../src/parse/heif.ts';
import { detectFormat, type FileFormat, parseFile } from '../src/parse/index.ts';
import type { ParsedFile } from '../src/parse/types.ts';
import { parseVisio } from '../src/parse/visio.ts';
import { makeZip } from './helpers/formats.ts';

const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'utf8'));
const said = (p: ParsedFile) => p.lines.map((l) => (l.heading ? `${'#'.repeat(l.heading)} ${l.text}` : l.text));
const read = (name: string, s: string | Uint8Array) => {
  const data = typeof s === 'string' ? bytes(s) : s;
  return parseFile(data, detectFormat(data, name));
};

describe('a drawing', () => {
  const shape = (id: number, x: number, y: number, inner: string, attrs = '') =>
    `<Shape ID="${id}" ${attrs}><Cell N="PinX" V="${x}"/><Cell N="PinY" V="${y}"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/><Cell N="LocPinX" V="1"/><Cell N="LocPinY" V="0.5"/>${inner}</Shape>`;
  const rels = (...targets: string[]) =>
    `<Relationships>${targets.map((t, i) => `<Relationship Id="rId${i + 1}" Target="${t}"/>`).join('')}</Relationships>`;
  const vsdx = makeZip([
    { name: 'visio/document.xml', data: '<VisioDocument/>' },
    {
      name: 'visio/pages/pages.xml',
      data: '<Pages xmlns:r="r"><Page ID="0" Name="Firing a kiln"><PageSheet><Cell N="PageHeight" V="11"/></PageSheet><Rel r:id="rId1"/></Page><Page ID="1" Name="Background-1" Background="1"><Rel r:id="rId2"/></Page></Pages>',
    },
    { name: 'visio/pages/_rels/pages.xml.rels', data: rels('page1.xml', 'page2.xml') },
    {
      name: 'visio/pages/page1.xml',
      data: `<PageContents><Shapes>${[
        // Drawn in no order: the last step first, and its words among marks of their own.
        shape(3, 3, 2, '<Text><cp IX="0"/>Open the\nkiln</Text>'),
        shape(1, 3, 9, '<Text>Load the kiln</Text>'),
        // A group: the words stand in a shape inside it, placed from the group's own corner.
        shape(
          2,
          3,
          6,
          `<Shapes>${shape(21, 1, 0.5, '<Text><cp IX="0"/>Is it <fld IX="0">1,250</fld> °C?</Text>')}</Shapes>`,
          'Type="Group"',
        ),
        '<Shape ID="10"><Cell N="BeginArrow" V="0"/><Cell N="EndArrow" V="13"/></Shape>',
        '<Shape ID="11"><Cell N="EndArrow" V="13"/><Text>yes</Text></Shape>',
        '<Shape ID="12"><Cell N="PinX" V="9"/><Cell N="PinY" V="1"/><Text>a loose arrow</Text></Shape>',
        shape(4, 8, 9, '', 'Master="7"'),
      ].join('')}</Shapes><Connects>${[
        '<Connect FromSheet="11" FromCell="BeginX" ToSheet="2"/><Connect FromSheet="11" FromCell="EndX" ToSheet="3"/>',
        '<Connect FromSheet="10" FromCell="BeginX" ToSheet="1"/><Connect FromSheet="10" FromCell="EndX" ToSheet="21"/>',
        '<Connect FromSheet="12" FromCell="BeginX" ToSheet="1"/>',
      ].join('')}</Connects></PageContents>`,
    },
    {
      name: 'visio/pages/page2.xml',
      data: '<PageContents><Shapes><Shape ID="1"><Text>Company secret logo</Text></Shape></Shapes></PageContents>',
    },
    {
      name: 'visio/masters/masters.xml',
      data: '<Masters xmlns:r="r"><Master ID="7"><Rel r:id="rId1"/></Master></Masters>',
    },
    { name: 'visio/masters/_rels/masters.xml.rels', data: rels('master1.xml') },
    {
      name: 'visio/masters/master1.xml',
      data: '<MasterContents><Shapes><Shape ID="5"><Text>Potter</Text></Shape></Shapes></MasterContents>',
    },
  ]);

  it('of Visio is read by its shapes in the order they stand, and by what its arrows join', async () => {
    expect(detectFormat(vsdx, 'renamed.bin')).toBe('visio');
    const parsed = await parseVisio(vsdx);
    expect(parsed.pageCount).toBe(1);
    expect(said(parsed)).toEqual([
      '# Firing a kiln',
      'Load the kiln',
      'Potter',
      'Is it 1,250 °C?',
      'Open the',
      'kiln',
      'a loose arrow',
      'Load the kiln → Is it 1,250 °C?',
      'Is it 1,250 °C? → Open the kiln: yes',
    ]);
  });

  it('of OpenDocument is read the same, its arrowheads told by their styles', async () => {
    const odg = makeZip([
      { name: 'mimetype', data: 'application/vnd.oasis.opendocument.graphics' },
      {
        name: 'content.xml',
        data: `<office:document-content><office:automatic-styles>
          <style:style style:name="gr1" style:parent-style-name="objectwithshadow"><style:graphic-properties draw:marker-end="Arrow"/></style:style>
          <style:style style:name="gr2"><style:graphic-properties draw:marker-start="Arrow" draw:marker-end=""/></style:style></office:automatic-styles>
          <office:body><office:drawing><draw:page draw:name="page1">
          <draw:custom-shape draw:id="b" svg:x="2cm" svg:y="9cm" svg:width="4cm" svg:height="1cm"><text:p>Fire the <text:span>pots</text:span> slowly</text:p></draw:custom-shape>
          <draw:custom-shape draw:id="a" svg:x="2cm" svg:y="1cm" svg:width="4cm" svg:height="1cm"><text:p>Dry the pots</text:p></draw:custom-shape>
          <draw:g draw:id="c"><draw:frame svg:x="2cm" svg:y="15cm" svg:width="4cm" svg:height="1cm"><draw:text-box><text:p>Glaze</text:p></draw:text-box></draw:frame></draw:g>
          <draw:connector draw:style-name="gr1" draw:start-shape="a" draw:end-shape="b"><text:p>two days</text:p></draw:connector>
          <draw:connector draw:style-name="gr2" draw:start-shape="c" draw:end-shape="b"><text:p/></draw:connector>
          </draw:page></office:drawing></office:body></office:document-content>`,
      },
    ]);
    expect(detectFormat(odg, 'a')).toBe('odg');
    expect(said(await parseOdg(odg))).toEqual([
      'Dry the pots',
      'Fire the pots slowly',
      'Glaze',
      'Dry the pots → Fire the pots slowly: two days',
      'Fire the pots slowly → Glaze',
    ]);
  });
});

describe('a photograph', () => {
  let dir: string;
  let jpeg: Buffer;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kiwi-heif-'));
    const { createCanvas } = await canvas();
    const c = createCanvas(300, 200);
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 300, 200);
    g.fillStyle = '#c00';
    g.fillRect(0, 0, 150, 60);
    jpeg = c.toBuffer('image/jpeg', 90);
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const box = (brands: string) => {
    const b = Buffer.from(`\0\0\0\0ftyp${brands}`, 'latin1');
    b.writeUInt32BE(b.length, 0);
    return b;
  };
  const ispe = (w: number, h: number) => {
    const b = Buffer.alloc(20);
    b.writeUInt32BE(20, 0);
    b.write('ispe', 4, 'latin1');
    b.writeUInt32BE(w, 12);
    b.writeUInt32BE(h, 16);
    return b;
  };

  it('of a phone is known by its brand, and measured before it is opened', () => {
    const heic = new Uint8Array(Buffer.concat([box('heic\0\0\0\0mif1heic'), ispe(512, 512), ispe(4032, 3024)]));
    expect(sniffImage(heic)).toBe('heif');
    expect(detectFormat(heic, 'IMG_1034')).toBe('heic');
    expect(pixelsOf(heic, 'heif')).toBe(4032 * 3024);
    expect(sniffImage(new Uint8Array(box('mif1\0\0\0\0avifmif1')))).toBe('avif');
    // A film is in the same kind of box, and is no picture.
    expect(sniffImage(new Uint8Array(box('mp42\0\0\0\0isom')))).toBeUndefined();
  });

  it('is turned into a JPEG by a program beside the server; the first of two is the one shown', async () => {
    writeFileSync(join(dir, 'picture.jpg'), jpeg);
    const program = (name: string, body: string) => {
      const path = join(dir, name);
      writeFileSync(path, `#!/bin/sh\n${body}\n`);
      chmodSync(path, 0o755);
      return path;
    };
    const two = program('two', `cp '${dir}/picture.jpg' out-1.jpg; echo no > out-2.jpg`);
    expect(Buffer.from(await heifToJpeg(new Uint8Array(20), two)).equals(jpeg)).toBe(true);
    await expect(heifToJpeg(new Uint8Array(20), program('none', 'exit 0'))).rejects.toMatchObject({
      reason: 'conversion_failed',
    });
    await expect(heifToJpeg(new Uint8Array(20), join(dir, 'absent'))).rejects.toMatchObject({
      reason: 'converter_missing',
      message: words.parse.photoConverterMissing,
    });
    // One that says it is larger than any photograph is not handed to it.
    const huge = new Uint8Array(Buffer.concat([box('heic\0\0\0\0mif1'), ispe(60_000, 60_000)]));
    await expect(heifToJpeg(huge, two)).rejects.toMatchObject({ reason: 'conversion_too_large' });
  });

  it('taken on its side is kept upright', async () => {
    const exif = Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0', 'latin1');
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, exif.length + 2]), exif]);
    const turned = new Uint8Array(Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]));
    expect([heldAs(turned), heldAs(new Uint8Array(jpeg))]).toEqual([6, 1]);
    const sink = new FigureSink();
    const line = await sink.add(turned, { force: true });
    const kept = sink.media.get(line!.figure!.hash)!;
    expect([kept.width, kept.height, heldAs(kept.data)]).toEqual([200, 300, 1]);
    // One that is upright is kept byte for byte.
    const same = await sink.add(new Uint8Array(jpeg), { force: true });
    expect(Buffer.from(sink.media.get(same!.figure!.hash)!.data).equals(jpeg)).toBe(true);
  });
});

describe('a file of data', () => {
  it('that lists records is a table, with a column for each field most of them have', async () => {
    const parsed = await read(
      'moorings.json',
      JSON.stringify({
        harbour: 'North',
        moorings: [
          { id: 'A1', place: { pier: 'A', depth: 3.5 }, names: { en: 'Heron' }, tags: ['deep', 'lit'] },
          { id: 'B2', place: { pier: 'B', depth: 7 }, names: { ko: '해오라기' }, tags: [], free: true },
        ],
        chief: { name: 'Vale', since: 2021 },
        readings: Array.from({ length: 60 }, (_, i) => i / 10),
      }),
    );
    expect(said(parsed)).toEqual([
      'harbour: North',
      '# moorings',
      '| id | pier | depth | en | ko | tags | free |',
      '| A1 | A | 3.5 | Heron |  | deep, lit |  |',
      '| B2 | B | 7 |  | 해오라기 |  | true |',
      '# chief',
      'name: Vale',
      'since: 2021',
      'readings: [60]',
    ]);
  });

  it('whose records are writing is a part for each, under its name', async () => {
    const body = `${'The kiln is opened only when it is cold to the hand. '.repeat(8)}\n\nAsk Vale.`;
    const parsed = await read(
      'posts.json',
      JSON.stringify([
        { id: 1, title: 'Opening the kiln', body },
        { id: 2, title: 'Glaze shelf', body: '<p>Shelf <b>two</b>.</p><p>Not three.</p>' },
      ]),
    );
    expect(said(parsed)).toEqual([
      '# Opening the kiln',
      'id: 1',
      body.split('\n')[0]!.trim(),
      'Ask Vale.',
      '# Glaze shelf',
      'id: 2',
      'Shelf two.',
      'Not three.',
    ]);
  });

  it('is read line by line where it is written so, and as text where it is broken', async () => {
    const lines = await read('log.jsonl', '{"day":"Mon","tide":3.1}\n{"day":"Tue","tide":3.4}\n{"day":"W');
    expect(said(lines)).toEqual(['| day | tide |', '| Mon | 3.1 |', '| Tue | 3.4 |', '{"day":"W']);
    expect(said(await read('settings.json', '// where\n{ "pier": "A" }'))).toEqual(['// where', '{ "pier": "A" }']);
  });

  it('in XML is the same, and writing in XML is its words', async () => {
    const parsed = await read(
      'air.xml',
      '<?xml version="1.0"?><response><header><code>00</code></header><items><item no="1"><place>North</place><dust>45</dust></item><item no="2"><place>South</place><dust>51</dust></item></items></response>',
    );
    expect(said(parsed)).toEqual([
      '# header',
      'code: 00',
      '# items',
      '| no | place | dust |',
      '| 1 | North | 45 |',
      '| 2 | South | 51 |',
    ]);
    const article = await read(
      'a.xml',
      '<article>\n<title>Kilns</title>\n<p>A kiln is <i>very</i> hot.</p>\n</article>',
    );
    expect(said(article).join('\n')).toContain('A kiln is very hot.');
  });
});

describe('a manual in another markup', () => {
  it('of reStructuredText keeps its headings, tables and what its directives say', async () => {
    const parsed = await read(
      'mooring.rst',
      [
        'Harbour',
        '=======',
        '',
        '.. _fees:',
        '',
        'Fees and',
        '--------',
        '',
        'A boat pays by its length, in steps of',
        '5. See :ref:`fees` or ``moor --pier <name>``.',
        '',
        '+------+---------------+',
        '| Pier | Used for      |',
        '+======+===============+',
        '| A    | Fishing boats |',
        '|      | and yachts    |',
        '+------+---------------+',
        '',
        '.. versionadded:: 3.2',
        '   Night fees.',
        '',
        '.. a remark to the writer',
      ].join('\n'),
    );
    expect(said(parsed)).toEqual([
      '# Harbour',
      '## Fees and',
      'A boat pays by its length, in steps of 5. See Fees and or moor --pier <name>.',
      '| Pier | Used for |',
      '| A | Fishing boats and yachts |',
      'Added in 3.2: Night fees.',
    ]);
  });

  it('of AsciiDoc keeps its cells in rows, however its lines are broken', async () => {
    const parsed = await read(
      'mooring.adoc',
      [
        '= Harbour',
        ':port: 4100',
        '',
        '[options="header"]',
        '|===',
        '|Pier |Used for',
        '',
        '|A',
        '|Fishing boats',
        '|B |Ferries and',
        'the tug',
        '|===',
        '',
        '-p <port>::',
        '--port <port>::',
        'Listens on {port}.',
        '',
        '* One *bold* item',
      ].join('\n'),
    );
    expect(said(parsed)).toEqual([
      '# Harbour',
      '| Pier | Used for |',
      '| A | Fishing boats |',
      '| B | Ferries and the tug |',
      '-p <port>, --port <port>: Listens on 4100.',
      '- One bold item',
    ]);
  });

  it('of Org and of a notebook: its text, its programs, and the tables they printed', async () => {
    const org = await read(
      'a.org',
      '#+title: Tides\n* TODO Measure :work:\n| Day | High |\n|-----+------|\n| Mon | 3.1 |\n',
    );
    expect(said(org)).toEqual(['# Tides', '# Measure (TODO)', '| Day | High |', '| Mon | 3.1 |']);
    const book = await read(
      'tides.ipynb',
      JSON.stringify({
        nbformat: 4,
        metadata: { language_info: { name: 'python' } },
        cells: [
          { cell_type: 'markdown', source: ['# Tides\n', 'Measured **twice** a day.'] },
          {
            cell_type: 'code',
            source: 'tides.head()',
            outputs: [
              {
                data: {
                  'text/html': [
                    '<style>x{}</style><table><tr><th>day</th><th>tide</th></tr><tr><td>Mon</td><td>3.1</td></tr></table>',
                  ],
                  'text/plain': 'day',
                },
              },
            ],
          },
          { cell_type: 'code', source: 'print(1)', outputs: [{ name: 'stdout', text: ['1\n'] }] },
        ],
      }),
    );
    expect(said(book)).toEqual([
      '# Tides',
      'Measured twice a day.',
      '```python\ntides.head()\n```',
      '| day | tide |',
      '| Mon | 3.1 |',
      '```python\nprint(1)\n```',
      '```\n1\n```',
    ]);
  });
});

describe('a file that is not what it is called', () => {
  it.each<[string, string, FileFormat]>([
    [
      'report.xls',
      '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><table><tr><td>1</td></tr></table></html>',
      'html',
    ],
    ['report.xls', '<meta charset="utf-8"><table border=1><tr><td>1</td></tr></table>', 'html'],
    ['report.xls', '\ufeffPier\tBoats\nA\t12\n', 'tsv'],
    ['report.xls', '<?xml version="1.0"?>\n<?mso-application progid="Excel.Sheet"?>\n<Workbook/>', 'xls'],
    [
      'page.doc',
      'MIME-Version: 1.0\r\nSubject: Exported\r\nContent-Type: multipart/related; boundary="b"\r\n\r\n--b',
      'mht',
    ],
    ['letter.doc', '<?xml version="1.0"?>\n<?mso-application progid="Word.Document"?>\n<w:wordDocument/>', 'doc'],
    ['picture.xml', '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>', 'image'],
    ['README', 'How to open the kiln\n', 'txt'],
    ['export', '[{"pier":"A"}]\n', 'json'],
  ])('%s that begins %j is read as %s', (name, data, format) => {
    expect(detectFormat(bytes(data), name)).toBe(format);
  });

  it('gives a sheet "saved as Excel" by a web page its table', async () => {
    const parsed = await read(
      'report.xls',
      '<html><body><table><tr><th>Pier</th><th>Boats</th></tr><tr><td>A</td><td>1,200</td></tr></table></body></html>',
    );
    expect(said(parsed)).toEqual(['| Pier | Boats |', '| A | 1,200 |']);
  });
});

describe('an archive', () => {
  const limits: UnpackLimits = { files: 5, fileBytes: 1 << 20, totalBytes: 1 << 21, ratio: 200 };
  const zip = (name: string, data: Uint8Array | string) => makeZip([{ name, data }]);
  const names = (u: ReturnType<typeof unpack>) => u.members.map((m) => m.path);

  it('in an archive is opened in its place, and no deeper than people pack them', () => {
    const inner = makeZip([
      { name: 'b.txt', data: 'b' },
      { name: 'c.zip', data: zip('c.txt', 'c') },
    ]);
    const outer = makeZip([
      { name: 'a.txt', data: 'a' },
      { name: 'more/inner.zip', data: inner },
      { name: 'd.txt', data: 'd' },
    ]);
    expect(names(unpack(outer, 'all.zip', limits))).toEqual([
      'a.txt',
      'more/inner.zip/b.txt',
      'more/inner.zip/c.zip/c.txt',
      'd.txt',
    ]);
    const deep = zip('1.zip', zip('2.zip', zip('3.zip', zip('4.txt', 'x'))));
    expect(unpack(deep, 'deep.zip', limits)).toEqual({
      members: [],
      skipped: [{ name: '3.zip', why: words.parse.archiveNested, reason: 'nested' }],
    });
  });

  it('keeps to one limit for all that is in it, however it is packed', () => {
    const three = makeZip([1, 2, 3].map((n) => ({ name: `${n}.txt`, data: String(n) })));
    const outer = makeZip([
      { name: 'one.zip', data: three },
      { name: 'two.zip', data: three },
    ]);
    const files = unpack(outer, 'all.zip', limits);
    expect(files.members).toHaveLength(5);
    expect(files.skipped).toEqual([{ name: '3.txt', why: words.parse.archiveTooMany(2), reason: 'tooMany' }]);
    // Ten of 300 kB in archives of their own weigh more than the whole may.
    const heavy = makeZip(
      Array.from({ length: 4 }, (_, i) => ({
        name: `${i}.zip`,
        data: makeZip([{ name: 'x.txt', data: Buffer.alloc(700_000, `${i}`), deflate: true }]),
      })),
    );
    const weighed = unpack(heavy, 'heavy.zip', { ...limits, ratio: 100_000 });
    expect(weighed.members).toHaveLength(2);
    expect(weighed.skipped.map((s) => s.reason)).toEqual(['bomb', 'bomb']);
  });

  const tarEntry = (name: string, data: string, kind = '0') => {
    const body = Buffer.from(data);
    const head = Buffer.alloc(512);
    head.write(name, 0, 100, 'utf8');
    head.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 'latin1');
    head.write(kind, 156, 'latin1');
    head.write('ustar\x0000', 257, 'latin1');
    return Buffer.concat([head, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
  };

  it('of Unix is opened, packed or not, its long names whole', () => {
    const long = `${'규정/'.repeat(30)}개정 이유.txt`;
    const record = ` path=${long}\n`;
    let size = Buffer.byteLength(record);
    size += String(size + String(size).length).length;
    const tar = Buffer.concat([
      tarEntry('docs/', '', '5'),
      tarEntry('docs/a.txt', 'alpha'),
      tarEntry('PaxHeader', `${size}${record}`, 'x'),
      tarEntry('cut-off-name', 'beta'),
      tarEntry('docs/.hidden', 'no'),
      Buffer.alloc(1024),
    ]);
    for (const [name, data] of [
      ['a.tar', tar],
      ['a.tgz', gzipSync(tar)],
    ] as const) {
      expect(detectFormat(new Uint8Array(data), name)).toBe('tar');
      expect(names(unpack(new Uint8Array(data), name, limits))).toEqual(['docs/a.txt', long]);
    }
    const one = unpack(new Uint8Array(gzipSync('day,tide\nMon,3.1\n')), 'tides.csv.gz', limits);
    expect(one.members.map((m) => [m.name, Buffer.from(m.data).toString()])).toEqual([
      ['tides.csv', 'day,tide\nMon,3.1\n'],
    ]);
    // A few bytes that unpack to more than the whole may weigh are left packed.
    const bomb = unpack(new Uint8Array(gzipSync(Buffer.alloc(8 << 20))), 'zeros.txt.gz', limits);
    expect(bomb).toMatchObject({ members: [], skipped: [{ reason: 'bomb' }] });
  });

  it('of mail is a mail for each in it, called by its subject', () => {
    const box = bytes(
      [
        'From vale@example.org Mon Dec 28 10:00:00 2026',
        'From: vale@example.org',
        'Subject: =?utf-8?B?7KCc7JWI?= /',
        ' pier B',
        '',
        'First.',
        '>From the pier it looks fine.',
        'From here on, too.',
        '',
        'From kim@example.org Tue Dec 29 11:00:00 2026',
        'From: kim@example.org',
        '',
        'Second.',
        '',
      ].join('\n'),
    );
    expect(detectFormat(box, 'archive')).toBe('mbox');
    const { members } = unpack(box, 'archive.mbox', limits);
    expect(members.map((m) => m.name)).toEqual(['제안 pier B.eml', 'mail 2.eml']);
    const first = Buffer.from(members[0]!.data).toString();
    expect(first).toContain('\nFrom the pier it looks fine.\nFrom here on, too.');
    expect(first).not.toContain('Second.');
    expect(detectFormat(members[0]!.data, members[0]!.name)).toBe('eml');
    const cut = unpack(box, 'archive.mbox', { ...limits, files: 1 });
    expect(cut.skipped).toEqual([{ name: 'mail 2.eml', why: words.parse.archiveTooMany(1), reason: 'tooMany' }]);
  });

  it('of one mail, saved under the name of a mail, is that mail', async () => {
    const one = 'From vale@example.org Mon Dec 28 10:00:00 2026\nFrom: vale@example.org\nSubject: Pier B\n\nFirst.\n';
    expect(detectFormat(bytes(one), 'pier.eml')).toBe('eml');
    expect((await parseFile(bytes(one), 'eml')).lines.map((l) => l.text).join('\n')).toContain('First.');
    const two = `${one}\nFrom kim@example.org Tue Dec 29 11:00:00 2026\nFrom: kim@example.org\n\nSecond.\n`;
    expect(detectFormat(bytes(two), 'pier.eml')).toBe('mbox');
  });

  it('attached to a mail is opened as one sent by itself is', () => {
    const files = [{ name: 'plans.zip', path: 'plans.zip', data: zip('plan.txt', 'x') }];
    expect(openArchives(files, limits).members.map((m) => m.path)).toEqual(['plans.zip/plan.txt']);
  });
});
