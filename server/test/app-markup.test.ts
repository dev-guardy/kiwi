import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  type ArticleHeadView,
  agoText,
  articleHeadHtml,
  dayText,
  documentHtml,
  type HomeView,
  headerHtml,
  homeHtml,
  infoboxHtml,
  keepJoined,
  notFoundHtml,
  postHeadHtml,
  sourceHtml,
  type WikiFrontView,
  wikiFrontHtml,
} from '../src/api/app-markup.ts';
import { translator } from '../src/i18n/index.ts';
import { DOCUMENT_KINDS, kindKey, NO_KIND } from '../src/ingest/kinds.ts';

const ko = translator('ko');
const en = translator('en');
const articlePath = (id: string, title: string) => `/a/${id}-${title}`;
const postPath = (id: string, title: string) => `/blog/${id}-${title}`;

const home = (over: Partial<HomeView> = {}): HomeView => ({
  site: 'KiWi',
  overview: {
    documents: 1204,
    articles: 1,
    concepts: 0,
    popular: [{ id: 'art_c', title: '당직 <근무>', inlinks: 9 }],
    across: [],
  },
  popular: [],
  events: [],
  articlePath,
  ...over,
});

describe('the home page as the server writes it', () => {
  it('has the app’s frame: the logo, a search form that works without scripts, the office’s place, nothing more', () => {
    const html = homeHtml(ko, home());
    expect(html).toContain('<div class="home">');
    // The logo drawn as the app draws it, so that the app's takes over without a new paint.
    expect(html).toContain('<h1 class="home-logo"><svg class="kiwi-logo" width="12.93');
    expect(html).toContain('height="4.125rem" viewBox="72 325 1207 385"');
    expect(html).toContain('<span class="sr-only">KiWi</span></h1>');
    expect(html).toContain('<button class="search-go" type="submit" aria-label=');
    expect(html).toContain('<form class="searchbox large" role="search" action="/search" method="get">');
    expect(html).toContain('<input name="q"');
    expect(html).toContain('<div class="home-office" aria-hidden="true"><div class="home-office-scene"></div></div>');
    // No counts and no slogan: the first page is the search and what is in the wiki.
    expect(html).not.toContain('1,204');
    expect(html).not.toContain('home-stats');
  });

  it('names the lists in the language of the interface, for a reader without the app', () => {
    const html = homeHtml(en, home());
    expect(html).toContain('<noscript><section class="home-lists"');
    expect(html).toContain('>Wiki</h2>');
  });

  it('writes titles as text, never as markup', () => {
    const html = homeHtml(ko, home());
    expect(html).toContain('당직 &lt;근무&gt;</b>');
    expect(html).not.toContain('<근무>');
  });

  it('lists what people read only once there is a pattern to show', () => {
    const page = (n: number) => ({
      id: `art_${n}`,
      title: `문서/절 ${n}`,
      short_title: `절 ${n}`,
      kind: 'section',
      context: '문서',
    });
    expect(homeHtml(ko, home({ popular: [page(1), page(2)] }))).not.toContain('많이 읽은 글');
    const html = homeHtml(ko, home({ popular: [page(1), page(2), page(3)] }));
    expect(html).toContain('>많이 읽은 글</h2>');
    expect(html).toContain('<span class="rank" aria-hidden="true">3</span><span class="main"><b>절 3</b></span>');
    expect(html).toContain('<span class="side" title="문서">문서</span>');
  });

  it('lists the latest changes, as the app’s rows, a source’s amendment leading to the comparison', () => {
    const html = homeHtml(
      ko,
      home({
        events: [
          {
            at: new Date(Date.now() - 5 * 60_000),
            kind: 'document.revised',
            subject_type: 'document',
            subject_id: 'doc_1',
            title: '당직 예규',
            issuer: '교통부',
            data: { version_id: 'ver_2', rule_no: '제12호', issued_date: '2026-03-01', revision_kind: '일부개정' },
          },
          {
            at: new Date(Date.now() - 3 * 3600_000),
            kind: 'article.updated',
            subject_type: 'article',
            subject_id: 'art_9',
            title: '당직 예규/신고',
            name: '신고',
            parent: '당직 예규',
            data: { note: '다시 작성', topic_kind: 'section' },
          },
        ],
      }),
    );
    expect(html).toContain('>최근 변경</h2>');
    // A source amended leads to the comparison and is told by its mark; how a page was changed is not shown here.
    expect(html).toContain(
      '<a class="row" href="/d/doc_1/compare/ver_2" title="자료 개정"><span class="kind-dot changes">',
    );
    expect(html).toContain('<b>당직 예규</b></span><span class="side"><span class="who">교통부</span>');
    expect(html).toContain('<b>신고</b><span class="meta">당직 예규</span>');
    expect(html).not.toContain('다시 작성');
    expect(html).toMatch(/<time class="when" datetime="[^"]+">5분 전<\/time>/);
  });

  it('gathers a run of uploads into one line, and names the collections the chooser will offer', () => {
    const html = homeHtml(
      ko,
      home({
        events: [
          {
            at: new Date(Date.now() - 60_000),
            kind: 'document.added',
            subject_type: 'document',
            subject_id: 'doc_1',
            title: '당직 예규',
            data: {},
            batch: 12,
          },
        ],
        collections: [
          { id: 'col_a', name: '규정' },
          { id: 'col_b', name: '보고서' },
        ],
      }),
    );
    expect(html).toContain('<a class="row" href="/recent?show=documents" title="새 자료">');
    expect(html).toContain('<b>당직 예규</b><span class="meta">외 자료 11건 함께 올림</span>');
    expect(html).toContain('<option>규정</option><option>보고서</option>');
    expect(homeHtml(ko, home({ collections: [{ id: 'col_a', name: '규정' }] }))).not.toContain('home-scope');
  });

  it('leads with the blog and the community where they have something, each row with its address', () => {
    const at = new Date(Date.now() - 3600_000);
    const html = homeHtml(
      ko,
      home({
        posts: [{ path: '/blog/art_p-a', title: '처음 맡은 <당직>', meta: '체크리스트', author: '실무 블로거', at }],
        threads: [
          { path: '/community/%EC%9D%B8%EC%82%AC/thr_a-b', title: '반차는 출근율에?', meta: '인사', comments: 2, at },
        ],
      }),
    );
    expect(html).toContain('>블로그</h2>');
    expect(html).toContain('>커뮤니티</h2>');
    expect(html).toContain('<b>처음 맡은 &lt;당직&gt;</b><span class="meta">체크리스트</span>');
    expect(html).toContain('<span class="who">실무 블로거</span>');
    // Pages across sources are the wiki's now: no list of their own on the first page.
    expect(homeHtml(ko, home())).not.toContain('블로그·리서치');
  });

  it('says what to do when nothing has been uploaded, in place of empty lists', () => {
    const html = homeHtml(ko, home({ overview: { documents: 0, articles: 0, concepts: 0, popular: [], across: [] } }));
    expect(html).toContain('<h2 id="home-first">아직 올린 자료 없음</h2>');
    expect(html).not.toContain('role="tablist"');
  });
});

