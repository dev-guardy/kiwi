// What a line's end must not part, in the tree react-markdown builds (web/src/unparted.ts).
import { describe, expect, it } from 'vitest';
import { type Hast, rehypeKeepTogether } from '../../web/src/unparted.ts';
import { keepTogether } from '../src/api/typeset.ts';

const text = (value: string): Hast => ({ type: 'text', value });
const el = (tagName: string, ...children: Hast[]): Hast => ({ type: 'element', tagName, children });
const html = (n: Hast): string =>
  n.type === 'text'
    ? n.value!
    : `<${n.tagName}${n.properties ? ' nb' : ''}>${n.children!.map(html).join('')}</${n.tagName}>`;
const set = (...children: Hast[]): string => {
  const p = el('p', ...children);
  rehypeKeepTogether()(p);
  return html(p);
};

describe("a line's end in a page's text", () => {
  it('keeps the particle after a closing mark', () => {
    expect(set(text('「'), el('a', text('기록물법')), text('」에 따라 연 20%면 된다'))).toBe(
      '<p>「<a>기록물법</a><span nb>」에</span> 따라 연 2<span nb>0%면</span> 된다</p>',
    );
  });

  it('keeps the particle after bold words or a link that end in one, once and for all', () => {
    expect(set(text('연 '), el('strong', text('20%')), text('를 넘는'))).toBe(
      '<p>연 <span nb><strong>20%</strong>를</span> 넘는</p>',
    );
    expect(set(el('a', text('열람 규정(별표)')), text('은'))).toBe('<p><span nb><a>열람 규정(별표)</a>은</span></p>');
  });

  it('keeps the dot between two links with the first', () => {
    expect(set(el('a', text('열람')), text(' · '), el('a', text('대출')))).toBe(
      '<p><a>열람</a>\u00a0· <a>대출</a></p>',
    );
    expect(keepTogether('<a href="/a">열람</a> · <a href="/b">대출</a>')).toBe(
      '<a href="/a">열람</a>\u00a0· <a href="/b">대출</a>',
    );
  });

  it('keeps a measure over another, and leaves other words beside a slash to part', () => {
    expect(set(text('백상지(80g/㎡) 또는 시속 60 km/h, 가마/유약'))).toBe(
      '<p>백상지(8<span nb>0g/㎡</span>) 또는 시속 6<span nb>0 km/h</span>, 가마/유약</p>',
    );
    expect(keepTogether('<b>80g/㎡</b>')).toBe('<b>8<span class="nb">0g/㎡</span></b>');
  });

  it('leaves code as it is, and long bold words to break where they may', () => {
    expect(set(el('code', text('20%면')))).toBe('<p><code>20%면</code></p>');
    const long = '관장이 정한 범위 안에서 예산을 옮겨 쓰는 일(전용)';
    expect(set(el('strong', text(long)), text('은'))).toBe(`<p><strong>${long}</strong>은</p>`);
  });
});
