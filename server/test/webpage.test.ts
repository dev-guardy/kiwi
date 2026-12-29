/**
 * What a page of the web says by how it is set (parse/html.ts, parse/table.ts): numbers its lists count by, figures set
 * high, lines stacked in a cell, and the words of a cell with a link in them. Invented pages.
 */
import { describe, expect, it } from 'vitest';
import { countedAs, htmlLines } from '../src/parse/html.ts';
import { raised, withoutRaised } from '../src/util/raised.ts';

const text = async (html: string) => (await htmlLines(html)).lines.map((l) => l.text);

describe('what a site puts round a page', () => {
  it('is no line of it', async () => {
    const page = `<main><h1>등대</h1><p>등대는 불을 켠다.</p>
      <span class="mw-editsection">[편집]</span>
      <ul><li><a hreflang="fr" href="/fr">Français</a></li><li><a hreflang="de" href="/de">Deutsch</a></li></ul>
      <div class="after"><span class="wb-langlinks-edit wb-langlinks-link"><a href="/edit">링크 편집</a></span></div></main>`;
    expect((await text(page)).join('\n')).not.toMatch(/편집|Français|Deutsch/);
    expect((await text(page)).join('\n')).toContain('등대는 불을 켠다.');
  });
});

describe('a list of a page', () => {
  it('is numbered as the page numbers it', async () => {
    expect(await text('<ol><li>불을 켠다</li><li>장부를 적는다</li></ol>')).toEqual([
      '1) 불을 켠다',
      '2) 장부를 적는다',
    ]);
    expect(await text('<ol type="a" start="3"><li>유리</li><li value="7">기름</li></ol>')).toEqual([
      'c) 유리',
      'g) 기름',
    ]);
    expect([1, 4, 9, 26, 27].map((n) => countedAs(n, 'a'))).toEqual(['a', 'd', 'i', 'z', 'aa']);
    expect([1, 4, 9, 14, 40].map((n) => countedAs(n, 'I'))).toEqual(['I', 'IV', 'IX', 'XIV', 'XL']);
  });

  it('goes on after a list inside one of its items', async () => {
    const lines = await text('<ol><li>켜기<ul><li>해가 질 때</li></ul></li><li>끄기</li></ol>');
    expect(lines[0]).toBe('1) 켜기');
    expect(lines.at(-1)).toBe('2) 끄기');
  });
});

describe('a heading of a page', () => {
  it('keeps its number apart from its name, each in an element of its own', async () => {
    const rule = (name: string) => `<h3><span class="no">Rule 6<span class="where">N.H.</span></span>${name}</h3>`;
    expect(await text(rule('<span class="name">Late returns</span>'))).toEqual(['Rule 6 N.H. Late returns']);
    expect(await text('<h2><span>제3장</span><span>유리 보관</span></h2>')).toEqual(['제3장 유리 보관']);
    expect(await text('<h2><span>2.</span><span>Oil</span></h2>')).toEqual(['2. Oil']);
    expect(await text('<h2><span>PART IV</span><span>Lamps</span></h2>')).toEqual(['PART IV Lamps']);
    expect(await text('<h2><a href="#n4">F4</a>Rule 6B<span>Lamps</span></h2>')).toEqual(['F4 Rule 6B Lamps']);
  });

  it('is left as it is written where a word goes on', async () => {
    expect(await text('<h2><span class="a">Lamp</span><span class="b">Light</span> 3<b>rd</b></h2>')).toEqual([
      'LampLight 3rd',
    ]);
    expect(await text('<h2>CO<sub>2</sub>Meter, 10<sup>4</sup>번</h2>')).toEqual(['CO2Meter, 10⁴번']);
    expect(await text('<h2><a href="#r"><span>제6조</span></a>에 따른 일</h2>')).toEqual(['제6조에 따른 일']);
    expect(await text('<h2>One<br>two</h2>')).toEqual(['One two']);
  });
});

