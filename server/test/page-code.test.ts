// Code on a page while the page is written and checked (compile/write/page-code.ts), and what reads a finished page.
import { describe, expect, it } from 'vitest';
import { mendTables } from '../src/compile/amend.ts';
import { claimsOf } from '../src/compile/change.ts';
import { units } from '../src/compile/markup.ts';
import { withoutEmptyHeadings } from '../src/compile/shape.ts';
import { withWhole } from '../src/compile/whole.ts';
import { inheritCites } from '../src/compile/write/lines.ts';
import { pageCode } from '../src/compile/write/page-code.ts';
import { aside } from '../src/util/code.ts';

const MANIFEST = [
  'kind: Lamp',
  'spec:',
  '  # relit at dusk',
  '  relight: always',
  '  wicks:',
  '  - name: main',
  '    oil: 3',
];
const SOURCES = [
  {
    id: 'seg_a',
    text: ['A lamp is set out in a file.', '```yaml', ...MANIFEST, '```', 'It burns all night.'].join('\n'),
  },
  { id: 'seg_b', text: 'Show the lamps with lampctl get lamps\nand put one out with lampctl douse main.' },
];
const fenced = (lines: string[], lang = '') => [`\`\`\`${lang}`, ...lines, '```'].join('\n');
const settled = (written: string, sources = SOURCES) => {
  const code = pageCode(sources);
  const text = code.settle(written, sources);
  return { code, text, shown: code.back(text) };
};

describe('a block a writer puts on a page', () => {
  it('is shown as its source has it: the indents, a remark cut short, a line left out, none added', () => {
    const { shown, code } = settled(
      [
        'The lamp here is lit again whenever it goes out, at any hour of the night, by whoever is on watch:',
        '```yaml',
        'kind: Lamp',
        'spec:',
        '# relit',
        'relight: always',
        'colour: red',
        'wicks:',
        '- name: main',
        'oil: 3',
        '```[S2]',
        'More.',
      ].join('\n'),
    );
    expect(shown).toBe(
      `The lamp here is lit again whenever it goes out, at any hour of the night, by whoever is on watch:[S1]\n\n${fenced(MANIFEST, 'yaml')}\n\nMore.`,
    );
    expect(code.dropped()).toBe(0);
  });

  it('is the one of two that differ only in their empty lines that it is', () => {
    const [works, fails] = [
      ['<p>', 'one', '</p>'],
      ['<p>', '', 'one', '', '</p>'],
    ];
    const sources = [{ id: 'seg_a', text: `This works:\n${fenced(works!)}\nThis does not:\n${fenced(fails!)}` }];
    expect(settled(`${fenced(fails!)}\n\n${fenced(works!)}`, sources).shown).toBe(
      `${fenced(fails!)}\n\n${fenced(works!)}`,
    );
  });

  it('takes the part of the source it takes, and the marks a writer put inside it go', () => {
    const { shown } = settled(fenced(['wicks: [S1]', '- name: main [S1]', '  oil: 3']));
    expect(shown).toBe(fenced(['wicks:', '- name: main', '  oil: 3'], 'yaml'));
  });

  it('stays as it was put together where every line of it stands in a passage, and goes where one does not', () => {
    const { shown, code } = settled(
      `To see them:\n${fenced(['lampctl get lamps', '# …', 'lampctl douse main'], 'sh')}\n\nOr so:\n${fenced(['lampctl light --all'], 'sh')}`,
    );
    expect(shown).toBe(`To see them:\n\n${fenced(['lampctl get lamps', '# …', 'lampctl douse main'], 'sh')}\n\nOr so:`);
    expect(code.dropped()).toBe(1);
  });

  it('ends where its fence does, whatever was written on behind it', () => {
    const { shown } = settled(
      `To see them:\n${fenced(['lampctl get lamps'])}[S2] One is put out so:\n${fenced(['lampctl douse main'])}[S2]`,
    );
    expect(shown).toBe(
      `To see them:\n\n${fenced(['lampctl get lamps'])}\n\nOne is put out so:\n\n${fenced(['lampctl douse main'])}`,
    );
  });

  it('is a line that no check weighs, cites or counts', () => {
    const { text } = settled(`Lamps:\n${fenced(MANIFEST)}`);
    const lines = text.split('\n');
    expect(units(text).map((u) => u.text)).toEqual(['Lamps:']);
    expect(inheritCites(lines, SOURCES.slice(0, 1))).toEqual(lines);
    expect(withoutEmptyHeadings(`## Lamps\n\n${lines[2]}`)).toBe(`## Lamps\n\n${lines[2]}`);
  });

  it('counts for what its passages say, and its passage is cited where it is led to', () => {
    const { code, text } = settled(`The file:\n${fenced(MANIFEST)}\n\n${fenced(['lampctl get lamps'])}\n\n## Next`);
    expect(code.told(text)).toContain('    oil: 3 [@seg_a]');
    expect(code.told(text)).toContain('lampctl get lamps [@seg_b]');
    const led = code.led(text, () => false);
    expect(led.text.split('\n')[0]).toBe('The file:[@seg_a][@seg_b]');
    expect(led.put[0]).toEqual({ line: 'The file:[@seg_a]', id: 'seg_a', quote: 'kind: Lamp' });
    expect(code.led(text, () => true).text).toBe(text);
  });

  it('is set in with the item it stands under, as long as there is one', () => {
    const { code, text } = settled('1. Look:\n   ```sh\n   lampctl get lamps\n   ```\n2. Go.');
    expect(code.back(text)).toBe('1. Look:\n\n   ```sh\n   lampctl get lamps\n   ```\n\n2. Go.');
    expect(code.back(text.replace('1. Look:', 'Look.'))).toContain('Look.\n\n```sh\nlampctl get lamps\n```');
  });

  it('gives nobody’s address, and leaves out the line that gives somebody’s', () => {
    const text = [
      '```',
      'git clone git@example.org:lamps.git',
      'mail lamp@example.com',
      'mail hana.kim@lamps.co.kr', // secret-scan: allow
      '```',
    ];
    expect(settled(text.join('\n'), [{ id: 'seg_a', text: text.join('\n') }]).shown).toBe(
      fenced(['git clone git@example.org:lamps.git', 'mail lamp@example.com']),
    );
  });
});