describe('words joined by a middle dot', () => {
  it('keeps each run on one line, the dot as written, and escapes the rest', () => {
    expect(keepJoined('공구 잃어버렸다면? 손·망실 보고 절차')).toBe(
      '공구 잃어버렸다면? <span class="nb">손·망실</span> 보고 절차',
    );
    expect(keepJoined('인사·복무·채용 <안내>')).toBe('<span class="nb">인사·복무·채용</span> &lt;안내&gt;');
    expect(keepJoined('가람시 기록관리 규정')).toBe('가람시 기록관리 규정');
  });

  it('leaves a run longer than a short line free to break', () => {
    // A run too long to keep whole breaks after a dot, never before one.
    expect(keepJoined('가나다라마바사아자차·가나다')).toBe('<span class="nb">가나다라마바사아자차·</span>가나다');
    expect(keepJoined('보안 · 신원조사')).toBe('<span class="nb">보안 ·</span> 신원조사');
    expect(keepJoined('앞 (손·망실) 뒤')).toBe('앞 <span class="nb">(손·망실)</span> 뒤');
  });
});

describe('the bar as the server writes it', () => {
  it('keeps the logo’s place on the first page, out of the way of keys and screen readers, and links it everywhere else', () => {
    expect(headerHtml(ko, '/')).toContain(
      '<header class="header" data-home="true"><div class="header-start"><a class="brand" href="/" aria-label="KiWi 첫 화면" tabindex="-1" aria-hidden="true"><svg class="kiwi-logo"',
    );
    expect(headerHtml(ko, '/wiki')).toContain(
      '<header class="header"><div class="header-start"><a class="brand" href="/" aria-label="KiWi 첫 화면"><svg class="kiwi-logo"',
    );
  });

  it('marks the place a page is in, its own pages included, and leaves the reader’s controls to the app', () => {
    expect(headerHtml(ko, '/wiki')).toContain('<a href="/wiki" class="active" aria-current="page">');
    expect(headerHtml(ko, '/community/b/t')).toContain('<a href="/community" class="active" aria-current="page">');
    // The wiki's pages, the names that lead to them and its sources are the wiki's; a post is the blog's.
    for (const path of ['/a/art_1-x', '/w/당직', '/d/doc_1'])
      expect(headerHtml(ko, path)).toContain('<a href="/wiki" class="active" aria-current="page">');
    expect(headerHtml(ko, '/blog/art_2-x')).toContain('<a href="/blog" class="active" aria-current="page">');
    expect(headerHtml(ko, '/blog/art_2-x')).not.toContain('<a href="/wiki" class="active"');
    // A guest's controls as the app draws them; someone signed in gets theirs from the app.
    expect(headerHtml(ko, '/wiki')).toContain(
      '<button type="button" class="signin" title="로그인하면 열람 권한이 있는 자료와 글까지 검색">로그인</button></div></header>',
    );
    expect(headerHtml(ko, '/wiki')).toContain('<svg class="in-light" ');
    expect(headerHtml(ko, '/wiki', { guest: false })).toContain('<div class="header-tools"></div></header>');
  });
});

