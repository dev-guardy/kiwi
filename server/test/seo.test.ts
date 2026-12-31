import { describe, expect, it } from 'vitest';
import { keepTogetherHtml } from '../../web/src/unparted.ts';
import { quotedHtml } from '../src/api/quoted.ts';
import {
  appPageAt,
  articlePath,
  bodyHtml,
  describe as describeText,
  esc,
  fillShell,
  idOfRef,
  pageModuleFor,
  plain,
  readsFor,
  SITEMAP_URLS,
  saidTo,
  sitemapIndexXml,
  sitemapXml,
  slugOf,
} from '../src/api/seo.ts';
import { keepTogether } from '../src/api/typeset.ts';
import { config } from '../src/config.ts';
import { translator } from '../src/i18n/index.ts';

describe('addresses', () => {
  it('keeps letters and digits of any script and joins the rest with hyphens', () => {
    expect(slugOf('가람시 당직 및 비상근무 규정/당직신고 및 인계·인수')).toBe(
      '가람시-당직-및-비상근무-규정-당직신고-및-인계-인수',
    );
    expect(slugOf('  RoveDock (Dock Station Program) — 2026  ')).toBe('RoveDock-Dock-Station-Program-2026');
    expect(slugOf('···')).toBe('');
  });

  it('cuts a long title without leaving a hyphen at the end', () => {
    const slug = slugOf(`${'가'.repeat(79)} 나다라`);
    expect([...slug]).toHaveLength(79);
    expect(slug.endsWith('-')).toBe(false);
  });

  it('finds the page by its id whatever title follows', () => {
    const path = articlePath('art_81kecemw8th4hhww', '당직신고 및 인계·인수');
    expect(path).toBe('/a/art_81kecemw8th4hhww-당직신고-및-인계-인수');
    expect(idOfRef(path.slice('/a/'.length))).toBe('art_81kecemw8th4hhww');
    expect(idOfRef('art_81kecemw8th4hhww-an-older-title')).toBe('art_81kecemw8th4hhww');
    expect(idOfRef('art_81kecemw8th4hhww')).toBe('art_81kecemw8th4hhww');
    expect(articlePath('art_x1y2', '?!')).toBe('/a/art_x1y2');
  });
});