describe('the code a page leaves out', () => {
  const owed = [
    {
      id: 'seg_a',
      text: [
        'Relighting',
        'A lamp that goes out is lit again. Set it so:',
        fenced(MANIFEST, 'yaml'),
        'This does not light it again:',
        fenced(['relight: never', 'wicks: []', 'shade: true']),
        'See how it stands with lampctl:',
        fenced(['lampctl get lamps']),
      ].join('\n'),
    },
  ];
  const completed = (page: string) => {
    const code = pageCode(owed);
    const held = code.hold(page);
    const { text, put } = code.completed(held, owed);
    expect(code.completed(text, owed).text).toBe(text);
    return { shown: code.back(text), put };
  };

  it('is put after the line that leads to it, or under the words that lead to it in the passage', () => {
    const { shown, put } = completed(
      '## Relighting\n\nA lamp that goes out is lit again[@seg_a]. `lampctl get lamps` shows it[@seg_a].\n\nIt burns oil.',
    );
    expect(shown).toBe(
      [
        '## Relighting',
        '',
        'A lamp that goes out is lit again[@seg_a]. `lampctl get lamps` shows it[@seg_a].',
        '',
        fenced(MANIFEST, 'yaml'),
        '',
        'This does not light it again:[@seg_a]',
        '',
        fenced(['relight: never', 'wicks: []', 'shade: true']),
        '',
        'It burns oil.',
      ].join('\n'),
    );
    expect(put.map((x) => x.quote)).toEqual(['This does not light it again:']);
  });

  it('stands within an item and after a table, and is not put where the page has it or says nothing of the passage', () => {
    expect(completed('- A lamp that goes out is lit again: set it so[@seg_a]\n- Next').shown).toContain(
      `so[@seg_a]\n\n  ${fenced(MANIFEST, 'yaml').replaceAll('\n', '\n  ')}\n\n`,
    );
    const table = '| Lamp | Lit again |\n|---|---|\n| main | always[@seg_a] |\n| side | never[@seg_a] |';
    expect(completed(table).shown).toContain(
      `never[@seg_a] |\n\nA lamp that goes out is lit again. Set it so:[@seg_a]\n\n${fenced(MANIFEST, 'yaml')}`,
    );
    expect(completed('A page about oil.').shown).toBe('A page about oil.');
  });
});

