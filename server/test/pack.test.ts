/**
 * Files that belong together (ingest/pack.ts): in an archive (ingest/together.ts) and in a folder dropped on the upload
 * page (web/src/pages/upload/gather.ts), which makes the same file of them.
 */
import { describe, expect, it } from 'vitest';
import { gathered } from '../../web/src/pages/upload/gather.ts';
import { together as togetherIn } from '../src/ingest/together.ts';
import type { Member } from '../src/parse/archive.ts';
import { parseFile } from '../src/parse/index.ts';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const member = (path: string, data: string | Uint8Array): Member => ({
  name: path.slice(path.lastIndexOf('/') + 1),
  path,
  data: typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data),
});
const text = (m: Member | undefined) => new TextDecoder().decode(m?.data);
const paths = (list: Member[]) => list.map((m) => m.path);
const uri = `data:image/png;base64,${PNG.toString('base64')}`;

const vault = [
  member(
    'vault/pump/Pump house.md',
    [
      '# Pump house',
      '',
      'The valve ![[valve 1.png|300]] and the plan ![from the quay](../img/plan.png "plan") again ![[valve 1.png]].',
      '',
      'Written as `![[valve 1.png]]`:',
      '```md',
      '![[plan.png]]',
      '```',
      'Not here: ![gone](img/gone.png) ![far](https://example.org/plan.png)',
      '',
    ].join('\n'),
  ),
  member('vault/files/valve 1.png', PNG),
  member('vault/img/plan.png', PNG),
  member('vault/img/unused.png', PNG),
  member('vault/Tides.md', 'High water at ten.\n'),
];

const together = (files: Parameters<typeof togetherIn>[0]) => togetherIn(files, 'notes.zip');

describe('a folder of notes', () => {
  it('keeps each picture in the note that shows it, and what no note shows as it is', () => {
    const out = together(vault);
    expect(paths(out)).toEqual(['vault/pump/Pump house.md', 'vault/img/unused.png', 'vault/Tides.md']);
    expect(text(out[0])).toBe(
      [
        '# Pump house',
        '',
        'The valve ![][valve 1.png] and the plan ![from the quay][plan.png] again ![][valve 1.png].',
        '',
        'Written as `![[valve 1.png]]`:',
        '```md',
        '![[plan.png]]',
        '```',
        'Not here: ![gone](img/gone.png) ![far](https://example.org/plan.png)',
        '',
        `[valve 1.png]: ${uri}`,
        `[plan.png]: ${uri}`,
        '',
      ].join('\n'),
    );
    expect(out[2]!.data).toEqual(vault[4]!.data);
  });

  it('is read with its pictures', async () => {
    const r = await parseFile(together(vault)[0]!.data, 'md');
    expect(r.lines.some((l) => l.text.includes('base64'))).toBe(false);
    expect(r.lines.map((l) => l.text).join('\n')).toContain('Written as ![[valve 1.png]]:');
  });

  it('finds a picture by the end of its path, but not one of two of a name', () => {
    const site = [
      member('docs/a.md', '![](/img/lamp.png)'),
      member('site/static/img/lamp.png', PNG),
      member('docs/b.md', '![](lost/door.png)'),
      member('x/door.png', PNG),
      member('y/door.png', PNG),
    ];
    expect(paths(together(site))).toEqual(['docs/a.md', 'docs/b.md', 'x/door.png', 'y/door.png']);
  });
});

describe('a page a browser saved', () => {
  it('has its pictures in it, and nothing of what lay beside it', () => {
    const out = together([
      member(
        'Harbour.html',
        '<h1>Harbour</h1><img class="a" src="./Harbour_files/quay.png" alt="The quay"><p>Text</p>',
      ),
      member('Harbour_files/quay.png', PNG),
      member('Harbour_files/logo.png', PNG),
      member('Harbour_files/site.js', 'go()'),
      member('Other.md', 'Lamps'),
    ]);
    expect(paths(out)).toEqual(['Harbour.html', 'Other.md']);
    expect(text(out[0])).toBe(`<h1>Harbour</h1><img class="a" src="${uri}" alt="The quay"><p>Text</p>`);
  });
});