describe('an article’s head as the server writes it', () => {
  const at = new Date(Date.now() - 2 * 3600_000);
  const head = (over: Partial<ArticleHeadView> = {}): ArticleHeadView => ({
    id: 'art_1',
    kind: 'section',
    title: '당직 예규/신고',
    short_title: '신고',
    summary: '당직자는 신고한다.[@seg_a]',
    body: '## 절차\n먼저 보고한다.[@seg_b] 다음에 기록한다.[@seg_hidden][@seg_a]',
    page_kind: null,
    document: { id: 'doc_1', title: '당직 예규' },
    overview: { id: 'art_0' },
    family: [],
    restricted: false,
    aliases: ['신고', '당직 신고'],
    see_also: [],
    links: {},
    revision: { seq: 3, created_at: at, author_type: 'ai', author_name: null, model: 'm', count: 3 },
    content_revision: { seq: 2, created_at: at },
    sources: [{ issued: '2026-03-01' }],
    segments: [{ id: 'seg_a' }, { id: 'seg_b' }],
    as_of: null,
    ...over,
  });

  it('draws what the app draws above the text: title and tools, other names, the facts and the last change, where it is filed', () => {
    const html = articleHeadHtml(ko, head(), articlePath);
    expect(html).toContain('<h1>신고</h1>');
    // What it is filed under, and at the line's end the page's tools.
    expect(html).toMatch(
      /<div class="wiki-strip"><p class="classify">.+<\/p><nav class="wiki-tools" aria-label="문서 도구">/,
    );
    // The page's own name is not another name of it.
    expect(html).toContain('<div class="aka">다른 이름: <span>당직 신고</span></div>');
    // Only the citations this reader can follow are counted.
    expect(html).toContain('<span class="item">출처 2건</span>');
    expect(html).toContain('<span class="item">기준일 2026.03.01</span>');
    expect(html).toMatch(/<span class="item"><time datetime="[^"]+">2026\.\d\d\.\d\d \d\d:\d\d<\/time> 수정<\/span>/);
    expect(html).toContain('<span class="t">역사</span><span class="n">3</span>');
    expect(html).toContain('<span class="sr-only">분류</span>');
    expect(html).toContain('주제');
    expect(html).toContain('<a href="/a/art_0-%EB%8B%B9%EC%A7%81%20%EC%98%88%EA%B7%9C">당직 예규</a>');
  });
});