describe('programs that are much alike', () => {
  const lamp = (name: string, ...more: string[]) => [
    'kind: Lamp',
    'metadata:',
    `  name: ${name}`,
    'spec:',
    '  wicks: 2',
    ...more,
  ];
  const kinds = [lamp('always', '  relight: always'), lamp('once', '  relight: never', '  hours: 1'), lamp('wary')];
  const text = [
    'Kinds of lamp',
    'A lamp that is always lit again:',
    fenced(kinds[0]!, 'yaml'),
    'A lamp that burns once, for an hour, and is then left as it is:',
    fenced(kinds[1]!, 'yaml'),
    'A lamp of the third kind says nothing:',
    fenced(kinds[2]!, 'yaml'),
  ].join('\n');
  const owed = [{ id: 'seg_a', text }];

  it('are each shown, though most lines of one stand in another', () => {
    const code = pageCode(owed);
    const page = [
      'A lamp that is always lit again:[@seg_a]',
      '',
      fenced(kinds[0]!, 'yaml'),
      '',
      'A lamp that burns once, for an hour, and is then left as it is:[@seg_a]',
      '',
      'A lamp of the third kind says nothing:[@seg_a]',
      '',
      fenced(kinds[2]!, 'yaml'),
    ];
    const { text: shown, put } = code.completed(code.hold(page.join('\n')), owed);
    expect(code.back(shown)).toBe([...page.slice(0, 6), fenced(kinds[1]!, 'yaml'), '', ...page.slice(6)].join('\n'));
    expect(put).toEqual([]);
    expect(code.completed(shown, owed).text).toBe(shown);
  });

  it('are one where they stand in two sources, and one of which a line or two is shown is shown whole', () => {
    const other = [...owed, { id: 'seg_b', text: `Again\nSet it so:\n${fenced(lamp('always', '  relight: always'))}` }];
    const code = pageCode(other);
    const page = code.hold(`A lamp that is always lit again:[@seg_a][@seg_b]\n\n${fenced(kinds[0]!, 'yaml')}`);
    expect(code.completed(page, [other[1]!]).text).toBe(page);
    const [one] = [pageCode([owed[0]!])];
    const part = one!.hold(`It burns for an hour:[@seg_a]\n\n${fenced(['  relight: never', '  hours: 1'])}`);
    expect(one!.back(one!.completed(part, owed).text)).toContain(
      `It burns for an hour:[@seg_a]\n\n${fenced(kinds[1]!, 'yaml')}`,
    );
  });
});

