import { describe, expect, it } from 'vitest';
import { cleanPageSvg, fontNames, roundNumbers } from '../src/view/svg.ts';

const page = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="793.7066666" height="1122.5" viewBox="0 0 793.7066666666667 1122.5066666666667">${body}</svg>`;

describe('a page drawn by the HWP engine, made safe for a reader', () => {
  it('keeps only what draws: no scripts, foreign content, styles, animation, handlers or addresses outside', () => {
    const { svg } = cleanPageSvg(
      page(
        `<script>alert(1)</script><foreignObject><div onclick="x()">hi</div></foreignObject>` +
          `<style>@import url(//evil/x.css);</style><rect x="1" y="2" width="3" height="4" onload="alert(2)" fill="#fff"/>` +
          `<set attributeName="href" to="javascript:alert(3)"/><animate attributeName="x" to="1"><rect/></animate>` +
          `<image href="https://evil.example/x.png" width="10" height="10"/><use xlink:href="http://evil/#a"/>` +
          `<a href="javascript:alert(4)"><text x="1" y="2">링크</text></a>` +
          `<rect style="fill:url(https://evil/x)" width="1" height="1"/><rect fill="url(http://evil/#g)" width="2" height="2"/>`,
      ),
      'p1-',
    );
    expect(svg).not.toMatch(/script|foreignObject|onclick|onload|@import|evil|javascript|<set|<animate|<a\b|<style/i);
    expect(svg).toContain('<rect x="1" y="2" width="3" height="4" fill="#fff"/>');
    // A link keeps its text, not its address.
    expect(svg).toContain('>링크</text>');
    // The frame keeps its drawing's coordinates; its size is the reader's to set.
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 793\.71 1122\.51">/);
  });

  it('gives every id the page’s prefix, and every reference inside the page follows it', () => {
    const { svg } = cleanPageSvg(
      page(
        `<defs><clipPath id="body-clip-3"><rect width="5" height="5"/></clipPath><linearGradient id="g1"/></defs>` +
          `<g clip-path="url(#body-clip-3)"><rect fill="url('#g1')" width="1" height="1"/><use href="#g1"/></g>`,
      ),
      'k1a2b3cp4-',
    );
    expect(svg).toContain('<clipPath id="k1a2b3cp4-body-clip-3">');
    expect(svg).toContain('clip-path="url(#k1a2b3cp4-body-clip-3)"');
    expect(svg).toContain('fill="url(#k1a2b3cp4-g1)"');
    expect(svg).toContain('<use href="#k1a2b3cp4-g1"/>');
  });

  it('writes a list of fonts once, as a class, its names made plain', () => {
    const family =
      '&apos;한양신명조&apos;,&apos;HY Sinmyeongjo&apos;,&apos;Nanum Myeongjo&apos;,&apos;}*{color:red}&apos;,serif';
    const { svg, fonts } = cleanPageSvg(
      page(
        `<text x="10" y="20" font-family="${family}" font-size="13.333333333333334" fill="#000000">가</text>` +
          `<text x="30" y="20" font-family="${family}" font-size="13.333333333333334" fill="#000000">나</text>`,
      ),
      'p1-',
    );
    const [name, list] = Object.entries(fonts)[0]!;
    expect(name).toMatch(/^hf[0-9a-f]{8}$/);
    expect(list).toEqual(['한양신명조', 'HY Sinmyeongjo', 'Nanum Myeongjo', 'colorred', 'serif']);
    expect(svg).toContain(`<text x="10 30" y="20" class="${name}" font-size="13.33" fill="#000000">가나</text>`);
    expect(svg).not.toContain('font-family');
  });

  it('joins letters set in a row in the same face, at a position each, scaled ones too', () => {
    const at = (x: number, ch: string) =>
      `<text transform="translate(${x},137.18666666666667) scale(0.9700,1)" font-size="16" font-weight="bold" fill="#000000">${ch}</text>`;
    const { svg } = cleanPageSvg(page(at(205.4666, '군') + at(220.9866, '용') + at(236.5066, '&amp;')), 'p1-');
    expect(svg).toContain(
      '<text transform="translate(205.47,137.19) scale(0.97,1)" x="0 16 32" font-size="16" font-weight="bold" fill="#000000">군용&amp;</text>',
    );
  });

  it('leaves alone letters fitted to a width, spaces, and letters in another face or line', () => {
    const { svg } = cleanPageSvg(
      page(
        `<text x="1" y="5" fill="#000">a</text><text x="2" y="5" fill="#000" textLength="4" lengthAdjust="spacingAndGlyphs">W</text>` +
          `<text x="3" y="5" fill="#000"> </text><text x="4" y="5" fill="#000">b</text><text x="5" y="5" fill="#111">c</text>` +
          `<text x="6" y="9" fill="#111">d</text><text x="7" y="9" fill="#111">ef</text>`,
      ),
      'p1-',
    );
    expect(svg).toContain('<text x="1" y="5" fill="#000">a</text>');
    expect(svg).toContain('textLength="4"');
    expect(svg).toContain('<text x="3" y="5" fill="#000"> </text>');
    expect(svg).toContain('<text x="4" y="5" fill="#000">b</text><text x="5" y="5" fill="#111">c</text>');
    expect(svg).toContain('<text x="6" y="9" fill="#111">d</text><text x="7" y="9" fill="#111">ef</text>');
  });

  it('draws dots of one size and colour as one path, and rules of one stroke as another', () => {
    const { svg } = cleanPageSvg(
      page(
        `<circle cx="10" cy="20" r="0.5" fill="#000"/><circle cx="12" cy="20" r="0.5" fill="#000"/>` +
          `<line x1="0" y1="0" x2="10" y2="0" stroke="#000" stroke-width="0.4"/><line x1="0" y1="5" x2="10" y2="5" stroke="#000" stroke-width="0.4"/>`,
      ),
      'p1-',
    );
    expect(svg).toContain(
      '<path d="M9.5 20a0.5 0.5 0 1 0 1 0a0.5 0.5 0 1 0 -1 0M11.5 20a0.5 0.5 0 1 0 1 0a0.5 0.5 0 1 0 -1 0" fill="#000"/>',
    );
    expect(svg).toContain('<path d="M0 0L10 0M0 5L10 5" fill="none" stroke="#000" stroke-width="0.4"/>');
  });

  it('draws a row of evenly spaced dots (a leader) as a dashed line of round dots', () => {
    const row = [100, 104, 108.01, 112, 116].map((x) => `<circle cx="${x}" cy="50" r="0.96" fill="#000000"/>`).join('');
    const { svg } = cleanPageSvg(page(row), 'p1-');
    expect(svg).toContain(
      '<path d="M100 50H116.01" fill="none" stroke="#000000" stroke-width="1.92" stroke-linecap="round" stroke-dasharray="0 4"/>',
    );
    expect(svg).not.toContain('<circle');
  });

  it('takes pictures out where asked, keeping a drawn picture (SVG) in the page', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const svgPic = 'data:image/svg+xml;base64,PHN2Zy8+';
    const seen: string[] = [];
    const { svg } = cleanPageSvg(
      page(`<image href="${png}" width="10" height="10"/><image xlink:href="${svgPic}" width="5" height="5"/>`),
      'p1-',
      (mime, base64) => {
        seen.push(`${mime}:${base64}`);
        return `/api/versions/v1/pages/1/pictures/abc123ef`;
      },
    );
    expect(seen).toEqual(['image/png:iVBORw0KGgo=']);
    expect(svg).toContain('<image href="/api/versions/v1/pages/1/pictures/abc123ef" width="10" height="10"/>');
    expect(svg).toContain(`<image href="${svgPic}" width="5" height="5"/>`);
  });

  it('closes what the input left open, and drops a stray bracket', () => {
    const { svg } = cleanPageSvg(`<svg viewBox="0 0 1 1"><g><text x="1" y="1">a &lt; b</text> < <rect/>`, 'p1-');
    expect(svg).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><g><text x="1" y="1">a &lt; b</text><rect/></g></svg>',
    );
  });
});

describe('the small pieces', () => {
  it('rounds numbers, exponents included', () => {
    expect(roundNumbers('translate(205.46666666666667,137.18666666666667)', 2)).toBe('translate(205.47,137.19)');
    expect(roundNumbers('1.2e-7 -0.001 3', 2)).toBe('0 0 3');
  });
  it('reads a list of fonts as plain names, each once', () => {
    expect(fontNames('\'A\', "B" ,A, sans-serif')).toEqual(['A', 'B', 'sans-serif']);
  });
});