describe('figures set high', () => {
  it('are written as such, by the element, the class or the style', async () => {
    expect(await text('<p>유리 35.2<sup>1)</sup>장, 10<sup>4</sup>번</p>')).toEqual(['유리 35.2¹⁾장, 10⁴번']);
    expect(await text('<p>넓이 12 m<span class="Superscript">2</span></p>')).toEqual(['넓이 12 m²']);
    expect(await text('<p>넓이 12 m<span style="font-size:7pt; vertical-align: super">2</span></p>')).toEqual([
      '넓이 12 m²',
    ]);
  });

  it('leave words set high as they are, and are left out by a reader of values', () => {
    expect(raised('st')).toBe('st');
    expect(raised('3,4')).toBe('³,⁴');
    expect(withoutRaised('35.2¹⁾')).toBe('35.2');
    expect(withoutRaised('12 m²')).toBe('12 m²');
  });
});

describe('a table of a page', () => {
  const table = (...rows: string[][]) =>
    `<table>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`;

  it('keeps the words of a cell together across a link in them', async () => {
    const rows = await text(table(['때', '일'], ['저녁', '<a href="/a">가람항</a>에 <b>들어온</b>다']));
    expect(rows[1]).toBe('| 저녁 | 가람항에 들어온다 |');
  });

  it('makes a row of each line where a cell stacks two values under two names', async () => {
    const rows = await text(table(['', '겨울', '여름'], ['불을 켠 시간<br>안개 낀 날', '14.2<br>9', '9.5<br>21']));
    expect(rows.slice(1)).toEqual(['| 불을 켠 시간 | 14.2 | 9.5 |', '| 안개 낀 날 | 9 | 21 |']);
  });

  it('does not take a share or a unit under its count for another', async () => {
    const share = await text(table(['', '겨울'], ['안개 낀 날<br>(전체 가운데)', '9<br>(10%)']));
    expect(share[1]).toBe('| 안개 낀 날 (전체 가운데) | 9 (10%) |');
    const range = await text(table(['', '기간'], ['가람항<br>남쪽', '2026.4.1.<br>~ 2026.9.30.']));
    expect(range).toHaveLength(2);
  });

  it('gives the name of a group a row of its own over the lines it is the name of', async () => {
    const rows = await text(table(['', '항구'], ['깊이(m)<br>가장 깊은 곳<br>가장 얕은 곳', '12.4<br>9.8']));
    expect(rows.slice(1).map((r) => r.replace(/\s+/g, ' '))).toEqual([
      '| 깊이(m) | |',
      '| 가장 깊은 곳 | 12.4 |',
      '| 가장 얕은 곳 | 9.8 |',
    ]);
  });
});

describe('what a saved page has around its content', () => {
  it('is left out where the page marks its content too: other languages, ways to edit, boxes of links', async () => {
    const lines = await text(
      `<main><header><h1>Lighthouse of Carrow</h1>
        <ul><li><a hreflang="fr" href="#">Français</a></li><li><a hreflang="ko" href="#">한국어</a></li></ul></header>
        <div role="navigation"><a href="#">Ports of the coast</a></div>
        <h2>The lamp<span class="mw-editsection">[edit]</span></h2>
        <p>It burns oil.<span class="sr-only"> opens in a new window</span></p>
        <ul><li><a href="#">Oil</a></li><li><a hreflang="fr" href="#">Le phare</a> (in French)</li></ul>
        <div class="box noprint">Help us to write more</div></main>`,
    );
    expect(lines).toEqual(['Lighthouse of Carrow', 'The lamp', 'It burns oil.', '- Oil', '- Le phare (in French)']);
  });

  it('reads a box of facts as a table though one of its rows holds a table of its own', async () => {
    const lines = await text(
      `<table><tr><th colspan="2">Carrow Light</th></tr><tr><td>Height</td><td>31 m</td></tr>
        <tr><td>Place</td><td><table><tr><td>map</td></tr></table></td></tr>
        <tr><td>Built</td><td>1874</td></tr><tr><td>Lamp</td><td>Oil</td></tr><tr><td>Steps</td><td>142</td></tr></table>`,
    );
    expect(lines).toEqual([
      '| Carrow Light |',
      '| Height | 31 m |',
      'Place',
      'map',
      '| Built | 1874 |',
      '| Lamp | Oil |',
      '| Steps | 142 |',
    ]);
  });
});