describe('a page as words', () => {
  const body = [
    '## 무엇인가',
    '당직근무자는 **신고 전에** 서류를 인수한다.[@seg_38nh86rjh4v6z69p] [[당직근무|당직]] 참조.{{개정:am_1}}',
    '',
    '| 구분 | 신고 상대 | 근거 |',
    '|------|-----------|------|',
    '| 당직책임관 | 부시장 | [@seg_38nh86rjh4v6z69p] |',
    '',
    '1. 지시사항[@seg_a1b2]',
    '2. <script>alert(1)</script>',
    '{{삭제:am_2}}',
  ].join('\n');

  it('drops citation and amendment marks and keeps the text', () => {
    expect(plain('인수한다.[@seg_38nh] [[당직근무|당직]] 참조.{{개정:am_1}}')).toBe('인수한다. 당직 참조.');
  });

  it('writes headings, paragraphs, lists and tables in order', () => {
    const html = bodyHtml(body);
    expect(html).toContain('<h2>무엇인가</h2>');
    expect(html).toContain(
      '<p>당직근무자는 <strong>신고 전에</strong> 서류를 인수한다. <a href="/w/%EB%8B%B9%EC%A7%81%EA%B7%BC%EB%AC%B4">당직</a> 참조.</p>',
    );
    expect(html).toContain('<ol>\n<li>지시사항</li>');
    expect(html).not.toContain('seg_');
    expect(html).not.toContain('{{');
  });

  it('leaves out a table column that held only citations', () => {
    expect(bodyHtml(body)).toContain(
      '<table><thead><tr><th>구분</th><th>신고 상대</th></tr></thead><tbody><tr><td>당직책임관</td><td>부시장</td></tr></tbody></table>',
    );
  });

  it('keeps the rows of a table whose head is blank, and a row of dashes', () => {
    const table = '|  |  |\n|---|---|\n| 사서 | 가람 |\n| - | - |';
    expect(bodyHtml(table)).toBe(
      '<table><thead><tr><th></th><th></th></tr></thead><tbody><tr><td>사서</td><td>가람</td></tr><tr><td>-</td><td>-</td></tr></tbody></table>',
    );
  });

  it('draws a passage shown whole where it stands, and a figure as its picture', () => {
    const t = translator('ko');
    const at = (id: string) => ({ number: () => 1, href: () => `/d/doc_1#${id}`, label: (n: number) => `출처 ${n}` });
    const cites = {
      ...at('seg_a'),
      quote: (id: string) =>
        id === 'seg_a'
          ? quotedHtml(
              t,
              {
                id,
                label: '제3조(대출) (4쪽)',
                page: 4,
                text: '제3조(대출) ① 열흘이다.\n| 구분 | 기간 |\n| 회원 | 열흘 |',
              },
              '<b>1</b>',
            )
          : quotedHtml(t, { id, media: { width: 40, height: 20 }, text: '[그림] 서가 <배치>' }, ''),
    };
    const html = bodyHtml('## 대출\n\n- {{원문:seg_a}}\n\n{{원문:seg_b}}\n\n끝이다.', '', cites);
    expect(html).toContain('<div class="verbatim open"><div class="verbatim-head"><b>1</b>');
    expect(html).toContain('<span class="verbatim-name">제3조(대출) (4쪽)</span><span class="tag">원문 그대로</span>');
    expect(html).toContain('<p class="clause">① 열흘이다.</p><table><tbody><tr><td>구분</td><td>기간</td></tr>');
    expect(html).toContain('<img src="/api/media/seg_b?w=760" width="40" height="20"');
    expect(html).toContain('<figcaption>서가 &lt;배치&gt;</figcaption>');
    expect(html.endsWith('<p>끝이다.</p>')).toBe(true);
    // Without what draws it, it is left out.
    expect(bodyHtml('{{원문:seg_a}}')).toBe('');
  });

  it('draws citations as the app does when the reader may follow them', () => {
    const order = ['seg_38nh86rjh4v6z69p', 'seg_a1b2'];
    const cites = {
      number: (id: string) => (order.includes(id) ? order.indexOf(id) + 1 : undefined),
      href: (id: string) => (id === 'seg_38nh86rjh4v6z69p' ? `/d/doc_1#${id}` : undefined),
      label: (n: number) => `출처 ${n}`,
    };
    const html = bodyHtml(body, '', cites);
    // A link to the passage, held to the word before it by a word joiner.
    expect(html).toContain(
      '서류를 인수한다.\u2060<a class="cite" href="/d/doc_1#seg_38nh86rjh4v6z69p" aria-label="출처 1">1</a> <a href="/w/',
    );
    // A cell of marks alone keeps its column and is set as a citation cell.
    expect(html).toContain('<td>부시장</td><td class="cite-cell">\u2060<a class="cite"');
    // A passage this reader may not open keeps its number without a link.
    expect(html).toContain('<li>지시사항\u2060<span class="cite">2</span></li>');
    expect(html).not.toContain('[@');
  });

  it('places marks behind the full stop, once for sentences on the same sources, in number order with a comma between', () => {
    const cites = {
      number: (id: string) => ({ seg_a: 1, seg_b: 2 })[id],
      href: () => undefined,
      label: (n: number) => `${n}`,
    };
    expect(bodyHtml('갑이다 [@seg_a][@seg_b]. 을이다 [@seg_b][@seg_a].', '', cites)).toBe(
      '<p>갑이다. 을이다.\u2060<span class="cite">1</span><span class="cite-sep" aria-hidden="true">,</span>\u2060<span class="cite">2</span></p>',
    );
  });

  it('never passes markup from a page through as markup', () => {
    expect(bodyHtml(body)).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(esc(`"><img src=x onerror='1'>`)).toBe('&quot;&gt;&lt;img src=x onerror=&#39;1&#39;&gt;');
  });

  it('sets a quotation as one', () => {
    expect(bodyHtml('본문이다.\n\n> 인용 한 줄\n> 둘째 줄')).toBe(
      '<p>본문이다.</p>\n<blockquote><p>인용 한 줄 둘째 줄</p></blockquote>',
    );
  });

  it('does not repeat the page title as the first heading', () => {
    expect(bodyHtml('## 당직신고 및 인계·인수\n\n### 무엇인가\n본문', '당직신고 및 인계·인수')).toBe(
      '<h3>무엇인가</h3>\n<p>본문</p>',
    );
  });

  it('cuts a description at a word where it can', () => {
    const text = describeText(`${'word '.repeat(60)}`, 50);
    expect([...text].length).toBeLessThanOrEqual(50);
    expect(text.endsWith('word…')).toBe(true);
    expect(describeText('짧은 요약.[@seg_1]')).toBe('짧은 요약.');
  });
});