describe('the place of a program', () => {
  const [first, second] = [
    ['lampctl light main', 'lampctl get lamps'],
    ['lampctl trim main', 'lampctl fill main'],
  ];
  const sources = [
    {
      id: 'seg_a',
      text: [
        'Lighting',
        'Lamps are lit with lampctl light. Here is how:',
        fenced(first!, 'sh'),
        'A lit lamp is looked after by the watch.',
        'Trim the wick before you fill the lamp, never after:',
        fenced(second!, 'sh'),
      ].join('\n'),
    },
  ];
  const [a, b, c] = [
    'Lamps are lit with lampctl light.[@seg_a]',
    'A lit lamp is looked after by the watch.[@seg_a]',
    'Trim the wick before you fill the lamp, never after.[@seg_a]',
  ];
  const placed = (page: string, theirs = () => false) => {
    const code = pageCode(sources);
    const { text, cut } = code.placed(code.hold(page), theirs);
    expect(code.placed(text, theirs).text).toBe(text);
    return { shown: code.back(text), cut };
  };
  const [one, two] = [fenced(first!, 'sh'), fenced(second!, 'sh')];

  it('is behind the sentence that leads to it, not behind the paragraph', () => {
    const page = `## Lighting\n\n${a} ${b} ${c}\n\n${one}\n\n${two}\n\n## Next`;
    const { shown, cut } = placed(page);
    expect(shown).toBe(`## Lighting\n\n${a}\n\n${one}\n\n${b} ${c}\n\n${two}\n\n## Next`);
    expect(cut).toEqual([{ line: `${a} ${b} ${c}`, parts: [a, `${b} ${c}`] }]);
    // A paragraph cited once, at its end, is cited in each of its parts.
    const once = [a, b, c].map((s) => s!.replace('[@seg_a]', ''));
    expect(placed(`${once.join(' ')}[@seg_a]\n\n${one}`).shown).toBe(
      `${once[0]}[@seg_a]\n\n${one}\n\n${once[1]} ${once[2]}[@seg_a]`,
    );
  });

  it('is left where a person put it, under an item, or where no sentence says what leads to it', () => {
    const page = `${a} ${b} ${c}\n\n${one}`;
    expect(placed(page, () => true).shown).toBe(page);
    expect(placed(`- ${page}`).cut).toEqual([]);
    expect(placed(`${b} It rests at noon.[@seg_a]\n\n${one}`).cut).toEqual([]);
  });
});

describe('a block on the page before', () => {
  it('stands as it is, but for a citation behind its fence', () => {
    const body = `The file:[@seg_a]\n${fenced(MANIFEST, 'yaml')}\n\n- one\n\n  ${fenced(['a', 'b']).replaceAll('\n', '\n  ')}`;
    const code = pageCode(SOURCES);
    const held = code.hold(body);
    expect(held.split('\n')).toHaveLength(6);
    expect(code.hold(body)).toBe(held);
    expect(code.back(held)).toBe(body);
    const long = 'A lamp that has gone out is lit again as its file says, at whatever hour of the night it is:';
    expect(code.back(code.hold(`${long}\n${fenced(MANIFEST)}[@seg_a]`))).toBe(`${long}[@seg_a]\n${fenced(MANIFEST)}`);
  });

  it('is renewed when its passage changed, whole where it was whole, and goes with a passage repealed', () => {
    const now = [...MANIFEST.slice(0, 3), '  relight: never', ...MANIFEST.slice(4), '  shade: true'];
    const was = [SOURCES[0]!];
    const code = pageCode([{ id: 'seg_c', text: fenced(now, 'yaml') }], was);
    const line = code.hold(fenced(MANIFEST, 'yaml'));
    expect(code.renewed(line).map(code.back)).toEqual([fenced(now, 'yaml')]);
    const gone = pageCode([SOURCES[1]!], was);
    expect(gone.renewed(gone.hold(fenced(MANIFEST, 'yaml')))).toEqual([]);
    expect(gone.renewed('A line.')).toEqual(['A line.']);
    const same = pageCode(SOURCES);
    const held = same.hold(fenced(MANIFEST, 'yaml'));
    expect(same.renewed(held)).toEqual([held]);
  });
});

describe('what reads a finished page', () => {
  const code = fenced(['# once a night', 'cat lamps |', '| grep main', 'steps:', '- one wick', '', '# done']);
  const page = `## Lamps\n\nThe watch does this:[@seg_b]\n${code}\n\nThen it rests until the morning comes.[@seg_b]`;

  it('takes no line of a program for a statement, a row, a heading or a list to come', () => {
    expect(units(page).map((u) => u.line)).toEqual([2, 13]);
    expect(claimsOf({ summary: '', body: page })).toHaveLength(2);
    expect(mendTables(page.split('\n')).join('\n')).toBe(page);
    expect(withoutEmptyHeadings(page)).toBe(page);
    expect(withWhole(page, { textOf: () => '1. one\n2. two' }).body).toBe(page);
  });

  it('puts code aside in a text that has some aside already', () => {
    const outer = aside('`a` and `b`');
    const inner = aside(`${outer.text} and \`c\``);
    expect(inner.back(inner.text)).toBe(`${outer.text} and \`c\``);
    expect(outer.back(inner.back(inner.text))).toBe('`a` and `b` and `c`');
  });
});