describe('the box of a source’s facts as the server writes it', () => {
  const doc = {
    id: 'doc_1',
    title: '당직 예규',
    issuer: '총무과',
    issued: '2026-03-01',
    rule_no: '제4호',
    doc_type: 'rule',
  };
  it('says when it was issued and took effect, what was changed, and what file it is', () => {
    const html = infoboxHtml(
      ko,
      { ...doc, effective: '2026-04-01', revision_kind: '일부개정', format: 'hwp', pages: 11 },
      null,
    );
    expect(html).toContain(
      '<th scope="row">발행/시행일</th><td>2026.03.01 / 2026.04.01<span class="infobox-quiet"> 일부개정</span></td>',
    );
    expect(html).toContain('<span class="infobox-format">HWP</span>원문 보기<span class="infobox-quiet">11쪽</span>');
  });
  it('gives one date where it took effect the day it was issued', () => {
    const html = infoboxHtml(en, { ...doc, effective: '2026-03-01', pages: 1 }, null);
    expect(html).toContain('<th scope="row">Issued</th>');
    expect(html).toContain('1 page<');
    expect(html).not.toContain(' / ');
  });
});

describe('a post’s head as the server writes it', () => {
  const at = new Date(Date.now() - 2 * 3600_000);
  const post = (over: Partial<ArticleHeadView> = {}): ArticleHeadView => ({
    id: 'art_p',
    kind: 'post',
    title: '보존기간 정리',
    short_title: '보존기간 정리',
    summary: '일곱 가지를 한눈에',
    body: '## 종류\n일곱 가지다.[@seg_a]',
    page_kind: null,
    document: null,
    overview: null,
    family: [],
    restricted: false,
    aliases: [],
    links: {},
    revision: { seq: 1, created_at: at, author_type: 'ai', author_name: null, model: 'm', count: 1 },
    content_revision: null,
    sources: [{ issued: '2024-10-30' }, { issued: '2015-07-23' }],
    segments: [{ id: 'seg_a' }],
    as_of: null,
    created_at: at,
    post: { by: { id: 'edp_1', name: '깊이 파는 분석가' }, form: 'explainer', minutes: 4 },
    ...over,
  });

  it('draws the blog’s head the app draws, not the wiki’s: the form above the title, the line under it, who wrote it', () => {
    const html = postHeadHtml(ko, post(), '일곱 가지를 한눈에');
    expect(html).toContain(
      '<a href="/blog">블로그</a><span aria-hidden="true">·</span><a href="/blog?by=edp_1&amp;form=explainer">알고 보면</a>',
    );
    expect(html).toContain('<h1>보존기간 정리</h1><p class="dek">일곱 가지를 한눈에</p>');
    expect(html).toContain('<b>깊이 파는 분석가 <span class="ai-mark">AI</span></b>');
    expect(html).toContain(' · 4분 분량</small>');
    expect(html).toContain('<span>링크 복사</span>');
    // The quiet line: who wrote it, what it cites from how many files, as of when, and when it was written.
    expect(html).toContain('<span class="item">출처 1건</span><span class="item">자료 2건</span>');
    expect(html).toContain('<span class="item">기준일 2024.10.30</span>');
    // When it was written is the byline's, above: the quiet line does not say it again (web: pages/Article.tsx).
    expect(html).not.toMatch(/<span class="item">작성 <time/);
    expect(html).not.toContain('wiki-title');
  });

  it('says a post was rewritten, and when, once it has been', () => {
    const html = postHeadHtml(ko, post({ content_revision: { seq: 2, created_at: at } }), '');
    expect(html).toMatch(/4분 분량 · 글 수정 <time [^>]+>2시간 전<\/time><\/small>/);
    expect(html).not.toContain('class="dek"');
  });
});