describe('the shell', () => {
  const shell =
    '<!doctype html>\n<html lang="en">\n  <head>\n    <title>KiWi</title>\n  </head>\n  <body>\n    <div id="root"></div>\n  </body>\n</html>';

  it('writes the page into the head and before the app', () => {
    const html = fillShell(
      shell,
      {
        status: 200,
        title: 'A & B · KiWi',
        description: 'Says "this"',
        canonical: '/a/art_1-가나',
        index: true,
        kind: 'article',
        body: '<h1>A &amp; B</h1>',
      },
      'https://wiki.example',
    );
    expect(html).toMatch(/<html lang="[^"]+" data-locale="(ko|en)"/);
    expect(html).toContain('<title>A &amp; B · KiWi</title>');
    expect(html).toContain('<meta name="description" content="Says &quot;this&quot;" />');
    expect(html).toContain('<link rel="canonical" href="https://wiki.example/a/art_1-%EA%B0%80%EB%82%98" />');
    expect(html).toContain('<meta property="og:type" content="article" />');
    expect(html.indexOf('<div id="ssr"')).toBeLessThan(html.indexOf('<div id="root"></div>'));
    expect(html).toContain('class="ssr-first"');
  });

  it('keeps the interface words of the page’s own language only', () => {
    const built = shell.replace(
      '</head>',
      '  <link rel="modulepreload" crossorigin href="/assets/react-1.js">\n    <link rel="modulepreload" crossorigin href="/assets/en-2.js" data-words="en">\n    <link rel="modulepreload" crossorigin href="/assets/ko-3.js" data-words="ko">\n  </head>',
    );
    const html = fillShell(built, { status: 200, title: 't', index: true }, 'https://wiki.example');
    const locale = /data-locale="(\w+)"/.exec(html)?.[1];
    const other = locale === 'ko' ? 'en' : 'ko';
    expect(html).toContain(`data-words="${locale}"`);
    expect(html).not.toContain(`data-words="${other}"`);
    expect(html).toContain('/assets/react-1.js');
  });

  it('sets running text apart from a page written in the app’s own shape', () => {
    const text = fillShell(
      shell,
      { status: 200, title: 't', index: true, body: '<article><h1>A</h1></article>' },
      'https://wiki.example',
    );
    expect(text).toContain('<div id="ssr" class="text"');
    const shaped = fillShell(
      shell,
      { status: 200, title: 't', index: true, shape: 'app', body: '<div class="home"></div>' },
      'https://wiki.example',
    );
    expect(shaped).toContain('<div id="ssr" lang=');
    expect(shaped).toContain('<header class="header"><div class="header-start"><a class="brand" href="/"');
  });

  it('gives every written page the bar: a search form, except on the home page which has its own, and the places to go', () => {
    const home = fillShell(
      shell,
      { status: 200, title: 't', index: true, canonical: '/', shape: 'app', body: '<div class="home"></div>' },
      'https://wiki.example',
    );
    expect(home).toContain('<div class="header-search"></div>');
    const wiki = fillShell(
      shell,
      { status: 200, title: 't', index: true, canonical: '/wiki', shape: 'app', body: '<div class="page"></div>' },
      'https://wiki.example',
    );
    expect(wiki).toContain(
      '<div class="header-search"><form class="searchbox  in-bar" role="search" action="/search" method="get">',
    );
    expect(wiki).toContain('<a href="/wiki" class="active" aria-current="page">');
    expect(wiki).toContain('<a href="/recent">');
  });

  it('marks a page that is not for search engines, and leaves the app alone when there is nothing to write', () => {
    const html = fillShell(
      shell,
      { status: 404, title: 'Page not found · KiWi', index: false },
      'https://wiki.example',
    );
    expect(html).toContain('<meta name="robots" content="noindex" />');
    expect(html).not.toContain('id="ssr"');
    expect(html).not.toContain('ssr-first');
    expect(html).not.toContain('rel="canonical"');
  });

  it("tells the app when a request came without a session where guests may read, so its first frame is a guest's", () => {
    const guest = fillShell(shell, { status: 200, title: 't', index: false, signedIn: false }, 'https://wiki.example');
    const member = fillShell(shell, { status: 200, title: 't', index: false, signedIn: true }, 'https://wiki.example');
    expect(member).not.toContain('data-guest');
    expect(guest.includes(' data-guest')).toBe(config.guestAccess);
  });

  it('says nothing to who is signed in of a page a guest does not have: it may be there for them', () => {
    const nothing = { status: 404 as const, title: 'Page not found', index: false, body: '<h1>Page not found</h1>' };
    expect(saidTo(nothing, false)).toBe(nothing);
    const member = saidTo(nothing, true);
    expect(member.status).toBe(404);
    expect(member.body).toBeUndefined();
    expect(member.title).not.toContain('not found');
    const there = { status: 200 as const, title: 'Minutes', index: true, body: '<h1>Minutes</h1>' };
    expect(saidTo(there, true)).toBe(there);
  });

  it('cannot be broken out of through structured data', () => {
    const html = fillShell(
      shell,
      { status: 200, title: 't', index: true, data: [{ name: '</script><script>alert(1)</script>' }] },
      'https://wiki.example',
    );
    expect(html).not.toContain('</script><script>alert(1)');
  });
});

