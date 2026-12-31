// Code and settings as files hold them, read with their lines and how far each is set in (parse/html.ts, parse/settings.ts).
import { describe, expect, it } from 'vitest';
import { detectFormat, parseFile } from '../src/parse/index.ts';
import { segmentFile } from '../src/segment/segmenter.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const page = async (body: string) =>
  (await parseFile(bytes(`<html><body><main>${body}</main></body></html>`), 'html')).lines.map((l) => l.text);

describe('code in a web page', () => {
  it('is read as it stands, by whichever way the page marks it as code', async () => {
    const run = '```\ndef light(lamp):\n    if lamp.oil:\n        lamp.burn()\n```';
    const code =
      '<span class="k">def</span> light(lamp):\n    <span class="k">if</span> lamp.oil:\n        lamp.burn()\n';
    expect(await page(`<pre><code>${code}</code></pre>`)).toEqual([run]);
    expect(await page(`<pre><code class="hljs language-python">${code}</code></pre>`)).toEqual([
      run.replace('```', '```python'),
    ]);
    expect(
      await page(`<div class="highlight-python notranslate"><div class="highlight"><pre>${code}</pre></div></div>`),
    ).toEqual([run]);
    expect(await page(`<div class="highlight highlight-source-python"><pre>${code}</pre></div>`)).toEqual([
      run.replace('```', '```python'),
    ]);
  });

  it('is read without the numbers of its lines, in a cell beside it or before each', async () => {
    const code = ['```\nlamp:\n  oil: 3\n```'];
    expect(
      await page('<table><tr><td class="gutter"><pre>1\n2</pre></td><td><pre>lamp:\n  oil: 3</pre></td></tr></table>'),
    ).toEqual(code);
    expect(
      await page(
        '<pre><code><div><span class="line-number">1</span>lamp:</div><div><span class="line-number">2</span>  oil: 3</div></code></pre>',
      ),
    ).toEqual(code);
  });

  it('is not what a page only sets as typed: a letter, a standard, a poem', async () => {
    expect(await page('<pre>1.  Scope\n\n   This text is\n   set as typed.</pre>')).toEqual([
      '1. Scope',
      'This text is',
      'set as typed.',
    ]);
  });

  it('is fenced by more marks than it holds itself', async () => {
    expect(await page('<pre><code>```sh\nlight\n```</code></pre>')).toEqual(['````\n```sh\nlight\n```\n````']);
  });
});

describe('settings', () => {
  const read = async (text: string, name: string) => {
    const format = detectFormat(bytes(text), name)!;
    expect(format).toBe('settings');
    return segmentFile(await parseFile(bytes(text), format)).segments;
  };

  it('say what belongs to what by how far a line is set in', async () => {
    const yaml = '# 등대 둘\nlamps:\n  east:\n    port: 80\n\n  west:\n    port: 81\n';
    const [part, ...more] = await read(yaml, 'lamps.yaml');
    expect(more).toEqual([]);
    expect(part!.label).toBe('lamps');
    expect(part!.text).toBe(`lamps\n\`\`\`\n${yaml.trim()}\n\`\`\``);
  });

  it('are cut where a part begins, with the remark above it, and never inside one', async () => {
    const part = (name: string) =>
      [`# ${name}의 등대`, `[${name}]`, ...Array.from({ length: 40 }, (_, i) => `lamp_${i} = "olive oil, ${i}"`)].join(
        '\n',
      );
    const cut = await read(['east', 'west', 'north'].map(part).join('\n\n'), 'lamps.toml');
    expect(cut.map((s) => s.label)).toEqual(['east', 'west', 'north']);
    for (const s of cut) expect(s.text.split('\n')[2]).toBe(`# ${s.label}의 등대`);
  });
});