describe('a paper in several files', () => {
  it('is one, without what it is made with', () => {
    const out = together([
      member(
        'paper/main.tex',
        '\\begin{document}\n\\input{parts/lamps}\n% \\input{parts/old}\n\\bibliography{all}\n\\end{document}\n',
      ),
      member('paper/parts/lamps.tex', '\\section{Lamps}\n\\includegraphics[width=3cm]{img/lamp}\n'),
      member('paper/parts/old.tex', '\\section{Old}\n'),
      member('paper/img/lamp.png', PNG),
      member('paper/main.bbl', '\\begin{thebibliography}{1}\\bibitem{a} A. Lamp.\\end{thebibliography}'),
      member('paper/all.bib', '@book{a}'),
      member('paper/style.sty', '%'),
      member('notes.txt', 'Lamps'),
    ]);
    expect(paths(out)).toEqual(['paper/main.tex', 'notes.txt']);
    expect(text(out[0])).toContain(`\\includegraphics[width=3cm]{${uri}}`);
    expect(text(out[0])).toContain('\\bibitem{a} A. Lamp.');
    expect(text(out[0])).not.toContain('\\section{Old}');
  });
});

describe('what a messenger exports', () => {
  const json = (v: unknown) => JSON.stringify(v);
  const at = (day: string, minute: number) =>
    String(Date.parse(`${day}T09:${String(minute).padStart(2, '0')}:00Z`) / 1000);
  const export_ = (more: Member[] = []) =>
    together([
      member(
        'team/users.json',
        json([
          { id: 'U1', name: 'mara', real_name: 'Mara Quill' },
          { id: 'U2', name: 'teo', profile: { real_name: 'Teo Lind' } },
        ]),
      ),
      member('team/channels.json', json([{ id: 'C1', name: 'harbour', purpose: { value: 'Cranes & lamps' } }])),
      member('team/integration_logs.json', '[]'),
      member(
        'team/harbour/2026-03-14.json',
        json([
          { type: 'message', subtype: 'channel_join', user: 'U2', text: '<@U2> has joined', ts: at('2026-03-14', 0) },
          {
            type: 'message',
            user: 'U1',
            text: 'Crane is back, <@U2>',
            ts: at('2026-03-14', 1),
            thread_ts: at('2026-03-14', 1),
          },
          {
            type: 'message',
            user: 'U2',
            text: 'See <https://example.org/plan|the plan> &amp; tell me',
            ts: at('2026-03-14', 5),
          },
        ]),
      ),
      member(
        'team/harbour/2026-03-15.json',
        json([{ type: 'message', user: 'U2', text: 'Good.', ts: at('2026-03-15', 2), thread_ts: at('2026-03-14', 1) }]),
      ),
      ...more,
    ]);

  it('is a source for each channel, by the names of people, an answer under what it answers', async () => {
    const out = export_();
    expect(paths(out)).toEqual(['team/harbour 2026-03~.json']);
    const kept = JSON.parse(text(out[0])) as {
      channel: string;
      purpose: string;
      messages: Array<Record<string, unknown>>;
    };
    expect(kept.channel).toBe('#harbour');
    expect(kept.purpose).toBe('Cranes & lamps');
    expect(kept.messages.map((m) => [m.from, m.text, m.reply ?? false])).toEqual([
      ['Mara Quill', 'Crane is back, @Teo Lind', false],
      ['Teo Lind', 'Good.', true],
      ['Teo Lind', 'See the plan (https://example.org/plan) & tell me', false],
    ]);
    const lines = (await parseFile(out[0]!.data, 'json')).lines.map((l) => l.text);
    expect(lines.some((l) => /^↳ \[\d\d:\d\d\] Teo Lind: Good\.$/.test(l))).toBe(true);
  });

  it('keeps its name when more is said', () => {
    const later = export_([
      member(
        'team/harbour/2026-04-01.json',
        json([{ type: 'message', user: 'U1', text: 'New month', ts: at('2026-04-01', 0) }]),
      ),
    ]);
    expect(paths(later)).toEqual(['team/harbour 2026-03~.json']);
    expect(text(later[0])).toContain('New month');
  });
});

describe('a conversation a phone hands out', () => {
  it('is called what its archive is', () => {
    const files = [
      member('_chat.txt', '[12/1/26, 9:02:11 AM] Mara Quill: The horn is mended'),
      member('horn.png', PNG),
    ];
    const out = togetherIn(files, 'WhatsApp Chat - Harbour.zip');
    expect(out.map((m) => m.name)).toEqual(['WhatsApp Chat - Harbour.txt', 'horn.png']);
  });
});

describe('a folder dropped on the upload page', () => {
  it('is sent as the archive of it would be taken in', async () => {
    const sent = await gathered(
      vault.map((m) => ({ path: m.path, file: new File([m.data as Uint8Array<ArrayBuffer>], m.name) })),
    );
    const taken = together(vault);
    expect(sent.map((p) => p.path)).toEqual(paths(taken));
    for (const [i, p] of sent.entries()) expect(await p.file.text()).toBe(text(taken[i]));
  });
});