describe('words joined by a middle dot in the text of a page', () => {
  it('keeps each word with the dot after it, so a line never starts with the dot, and leaves tags alone', () => {
    expect(keepTogether('보존 기간은 영구·준영구·30년의 세 가지')).toBe(
      '보존 기간은 <span class="nb">영구·</span><span class="nb">준영구·</span>30년의 세 가지',
    );
    expect(keepTogether('<a href="/w/인사·복무">인사·복무</a> 규정')).toBe(
      '<a href="/w/인사·복무"><span class="nb">인사·</span>복무</a> 규정',
    );
    expect(keepTogether('보안 · 신원조사')).toBe('<span class="nb">보안 ·</span> 신원조사');
    expect(keepTogether('가람시 기록관리 규정')).toBe('가람시 기록관리 규정');
  });

  it('keeps a particle with the closing mark before it, a figure with its unit and a name with its number', () => {
    const nb = (text: string) => `<span class="nb">${text}</span>`;
    expect(keepTogether('특별승진, 연 20%면 누가')).toBe(`특별승진, 연 2${nb('0%면')} 누가`);
    expect(keepTogether('제3조(열람의 제한)에 따라')).toBe(`제3조(열람의 제한${nb(')에')} 따라`);
    expect(keepTogether('「기록물법」과 “열람”을')).toBe(`「기록물법${nb('」과')} “열람${nb('”을')}`);
    expect(keepTogether('시속 30㎞, 12㎡를 넘는')).toBe(`시속 3${nb('0㎞')}, 1${nb('2㎡를')} 넘는`);
    expect(keepTogether('HL-20은 부장~관장')).toBe(`H${nb('L-2')}0은 부${nb('장~')}관장`);
    // The mark ends bold words or a link, and the particle stands after them.
    expect(keepTogether('<strong>20%</strong>를')).toBe(nb('<strong>20%</strong>를'));
    expect(keepTogether('<strong>예산의 전용(轉用)은 관장이 정한 범위에서(별표)</strong>만')).not.toContain(
      '</strong>만</span>',
    );
    // Nothing to keep: a mark with a space or a comma after it, and a tag's own text.
    expect(keepTogether('연 20% 안에서, (별표) 참조')).toBe('연 20% 안에서, (별표) 참조');
    expect(keepTogether('<a href="/w/20%25면">쪽</a>')).toBe('<a href="/w/20%25면">쪽</a>');
  });

  it('sets a line as the app does', () => {
    for (const line of [
      '영구·준영구·30년, 보안 · 신원조사',
      '연 20%면 제3조(열람의 제한)에 따라 「기록물법」과 [별표]의 30㎞를',
      'HL-20은 부장~관장, 10~20명, 12.5℃에서 10°로',
    ])
      expect(keepTogether(line)).toBe(keepTogetherHtml(line));
  });

  it('does so in a body the server writes', () => {
    expect(bodyHtml('손·망실은 지체 없이 보고한다.')).toBe(
      '<p><span class="nb">손·</span>망실은 지체 없이 보고한다.</p>',
    );
  });
});