describe('dates as the interface writes them', () => {
  it('writes a day', () => {
    expect(dayText(ko, '2026-03-01')).toBe('2026.03.01');
    expect(dayText(en, '2026-03-01')).toBe('1 Mar 2026');
    // A month alone stays a month, as the app writes it (web/src/util.ts, fmtDate).
    expect(dayText(en, '2026-05')).toBe('May 2026');
    expect(dayText(ko, '2026-05')).toBe('2026.05');
    expect(dayText(ko, null)).toBe('');
  });

  it('says how long ago, and gives the day after a week', () => {
    const now = Date.UTC(2026, 11, 7, 12);
    expect(agoText(ko, new Date(now - 20_000), now)).toBe('방금');
    expect(agoText(en, new Date(now - 2 * 3600_000), now)).toBe('2 hours ago');
    expect(agoText(ko, new Date(now - 9 * 86400_000), now)).toBe('2026.11.28');
  });
});

describe('a source as the server writes it', () => {
  const doc = {
    id: 'doc_1',
    title: '당직 & 비상근무 규정',
    doc_type: 'regulation',
    issuer: '가람시',
    rule_no: '제1호',
    collection: '공용',
    collection_id: 'col_1',
    restricted: false,
    readers: { name: '전체 사용자', everyone: true },
    current_version_id: 'ver_2',
    shown_version_id: 'ver_2',
    versions: [
      { id: 'ver_2', version_seq: 2, issued: '2026-03-01', filename: 'b.pdf', format: 'pdf', bytes: '471040' },
      { id: 'ver_1', version_seq: 1, issued: null, filename: 'a.pdf', format: 'pdf', bytes: '2936012' },
    ],
    identity: {
      title: { printed: '당직 및 비상근무 규정', uncertain: false, by: 'source' as const },
      filename: '당직규정_최종.pdf',
      kinds: { value: ['regulation'] },
    },
    times: { issued: '2026-03-01', effective: '2026-04-01', as_of: null },
    articles: [
      { id: 'art_d', title: '당직 & 비상근무 규정', short_title: '당직 & 비상근무 규정', kind: 'doc' },
      { id: 'art_s', title: '당직 & 비상근무 규정/신고', short_title: '신고', kind: 'section' },
    ],
    articlePath,
  };

  it('frames the page as the app does: kind, title, the facts by name, the original, the views', () => {
    const html = documentHtml(ko, doc);
    expect(html).toContain('<div class="page wide doc-page">');
    // Where it lies: its collection, then its folders, each a place of the drive.
    expect(html).toContain(
      '<div class="crumb"><a href="/docs">자료</a><span class="doc-where"><span aria-hidden="true">›</span><a href="/docs?collection=col_1">공용</a></span><span class="doc-kind">규정</span></div>',
    );
    expect(html).toContain('<h1>당직 &amp; 비상근무 규정</h1>');
    // Each date by its own name; the title printed in the source and the file it came as, apart from the title shown.
    expect(html).toContain(
      '<div><dt>발행처</dt><dd>가람시</dd></div><div><dt>시행일</dt><dd>2026.04.01</dd></div><div><dt>발행일</dt><dd>2026.03.01</dd></div>',
    );
    expect(html).toContain('<div><dt>발행일</dt><dd>2026.03.01</dd></div><div><dt>열람</dt><dd>전체 사용자</dd></div>');
    expect(html).toContain('<div class="wide"><dt>원문에 적힌 제목</dt><dd>당직 및 비상근무 규정</dd></div>');
    expect(html).toContain('<div class="wide"><dt>파일 이름</dt><dd class="doc-break">당직규정_최종.pdf</dd></div>');
    expect(html).toContain('href="/api/versions/ver_2/file"');
    expect(html).toContain('원문 파일 (PDF, 460 KB)');
    expect(html).toContain('>개요 글</a>');
    // The views, each at its own address; the text is the one with none.
    expect(html).toContain(
      '<nav class="tabs doc-tabs" aria-label="자료 보기"><a href="/d/doc_1?view=original">원문</a><a href="/d/doc_1" class="active" aria-current="page">추출 텍스트</a>',
    );
    expect(html).not.toContain('문서');
    expect(html).not.toContain('style=');
  });

  it('opens a source for a reader on the file: who issued it and when, the ways to the file, its pages and its citations', () => {
    const html = sourceHtml(ko, {
      ...doc,
      segments: [{ articles: [{ id: 'art_s' }, { id: 'art_x' }] }],
      citations: { cites: [{}], cited_by: [], elsewhere: [] },
    });
    expect(html).toContain('<div class="page wide reader-src">');
    expect(html).toContain('<span>파일</span><span>가람시</span><span>2026.04.01</span></div>');
    expect(html).toContain('원본 받기 (PDF, 460 KB)</a>');
    // The page of the source, one of its parts, and one of another source that cites it: each once.
    expect(html).toContain('>이 자료로 쓴 글 3편</button>');
    expect(html).toContain('>인용 관계</button>');
    // How it is kept is its keepers' to see.
    expect(html).not.toContain('doc-tabs');
    expect(html).not.toContain('/docs?');
    expect(sourceHtml(en, { ...doc, articles: [], segments: [] })).not.toContain('<button');
  });

  it('marks the view the address names, an unconfirmed title, and an earlier version with the way to the current one', () => {
    expect(documentHtml(ko, { ...doc, view: 'versions' })).toContain(
      '<a href="/d/doc_1?view=versions" class="active" aria-current="page">버전·관계</a>',
    );
    const unsure = documentHtml(ko, {
      ...doc,
      identity: { ...doc.identity, title: { printed: null, uncertain: true, by: null } },
    });
    expect(unsure).toContain('<p class="doc-title-line"><span class="chip warn">제목 확인 필요</span></p>');
    expect(unsure).not.toContain('원문에 적힌 제목');
    const earlier = documentHtml(ko, { ...doc, shown_version_id: 'ver_1' });
    expect(earlier).toContain('원문 파일 (PDF, 2.8 MB)');
    expect(earlier).toContain(
      '<div class="banner"><span>이전 버전을 보는 중. <a href="/d/doc_1">현재 버전 보기</a></span></div>',
    );
    expect(earlier).not.toContain('개요 글');
    expect(earlier).toContain('<a href="/d/doc_1?version=ver_1&amp;view=original">원문</a>');
    expect(documentHtml(en, doc)).toContain('Original (PDF, 460 KB)');
  });
});

