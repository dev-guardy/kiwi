/** Programs that a Markdown file only sets in by four spaces (parse/indented.ts). */
import { describe, expect, it } from 'vitest';
import { withFences } from '../src/parse/indented.ts';
import { parseFile } from '../src/parse/index.ts';

const text = (...lines: string[]) => lines.join('\n');
const read = async (md: string) =>
  (await parseFile(new TextEncoder().encode(md), 'md')).lines.map((l) => ({ text: l.text, heading: l.heading }));

describe('a program only set in', () => {
  it('is given its fences, and its remarks are no headings of the page', async () => {
    const md = text(
      '# Lamps',
      '',
      'Install them:',
      '',
      '    # get the lamps',
      '    make lamps',
      '',
      '    ./lamps --port 80',
      '',
      'Done.',
    );
    expect(withFences(md)).toContain(text('```', '# get the lamps', 'make lamps', '', './lamps --port 80', '```'));
    const lines = await read(md);
    expect(lines.filter((l) => l.heading).map((l) => l.text)).toEqual(['Lamps']);
  });

  it('stands right under a heading, under an item as far in as its words, and behind a tab', () => {
    expect(withFences(text('### Light', '    lamps(on);'))).toBe(text('### Light', '```', 'lamps(on);', '```'));
    expect(withFences(text('1. Light them', '', '       make lamps', '', '2. Look'))).toBe(
      text('1. Light them', '', '   ```', '   make lamps', '   ```', '', '2. Look'),
    );
    expect(withFences(text('Run', '', '\tmake lamps'))).toBe(text('Run', '', '```', 'make lamps', '```'));
  });

  it('keeps ticks of its own inside longer ones', () => {
    expect(withFences(text('Type', '', '    cat > lamps.md <<END', '    ```', '    END'))).toContain(
      text('````', 'cat > lamps.md <<END', '```'),
    );
  });

  it('is not text somebody set in: items, a paragraph under an item, an address, a title in the middle', () => {
    const same = [
      text('- one', '', '    - two', '', '    The second paragraph of the item, which goes on for a while.'),
      text('* one', '    * two', '', '      What is said of two is said here at some length.'),
      text('보내는 곳', '', '    가람항 북쪽 부두 3번 창고', '    등대과'),
      text('', '                    Harbour License', '                 Version 2, January 2004', ''),
      text(
        'Note',
        '',
        '    The keeper lights the lamp an hour before dusk and writes it down',
        '    in the book of the harbour.',
      ),
    ];
    for (const md of same) expect(withFences(md)).toBe(md);
  });

  it('is left as it stands between fences, in a remark and in markup kept as typed', () => {
    const same = [
      text('```yaml', 'lamps:', '', '    port: 80', '```'),
      text('<!-- kept for later', '', '    <script src="lamps.js"></script> -->', '', 'After it.'),
      text('<pre>', 'lamps', '', '    port = 80', '</pre>'),
    ];
    for (const md of same) expect(withFences(md)).toBe(md);
  });
});