describe('sitemaps', () => {
  it('lists pages with their addresses escaped and the day they last changed', () => {
    const xml = sitemapXml('https://wiki.example', [
      { path: '/a/art_1-가&나', lastmod: new Date('2026-12-07T09:50:23.472Z') },
      { path: '/' },
    ]);
    expect(xml).toContain(
      '<loc>https://wiki.example/a/art_1-%EA%B0%80&amp;%EB%82%98</loc><lastmod>2026-12-07T09:50:23.472Z</lastmod>',
    );
    expect(xml).toContain('<url><loc>https://wiki.example/</loc></url>');
  });

  it('encodes a path once: a board named in Korean is listed at the address it is read at', () => {
    const xml = sitemapXml('https://wiki.example', [{ path: '/community/주차' }]);
    expect(xml).toContain('<loc>https://wiki.example/community/%EC%A3%BC%EC%B0%A8</loc>');
    expect(xml).not.toContain('%25');
  });

  it('points an index at each file', () => {
    const xml = sitemapIndexXml('https://wiki.example', [
      { path: '/sitemaps/site.xml' },
      { path: '/sitemaps/articles-art_01.xml' },
    ]);
    expect(xml.match(/<sitemap>/g)).toHaveLength(2);
    expect(SITEMAP_URLS).toBe(50_000);
  });
});

describe('addresses the app draws by itself', () => {
  it('knows the app’s own pages, with a title where the page has one', () => {
    expect(appPageAt('/search')).toEqual({ title: 'page.search.title' });
    expect(appPageAt('/a/art_1/history')).toEqual({ title: 'page.history.title' });
    expect(appPageAt('/a/art_1/edit')).toEqual({ title: undefined });
    expect(appPageAt('/d/doc_1/compare/ver_2')).toEqual({ title: undefined });
    expect(appPageAt('/admin/')).toEqual({ title: undefined });
    expect(appPageAt('/login')).toEqual({ title: 'page.login.title' });
  });

  it('has no page anywhere else', () => {
    for (const path of [
      '/zzz',
      '/searching',
      '/a/art_1/history/extra',
      '/d/doc_1/compare',
      '/admin/users',
      '/wp-login.php',
      '/login/extra',
    ])
      expect(appPageAt(path)).toBeUndefined();
  });
});