describe('an address with no page as the server writes it', () => {
  it('names what was asked for, as text, and offers a search and the ways on', () => {
    const html = notFoundHtml(ko, '/%3Cb%3Ezzz');
    expect(html).toContain('<h1>이 주소에 페이지 없음</h1>');
    expect(html).toContain('<b>/&lt;b&gt;zzz</b>: 잘못 입력한 주소');
    expect(html).toContain('action="/search"');
    expect(html).toContain('<a href="/docs">자료 전체</a><a href="/recent">최근 변경</a>');
  });
});

describe('the wiki’s front page as the server writes it', () => {
  const now = Date.now();
  const at = (hours: number) => new Date(now - hours * 3600_000);
  const source = (id: string, kind: string, pages = 3) => ({
    id,
    title: `자료 ${id}`,
    document_id: `doc_${id}`,
    issuer: '교통부',
    rule_no: '제1호',
    kinds: [kind],
    pages,
    updated_at: at(2),
    summary: id === 'a' ? '자료 a가 정한 것' : null,
    editor: id === 'a' ? { id: 'edp_1', name: '차분한 편집자' } : null,
    edited_at: at(2),
  });
  const view = (over: Partial<WikiFrontView['front']> = {}): WikiFrontView => ({
    front: {
      sources: [source('a', 'regulation'), source('b', 'regulation'), source('c', 'law'), source('d', 'unnamed kind')],
      concepts: [
        { id: 'c1', title: '당직', inlinks: 10 },
        { id: 'c2', title: '보안', inlinks: 2 },
      ],
      across: [
        {
          id: 'x1',
          title: '엮은 글',
          page_kind: 'comparison',
          sources: 3,
          updated_at: at(5),
          summary: '두 자료를 견줌',
        },
      ],
      counts: { sources: 4, pages: 1234, concepts: 2 },
      kinds: [
        { kind: 'regulation', n: 2 },
        { kind: 'law', n: 1 },
        { kind: 'other', n: 1 },
      ],
      kind: null,
      total: 4,
      next: null,
      ...over,
    },
    changes: [
      { subject_type: 'article', subject_id: 'art_1', title: '바뀐 글', name: null, at: at(1) },
      { subject_type: 'article', subject_id: 'art_2', title: '바뀐 글 둘', name: null, post: true, at: at(2) },
    ],
    popular: [],
    articlePath,
    postPath,
  });

  it('is the app’s page: its head with the figures, the pages across sources, the sources as rows, the side', () => {
    const html = wikiFrontHtml(ko, view());
    expect(html).toMatch(/^<div class="wiki-home"><header class="place-head">/);
    expect(html).toContain('<dd>1,234</dd>');
    // The pages across sources as cards, before the list.
    expect(html).toContain(
      '<a href="/a/x1-%EC%97%AE%EC%9D%80%20%EA%B8%80" class="across-card"><span class="across-card-kind">비교</span><b>엮은 글</b><span class="across-card-dek">두 자료를 견줌</span><span class="across-card-foot"><span>자료 3개를 엮음</span><time datetime=',
    );
    // A row: what it is, its name, what it says, and the agent who wrote its page last, whose card opens where the
    // reader is; a source with none of these says only what it is, when and how many pages.
    expect(html).toContain(
      '<li class="wiki-row"><span class="wiki-row-kind">규정 · 교통부 · 제1호</span><h3><a href="/a/a-%EC%9E%90%EB%A3%8C%20a">자료 a</a></h3><p class="wiki-row-dek">자료 a가 정한 것</p><div class="wiki-row-meta"><a href="/wiki?agent=edp_1" class="wiki-row-by"><span class="avatar agent" aria-hidden="true" style="width: 1.25rem; height: 1.25rem;"></span><span>차분한 편집자</span></a><time datetime=',
    );
    expect(html).toContain('<li class="wiki-row"><span class="wiki-row-kind">Unnamed kind · 교통부 · 제1호</span>');
    expect(html).toContain('<span>위키 3쪽</span></div></li>');
    // The kinds as the app groups them, the largest first and a kind with no word of its own under "그 밖": across
    // the top of the list (for a narrow screen) and down the side.
    const kinds =
      '<ul><li><a href="/wiki" class="on" aria-current="page"><span class="wiki-kind-name">전체</span><span class="wiki-kind-n">4</span></a></li><li><a href="/wiki?kind=regulation"><span class="wiki-kind-name">규정</span><span class="wiki-kind-n">2</span></a></li><li><a href="/wiki?kind=law"><span class="wiki-kind-name">법령</span><span class="wiki-kind-n">1</span></a></li><li><a href="/wiki?kind=other"><span class="wiki-kind-name">그 밖</span><span class="wiki-kind-n">1</span></a></li></ul>';
    expect(html).toContain(`<nav class="wiki-kinds across" aria-label="자료 종류">${kinds}</nav>`);
    expect(html).toContain(
      `<nav class="wiki-kinds" aria-label="자료 종류"><h2 class="wiki-side-title">자료 종류</h2>${kinds}</nav>`,
    );
    expect(html).toContain(
      '<h2 id="wiki-sources" class="wiki-list-title">자료별 위키<span class="wiki-list-n">4</span></h2>',
    );
    expect(html).toContain(
      '<ul class="tag-cloud"><li><a href="/a/c1-%EB%8B%B9%EC%A7%81" class="tag-chip">당직</a></li>',
    );
    expect(html).toContain('<ul class="wiki-side-rows"><li><a href="/a/art_1-');
    // A post among the changes at the blog's address, as the app links it.
    expect(html).toContain('<li><a href="/blog/art_2-');
    // Fewer than three pages read is not "what is read": no list. Four sources are all shown: no button for more.
    expect(html).not.toContain('wiki-popular');
    expect(html).not.toContain('wiki-more');
  });

  it('offers the rest of a longer list, and marks the kind the list is narrowed to', () => {
    const many = Array.from({ length: 12 }, (_, i) => source(`r${i}`, 'regulation'));
    const front = {
      sources: many,
      next: 12,
      total: 15,
      counts: { sources: 15, pages: 45, concepts: 2 },
      kinds: [
        { kind: 'regulation', n: 14 },
        { kind: 'law', n: 1 },
      ],
    };
    const all = wikiFrontHtml(ko, view(front));
    expect(all.match(/<li class="wiki-row">/g)).toHaveLength(12);
    expect(all).toContain('자료별 위키<span class="wiki-list-n">15</span></h2>');
    expect(all).toContain('<div class="wiki-more"><button type="button" class="btn">자료 더 보기</button></div>');
    const narrowed = wikiFrontHtml(ko, view({ ...front, kind: 'regulation', total: 14, next: null }));
    expect(narrowed).not.toContain('wiki-more');
    expect(narrowed).toContain(
      '<h2 id="wiki-sources" class="wiki-list-title">규정<span class="wiki-list-n">14</span></h2>',
    );
    expect(narrowed).toContain('<a href="/wiki?kind=regulation" class="on" aria-current="page">');
  });

  it('says so when no source has a page yet', () => {
    expect(
      wikiFrontHtml(ko, view({ sources: [], kinds: [], total: 0, counts: { sources: 0, pages: 0, concepts: 0 } })),
    ).toContain('<p class="tile-empty">아직 위키로 정리된 자료 없음</p>');
  });

  it('uses the app’s own words, in each language, so nothing changes when the app takes over', async () => {
    const map: Record<string, string> = {
      'page.wiki.title': 'wiki.title',
      'page.wiki.front.tagline': 'wiki.tagline',
      'page.wiki.front.sources': 'wiki.sources',
      'page.wiki.front.all': 'wiki.all',
      'page.wiki.front.other': 'wiki.other',
      'page.wiki.front.empty': 'wiki.empty',
      'page.wiki.front.counts': 'wiki.counts',
      'page.wiki.front.stat.sources': 'wiki.stat.sources',
      'page.wiki.front.stat.pages': 'wiki.stat.pages',
      'page.wiki.front.stat.concepts': 'wiki.stat.concepts',
      'page.wiki.front.pages_one': 'wiki.pages_one',
      'page.wiki.front.pages_other': 'wiki.pages_other',
      'page.wiki.front.concepts': 'wiki.concepts',
      'page.wiki.front.kinds': 'wiki.kinds',
      'page.wiki.front.more': 'wiki.more',
      'page.wiki.front.across': 'wiki.across',
      'page.wiki.front.acrossSources_one': 'wiki.acrossSources_one',
      'page.wiki.front.acrossSources_other': 'wiki.acrossSources_other',
      'page.wiki.front.recent': 'home.recent.title',
      'page.wiki.front.seeAll': 'common.seeAll',
      'page.wiki.front.popular': 'home.popular.title',
      'page.tools.theme': 'theme.title',
      'page.tools.text': 'appearance.menu',
      'page.tools.signIn': 'shell.signIn',
      'page.tools.signInHint': 'shell.signInHint',
      // What kind of page an article is, in its head: the app's words, or the label changes when it takes over.
      'page.article.kind.doc': 'kind.doc',
      'page.article.kind.section': 'kind.section',
      'page.article.kind.concept': 'kind.concept',
      'page.article.kind.changes': 'kind.changes',
      'page.article.kind.synthesis': 'kind.synthesis',
      ...Object.fromEntries(
        [...DOCUMENT_KINDS, ...NO_KIND].map((k) => [kindKey(k)!, `sources.kind.${k.replace(/ /g, '_')}`]),
      ),
      ...Object.fromEntries(
        [
          'outlook_over_time',
          'comparison',
          'concept_across_sources',
          'change_history',
          'findings_across_studies',
          'briefing',
          'explainer',
          'roundup',
        ].map((k) => [`page.pageKind.${k}`, `pageKind.${k}`]),
      ),
    };
    // The app's words are read from its own files: a path the compiler does not follow, as they are the web app's to
    // type, not the server's.
    const appWords = (locale: string) =>
      fileURLToPath(new URL(`../../web/src/i18n/locales/${locale}.ts`, import.meta.url));
    for (const locale of ['ko', 'en'] as const) {
      const app = (await import(appWords(locale)))[locale] as Record<string, string>;
      const server = {
        ...(await import(`../src/i18n/${locale}/page.ts`)).page,
        ...(await import(`../src/i18n/${locale}/sources.ts`)).sources,
      } as Record<string, string>;
      for (const [ours, theirs] of Object.entries(map))
        expect([locale, ours, server[ours]]).toEqual([locale, ours, app[theirs]]);
    }
  });
});