describe('the reads a page asks for with itself', () => {
  const at = (path: string, query = '') => readsFor(path, new URLSearchParams(query));

  it('names what the app reads first on each page, spelled as the app spells it, with who is signed in', () => {
    expect(at('/')).toEqual(['/api/me', '/api/home', '/api/agents', '/api/knowledge/feed?limit=8']);
    expect(at('/a/art_1-%EB%8B%B9%EC%A7%81')).toEqual(['/api/me', '/api/articles/art_1']);
    expect(at('/a/art_1', 'seq=3')).toEqual(['/api/me', '/api/articles/art_1?seq=3']);
    expect(at('/wiki/')).toEqual([
      '/api/me',
      '/api/wiki/front',
      '/api/events?show=changes&limit=8&distinct=1',
      '/api/popular?limit=8&of=wiki',
    ]);
    expect(at('/wiki', 'kind=slide deck&agent=edp_1')[1]).toBe('/api/wiki/front?kind=slide+deck');
    expect(at('/blog', 'tag=보안&form=howto')).toEqual([
      '/api/me',
      '/api/blog?tag=%EB%B3%B4%EC%95%88&form=howto&size=48',
      '/api/blog/authors',
    ]);
    expect(at('/community/%ED%96%89%EC%A0%95', 'sort=top&t=week')).toEqual([
      '/api/me',
      '/api/community/boards',
      '/api/community/threads?sort=top&board=%ED%96%89%EC%A0%95&t=week',
      '/api/community/members',
    ]);
    expect(at('/community/%ED%96%89%EC%A0%95/thr_9-%EC%A0%9C%EB%AA%A9')).toEqual([
      '/api/me',
      '/api/community/threads/thr_9',
      '/api/community/boards',
      '/api/community/members',
      '/api/community/threads?sort=hot&board=%ED%96%89%EC%A0%95',
    ]);
    expect(at('/d/doc_1', 'version=ver_2')).toEqual(['/api/me', '/api/documents/doc_1?version=ver_2']);
  });

  it('asks for nothing ahead on a page it does not know the reads of', () => {
    expect(at('/search', 'q=x')).toEqual([]);
    expect(at('/admin')).toEqual([]);
  });

  it('writes them last in the head and at low priority, after the style sheets the first paint waits for', () => {
    const html = fillShell(
      '<html lang="en"><head><link rel="stylesheet" crossorigin href="/assets/index.css"><title>x</title></head><body><div id="root"></div></body></html>',
      { status: 200, title: 't', index: true, reads: ['/api/me', '/api/wiki/front'] },
      'https://wiki.example',
    );
    expect(html).toContain(
      '<link rel="preload" as="fetch" crossorigin fetchpriority="low" href="/api/me" />\n    <link rel="preload" as="fetch" crossorigin fetchpriority="low" href="/api/wiki/front" />\n  </head>',
    );
    expect(html.indexOf('/api/me')).toBeGreaterThan(html.indexOf('/assets/index.css'));
  });
});

describe('the app’s page in the head of the page the server writes', () => {
  const shell =
    '<html lang="en"><head><link rel="stylesheet" crossorigin href="/assets/index.css"><title>x</title>' +
    '<script type="application/json" id="kiwi-pages">{"WikiHome":{"js":["/assets/WikiHome.js"],"css":["/assets/social.css"]}}</script>' +
    '</head><body><div id="root"></div></body></html>';

  it('knows which of the app’s pages draws an address', () => {
    expect(pageModuleFor('/')).toBe('Home');
    expect(pageModuleFor('/wiki/')).toBe('WikiHome');
    expect(pageModuleFor('/a/art_1-x')).toBe('Article');
    expect(pageModuleFor('/blog/art_2-y')).toBe('Article');
    expect(pageModuleFor('/community/b')).toBe('Community');
    expect(pageModuleFor('/community/b/thr_1-z')).toBe('Thread');
    expect(pageModuleFor('/nowhere')).toBeNull();
  });

  it('names its style sheets after the entry’s, and its code, and leaves the table out', () => {
    const html = fillShell(shell, { status: 200, title: 't', index: true, module: 'WikiHome' }, 'https://wiki.example');
    expect(html).not.toContain('kiwi-pages');
    const css = html.indexOf('<link rel="stylesheet" crossorigin href="/assets/social.css" />');
    expect(css).toBeGreaterThan(html.indexOf('/assets/index.css'));
    expect(html).toContain('<link rel="modulepreload" crossorigin href="/assets/WikiHome.js" />');
  });

  it('adds nothing for a page it does not know', () => {
    const html = fillShell(shell, { status: 404, title: 't', index: false, module: null }, 'https://wiki.example');
    expect(html).not.toContain('social.css');
    expect(html).not.toContain('kiwi-pages');
  });
});
