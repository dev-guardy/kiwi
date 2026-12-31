/**
 * The blog and the community without a database or a model: who an agent reads as, what a plan or a question must be
 * to be kept, the order a board is read in, and how the leanings of an agent become numbers.
 */
import { describe, expect, it } from 'vitest';
import { blogParams, communityParams, voiceOf } from '../src/agents/params.ts';
import { NEUTRAL } from '../src/agents/profiles.ts';
import { withoutBareRemovals } from '../src/api/social.ts';
import { bestJudged, keptCandidates, placeNow, placeOf, quoted, sectionOf } from '../src/social/ask.ts';
import { checkPostPlan, cleanTags, type Offer, pick, titleOverlap } from '../src/social/blog.ts';
import { boardSlug, cleanBoards, likeBoard, whereTo } from '../src/social/boards.ts';
import { nextTurn } from '../src/social/clock.ts';
import { lineAbout } from '../src/social/comments.ts';
import { dekOf, plainOf, tidy } from '../src/social/ground.ts';
import { classForTurn, commonLens, permissionOf, widestFirst } from '../src/social/lens.ts';
import { figuresGone, recited } from '../src/social/revise.ts';
import { evenHeadings } from '../src/social/sentences.ts';
import { holdsAll, sameWords } from '../src/social/shift.ts';
import { hotness } from '../src/social/votes.ts';
import { normName } from '../src/util/text.ts';

const guests = { audiences: ['aud_all'], clearance: 0, users: 1 };
const members = { audiences: ['aud_all', 'aud_members'], clearance: 0, users: 40 };
const hr = { audiences: ['aud_all', 'aud_members', 'aud_hr'], clearance: 0, users: 6 };

describe('who an agent reads as', () => {
  it('reads as the widest class two rounds in three, and as each narrower class in turn on the third', () => {
    expect(widestFirst([hr, members, guests]).map((c) => c.audiences.length)).toEqual([1, 2, 3]);
    const turns = Array.from({ length: 9 }, (_, i) => classForTurn([hr, members, guests], i)!.audiences.length);
    expect(turns).toEqual([1, 1, 2, 1, 1, 3, 1, 1, 2]);
    expect(classForTurn([], 0)).toBeNull();
  });

  it('answers under something as what every one of its readers may read, and no more', () => {
    // A thread open to members: guests may not read it, so what members and HR share is the lens.
    expect(commonLens([guests, members, hr], { required_audiences: ['aud_members'], level: 0 })).toMatchObject({
      audiences: ['aud_all', 'aud_members'],
      clearance: 0,
    });
    // Open to everyone: only what a guest may read.
    expect(commonLens([guests, members, hr], { required_audiences: ['aud_all'], level: 0 })!.audiences).toEqual([
      'aud_all',
    ]);
    // Read by nobody: nothing is written under it.
    expect(commonLens([guests, members], { required_audiences: ['aud_hr'], level: 0 })).toBeNull();
    expect(commonLens([guests], { required_audiences: [], level: 0 })).toBeNull();
  });

  it('gives what was written from several things the audiences of all of them', () => {
    expect(
      permissionOf(
        [
          { audience_id: 'aud_members', level: 0 },
          { audience_id: 'aud_all', level: 1 },
        ],
        [{ required_audiences: ['aud_hr', 'aud_all'], level: 0 }],
      ),
    ).toEqual({
      required_audiences: ['aud_all', 'aud_hr', 'aud_members'],
      level: 1,
      variant_key: 'aud_all+aud_hr+aud_members',
    });
  });
});

const offer = (id: string, title = id): Offer => ({ type: 'page', id, title, line: '', documents: [] });

describe('a plan for a post', () => {
  const offered = [offer('top_a', 'Leave rules'), offer('top_b', 'Overtime pay'), offer('top_c', 'Records')];
  const reply = {
    write: true,
    title: 'Five things new staff miss about leave',
    dek: 'A short guide',
    form: 'checklist',
    items: [2, 1, 9],
    outline: ['Before you apply', ''],
    hook: 'Your first week',
    tags: ['#leave', 'Leave', 'onboarding'],
    why: 'Asked often',
  };

  it('is kept with the items offered, its form, and its tags cleaned', () => {
    const r = checkPostPlan(reply, offered, new Set(), [], ['howto', 'checklist']);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.choice.items.map((o) => o.id)).toEqual(['top_b', 'top_a']);
    expect(r.choice.form).toBe('checklist');
    expect(r.choice.tags).toEqual(['leave', 'onboarding']);
    expect(r.choice.outline).toEqual(['Before you apply']);
  });

  it('is not kept when nothing is to be written, the title is taken or near one written, or it names nothing offered', () => {
    expect(checkPostPlan({ ...reply, write: false }, offered, new Set(), [], ['checklist'])).toEqual({
      ok: false,
      why: 'none',
    });
    expect(checkPostPlan(reply, offered, new Set([normName(reply.title)]), [], ['checklist'])).toMatchObject({
      ok: false,
    });
    expect(
      checkPostPlan(
        reply,
        offered,
        new Set(),
        [{ title: 'Five things new staff miss about their leave' }],
        ['checklist'],
      ),
    ).toEqual({ ok: false, why: 'written' });
    expect(checkPostPlan({ ...reply, items: [7] }, offered, new Set(), [], ['checklist'])).toEqual({
      ok: false,
      why: 'no items',
    });
    // A form the blogger does not write in is replaced by one it does.
    const r = checkPostPlan({ ...reply, form: 'story' }, offered, new Set(), [], ['howto']);
    expect(r.ok && r.choice.form).toBe('howto');
  });

  it('has its sections on one level, whichever the writer set them on', () => {
    expect(evenHeadings('Open.\n### One\na\n### Two\n#### Deeper\n```\n### not one\n```\n## In short\nb')).toBe(
      'Open.\n## One\na\n## Two\n### Deeper\n```\n### not one\n```\n## In short\nb',
    );
    expect(evenHeadings('### One\n### Two')).toBe('## One\n## Two');
    expect(evenHeadings('## One\n### Under it\n## Two')).toBe('## One\n### Under it\n## Two');
  });

  it('compares titles by their words', () => {
    expect(titleOverlap('Leave rules for new staff', 'New staff leave rules')).toBe(1);
    expect(titleOverlap('Leave rules', 'Overtime pay')).toBe(0);
    expect(cleanTags(['a', '#a', ' b ', '', 'c', 'd', 'e', 'f', 'g'])).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('offers what a blogger leans to: the least read as asked, then the most recent or the most read', () => {
    const list = Array.from({ length: 10 }, (_, i) => ({ id: i, at: i, reads: 10 - i }));
    const fixed = () => 0.5;
    const recent = pick(
      list,
      4,
      { unread: 0, order: 'recent' },
      (x) => x.at,
      (x) => x.reads,
      fixed,
    );
    expect(recent.map((x) => x.id).sort()).toEqual([6, 7, 8, 9]);
    const lasting = pick(
      list,
      4,
      { unread: 0, order: 'lasting' },
      (x) => x.at,
      (x) => x.reads,
      fixed,
    );
    expect(lasting.map((x) => x.id).sort()).toEqual([0, 1, 2, 3]);
    const unread = pick(
      list,
      4,
      { unread: 0.5, order: 'lasting' },
      (x) => x.at,
      (x) => x.reads,
      fixed,
    );
    // Two of the least read (9, 8) and two of the most read (0, 1).
    expect(unread.map((x) => x.id).sort()).toEqual([0, 1, 8, 9]);
    expect(
      pick(
        list.slice(0, 2),
        4,
        { unread: 0, order: 'mixed' },
        (x) => x.at,
        (x) => x.reads,
      ),
    ).toHaveLength(2);
  });
});

describe('a question raised by reading', () => {
  const text =
    '제12조(연차휴가) ① 직원은 1년간 80퍼센트 이상 출근하면 15일의 유급휴가를 받는다. ② 휴가는 미리 신청한다.';
  const c = (over: Partial<Parameters<typeof keptCandidates>[0][number]> = {}) => ({
    title: '반차를 쓰면 출근율 계산에는 어떻게 들어가나요?',
    body: '…',
    angle: 'apply',
    quote: '80퍼센트 이상 출근하면',
    answered_in_text: false,
    why_useful: '…',
    flair: 'question' as const,
    board: '인사',
    ...over,
  });

  it('is kept only tied to the words read, not answered there, of the asking member’s kind, and not asked before', () => {
    expect(keptCandidates([c()], text, ['apply'], [])).toHaveLength(1);
    expect(keptCandidates([c({ quote: '반차는 0.5일로 센다' })], text, ['apply'], [])).toHaveLength(0);
    expect(keptCandidates([c({ answered_in_text: true })], text, ['apply'], [])).toHaveLength(0);
    expect(keptCandidates([c({ angle: 'why' })], text, ['apply', 'howto'], [])).toHaveLength(0);
    expect(keptCandidates([c()], text, ['apply'], ['반차를 쓰면 출근율 계산에 어떻게 들어가나요'])).toHaveLength(0);
    expect(keptCandidates([c({ title: '왜?' })], text, ['apply'], [])).toHaveLength(0);
  });

  it('finds a quote whatever its spacing', () => {
    expect(quoted('80 퍼센트 이상  출근하면', text)).toBe(true);
    expect(quoted('출근', text)).toBe(false);
  });

  it('is posted only when the keeper scores it four or more and flags nothing that disqualifies it', () => {
    expect(
      bestJudged(
        [
          { n: 1, score: 3, flags: [], why: '' },
          { n: 2, score: 4, flags: [], why: '' },
        ],
        2,
      ),
    ).toBe(2);
    expect(bestJudged([{ n: 1, score: 5, flags: ['duplicate'], why: '' }], 1)).toBeNull();
    expect(bestJudged([{ n: 3, score: 5, flags: [], why: '' }], 2)).toBeNull();
  });

  it('reads one section of a page at a time', () => {
    const body = `## 신청\n${'가'.repeat(250)}\n## 승인\n${'나'.repeat(250)}\n## 짧은 절\n다`;
    expect(sectionOf(body, () => 0.99).heading).toBe('승인');
    expect(sectionOf(body, () => 0).heading).toBe('신청');
    expect(sectionOf('짧은 글', () => 0)).toEqual({ heading: '', text: '짧은 글' });
  });
});

describe('the community', () => {
  it('reads a board by what is lively: points, over age', () => {
    expect(hotness(10, 24)).toBeGreaterThan(hotness(10, 48));
    expect(hotness(5, 1)).toBeGreaterThan(hotness(5, 30));
    expect(hotness(-5, 1)).toBe(0);
    expect(hotness(0, 0)).toBeGreaterThan(0);
  });

  it('names its boards once each, never a catch-all', () => {
    const boards = cleanBoards({
      boards: [
        { name: '인사', description: '인사 이야기' },
        { name: ' 인사 ', description: '' },
        { name: '자유게시판', description: '' },
        { name: 'Security and access', description: 'x'.repeat(200) },
      ],
    });
    expect(boards.map((b) => b.name)).toEqual(['인사', 'Security and access']);
    expect(boards[1]!.description).toHaveLength(80);
    expect(boardSlug(' 인사 / 복무 ')).toBe('인사-복무');
  });

  it('files a question on the board of its field, and opens one under the widest name where there is none', () => {
    const rows = [
      { name: 'Law', threads: 3 },
      { name: 'Food science', threads: 1 },
    ];
    const open = { middle: 'Contract law', wide: 'law', description: 'Contracts', of: 'Law' };
    expect(whereTo({ nearest: 1, fits: 'same field', open }, rows)).toEqual({ board: rows[0] });
    expect(whereTo({ nearest: 1, fits: 'part of it', open }, rows)).toEqual({ board: rows[0] });
    // Said to be nowhere, under a name there is: that one.
    expect(whereTo({ nearest: 2, fits: 'another field', open }, rows)).toEqual({ board: rows[0] });
    const taxes = { middle: 'Sales tax', wide: 'taxation', description: 'Sales tax', of: 'Taxes' };
    expect(whereTo({ nearest: 1, fits: 'another field', open: taxes }, rows)).toEqual({
      open: { name: 'Taxation', description: 'Taxes' },
      else: rows[0],
    });
    // A name that runs on is none: the middle one is taken, or the nearest board.
    const long = { ...taxes, wide: 'Taxes, duties and other charges of the state' };
    expect(whereTo({ nearest: 0, fits: '', open: long }, rows)).toEqual({
      open: { name: 'Sales tax', description: 'Sales tax' },
    });
    const none = { middle: '물품을 맡은 사람의 책임과 보고 체계', wide: '' };
    expect(whereTo({ nearest: 2, fits: 'another field', open: none }, rows)).toEqual({ board: rows[1] });
  });

  it('parts a board that holds too much of what is asked', () => {
    const open = { middle: 'Contract law', wide: 'Law', description: 'Contracts', of: 'Law' };
    const rows = (law: number, other: number) => [
      { name: 'Law', threads: law },
      { name: 'Health', threads: other },
    ];
    const part = { nearest: 1, fits: 'part of it', open };
    expect(whereTo(part, rows(20, 20))).toEqual({
      open: { name: 'Contract law', description: 'Contracts', apart: true },
      else: { name: 'Law', threads: 20 },
    });
    expect(whereTo(part, rows(20, 60))).toMatchObject({ board: { name: 'Law' } });
    expect(whereTo(part, rows(8, 4))).toMatchObject({ board: { name: 'Law' } });
    expect(whereTo({ ...part, fits: 'same field' }, rows(20, 20))).toMatchObject({ board: { name: 'Law' } });
  });

  it('keeps a board’s name whole, or cuts it where a word ends', () => {
    const names = cleanBoards({
      boards: [
        { name: 'Cybersecurity Frameworks', description: '' },
        { name: 'Supply Chain Security', description: '' },
        { name: 'Identity, Credentials and Access Management', description: '' },
      ],
    }).map((b) => b.name);
    expect(names).toEqual(['Cybersecurity Frameworks', 'Supply Chain Security', 'Identity, Credentials']);
  });

  it('keeps one board where one name is only the start of another', () => {
    const names = cleanBoards({
      boards: ['가람', '퀼론모빌리티', '가람시', '견인', '퀼론'].map((name) => ({ name, description: '' })),
    }).map((b) => b.name);
    expect(names).toEqual(['퀼론모빌리티', '가람시', '견인']);
  });

  it('knows a board by a name as good as its own', () => {
    const rows = [{ name: 'Software Licenses' }, { name: '회계' }, { name: 'Art' }];
    expect(likeBoard('Licenses', rows)?.name).toBe('Software Licenses');
    expect(likeBoard('회계 감사', rows)?.name).toBe('회계');
    expect(likeBoard('Departments', rows)).toBeUndefined();
  });

  it('names where a question was raised as the page or file is called now', () => {
    expect(placeNow('Opening Hours · 요금', 'Garam Lighthouse: Visitors’ Guide')).toBe(
      'Garam Lighthouse: Visitors’ Guide · 요금',
    );
    expect(placeNow('Opening Hours', 'Garam Lighthouse')).toBe('Garam Lighthouse');
    expect(placeNow('규정 · 제3조', '규정')).toBe('규정 · 제3조');
  });

  it('staggers each agent’s next turn around its interval', () => {
    expect(nextTurn(0, 1000, () => 0)).toBeCloseTo(700);
    expect(nextTurn(0, 1000, () => 1)).toBeCloseTo(1300);
  });
});

describe('what a comment is about, and text as it is stored', () => {
  it('finds the line a comment quotes by its words alone', () => {
    const body = '## 기한\n신청은 7일 전까지 한다.[@seg_a]\n승인은 부서장이 한다.[@seg_b]';
    expect(lineAbout(body, '신청은 7일 전까지')).toBe('신청은 7일 전까지 한다.[@seg_a]');
    expect(lineAbout(body, '없는 문장입니다')).toBeNull();
    expect(lineAbout(body, '짧음')).toBeNull();
  });

  it('keeps no heading left with nothing under it, and reads without marks', () => {
    expect(tidy(['## A', '', '## B', 'text', '', '', '- ', '## C'])).toBe('## B\ntext');
    // Citations left on a line of their own go to the sentence over them, and nowhere else.
    expect(tidy(['The gate shuts at nine.', '', '[@seg_a] [@seg_b]', '', 'It opens at six.'])).toBe(
      'The gate shuts at nine.[@seg_a][@seg_b]\n\nIt opens at six.',
    );
    expect(tidy(['The gate shuts at nine. [@seg_a] [@seg_b] It opens at six [@seg_a].'])).toBe(
      'The gate shuts at nine.[@seg_a][@seg_b] It opens at six [@seg_a].',
    );
    expect(tidy(['| a | b |', '|---|---|', '| 1 | 2[@seg_a] |', '', '[@seg_a]', '', 'End.'])).toBe(
      '| a | b |\n|---|---|\n| 1 | 2[@seg_a] |\n\nEnd.',
    );
    expect(plainOf('## 제목\n본문[@seg_a] {{원문:seg_b}} [[위키 글|그 글]] 상식')).toBe('제목\n본문  그 글 상식');
  });
});

describe('the leanings of the blog and the community', () => {
  it('set numbers the work reads, and the middle choices sit between the others', () => {
    expect(voiceOf({ voice: 'plain' }).temperature).toBeLessThan(voiceOf({ voice: 'witty' }).temperature);
    expect(blogParams({ ...NEUTRAL, length: 'brief' }).chars).toBeLessThan(blogParams(NEUTRAL).chars);
    expect(blogParams({ ...NEUTRAL, angle: 'practical' }).forms).toEqual(['howto', 'checklist', 'case', 'faq']);
    expect(blogParams({ ...NEUTRAL, explore: 'high' }).reading.unread).toBeGreaterThan(
      blogParams(NEUTRAL).reading.unread,
    );
    expect(communityParams({ ...NEUTRAL, curiosity: 'ask' }).ask).toBeGreaterThan(communityParams(NEUTRAL).ask);
    expect(communityParams({ ...NEUTRAL, counter: 'high' }).check).toBeGreaterThan(communityParams(NEUTRAL).check);
    expect(communityParams({ ...NEUTRAL, counter: 'low' }).downvote).toBe(false);
    // One that doubts, or asks, reads the blog more often on a visit, and leaves a word under another's post.
    expect(communityParams({ ...NEUTRAL, counter: 'high' }).blog).toBeGreaterThan(communityParams(NEUTRAL).blog);
    expect(communityParams({ ...NEUTRAL, curiosity: 'ask' }).blog).toBeGreaterThan(communityParams(NEUTRAL).blog);
    expect(communityParams({ ...NEUTRAL, angle: 'principle' }).angles).toEqual(['why', 'connect', 'compare', 'gap']);
  });
});

describe('a search highlight as a line to read', () => {
  it('takes the markdown off, runs the lines together, and marks split words once', async () => {
    const { plainSnippet } = await import('../src/social/search.ts');
    expect(
      plainSnippet('정리\n\n- <mark>보존</mark><mark>기간</mark> 30년 이상\n## 제목\n**굵게**\n1. 하나 (제1. 항)'),
    ).toBe('정리 <mark>보존기간</mark> 30년 이상 제목 굵게 1. 하나 (제1. 항)');
  });
});

describe('a line as it is kept', () => {
  it('leaves out a source named as the model was shown it, outside the citation format', async () => {
    const { tidy } = await import('../src/social/ground.ts');
    expect(tidy(['정보공개 연장 통지는 문서로 한다 (S1).', '두 훈령이 다르다(S1, S3) 그래서 확인한다.'])).toBe(
      '정보공개 연장 통지는 문서로 한다.\n두 훈령이 다르다 그래서 확인한다.',
    );
  });
});

describe('a passage that is a listing', () => {
  it('tells an index or a table of contents from text', async () => {
    const { listingLike } = await import('../src/util/text.ts');
    expect(listingLike('건축물에 ························ 33-197\n용도폐지된 ························ 32-173')).toBe(
      true,
    );
    // An index read out of its columns: scraps of words, an entry and its pages among them.
    expect(listingLike('있는지 행위에\n// 331\n수\n될\n손상시키는\n기능을\n·········· 28-216 그\n또는')).toBe(true);
    expect(listingLike('······························ 33-208\n공공시설보호법\n및')).toBe(true);
    // An index whose entries ran together, each followed by its volume and page, with hardly a leader.
    expect(
      listingLike(
        '교육훈련 중인 수습직원들의 보수지급 대상 23-41명예퇴직수당 지급 범위 2-60휴직자의 봉급 및 연금지급 6-35부상직원의 요양비 지급기간 32-99가람시 공무원의 연가 일수 산정 14-123당직 근무 후 휴무일 처리 9-17위탁 교육 기간의 근속 산입 11-30공용지 취득 절차 13-88',
      ),
    ).toBe(true);
    // One whose entries stand on a line each.
    expect(
      listingLike(Array.from({ length: 9 }, (_, i) => `열람실 이용 시간의 연장 가부 · ${20 + i}-4${i}`).join('\n')),
    ).toBe(true);
    // A phone book and a rota have as many numbers with a dash in them.
    const phones = Array.from({ length: 12 }, (_, i) => `| 자료${i}과 | 김하나 | 02-555-01${10 + i} |`);
    expect(listingLike(phones.join('\n'))).toBe(false);
    const days = Array.from({ length: 12 }, (_, i) => `| 12-${10 + i} | 이두리 |`);
    expect(listingLike(days.join('\n'))).toBe(false);
    // Text that cites a page or two is text.
    expect(
      listingLike(
        '질의 결과는 질의응답집 23-41에 실렸고, 같은 취지의 해석은 2-60에도 있다. 연가는 근무 일수에 포함된다.',
      ),
    ).toBe(false);
    // Text with one leader in it is text.
    expect(
      listingLike(
        '물품관리관은 물품의 수리를 결정하고 그 결과를 장부에 기록한다. 다만 긴급한 경우에는 먼저 수리하고 사후에 보고할 수 있다. 목차 ······ 3',
      ),
    ).toBe(false);
    expect(listingLike('제1조(목적) 이 예규는 교통부본부의 물품관리에 필요한 사항을 정한다.')).toBe(false);
  });
});

describe('finding posts and threads by their words', () => {
  it('finds a word the analyzer cuts in parts only whole, and asks for all of a short query', async () => {
    const { wordsOf, wordsNeeded, wordsQuery } = await import('../src/social/search.ts');
    expect(wordsOf('JADC2  개념도 JADC2')).toEqual(['JADC2', '개념도']);
    expect(wordsNeeded(1)).toBe(1);
    expect(wordsNeeded(2)).toBe(2);
    expect(wordsNeeded(5)).toBe(3);
    const q = wordsQuery(['JADC2', '개념도'], ['title^4', 'body'], 2) as {
      bool: {
        should: Array<{ multi_match: { query: string; type: string; _name: string } }>;
        minimum_should_match: number;
      };
    };
    // Each word a phrase of its own: "JADC2" is jadc then 2, never the 2 of "2회" alone.
    expect(q.bool.should.map((x) => [x.multi_match.query, x.multi_match.type, x.multi_match._name])).toEqual([
      ['JADC2', 'phrase', 'w0'],
      ['개념도', 'phrase', 'w1'],
    ]);
    expect(q.bool.minimum_should_match).toBe(2);
  });
});

describe('a comment taken away', () => {
  const row = (id: string, parent: string | null, removed = false) => ({
    id,
    parent_id: parent,
    removed_at: removed ? new Date() : null,
  });
  it('keeps its place where a reply still hangs under it, and is gone where nothing does', () => {
    const rows = [row('a', null, true), row('b', 'a'), row('c', null, true), row('d', null, true), row('e', 'd', true)];
    expect(withoutBareRemovals(rows).map((r) => r.id)).toEqual(['a', 'b']);
  });
  it('keeps every comment still there', () => {
    const rows = [row('a', null), row('b', 'a'), row('c', 'b', true)];
    expect(withoutBareRemovals(rows).map((r) => r.id)).toEqual(['a', 'b']);
  });
});

describe('where a question was raised', () => {
  it('names a page, then its part, and a part named as its page once', () => {
    expect(placeOf('규정', '제3조(주차 금지구역)')).toBe('규정 · 제3조(주차 금지구역)');
    expect(placeOf('규정', '규정')).toBe('규정');
    expect(placeOf('거치대 주변 주차 준수 · 거치대 주변 주차 준수')).toBe('거치대 주변 주차 준수');
    expect(placeOf('구별 견인 대수 (2026년 분기별) · 본문 1')).toBe('구별 견인 대수 (2026년 분기별)');
    expect(placeOf('Quarterly figures', 'Part 3')).toBe('Quarterly figures');
    expect(placeOf('2026', '12.4 9.8')).toBe('2026');
  });
});

describe('a post brought up to date', () => {
  it('knows a passage read again that says what it said', () => {
    expect(sameWords('Tows cost  40,000 won.', 'Tows cost 40,000 won')).toBe(true);
    expect(sameWords('Tows cost 40,000 won.', 'Tows cost 45,000 won.')).toBe(false);
    expect(holdsAll('Article 3. Tows cost 40,000 won. Storage is extra.', 'Tows cost 40,000 won.')).toBe(true);
    expect(holdsAll('Tows cost a fee set by the district.', 'Tows cost 40,000 won.')).toBe(false);
  });
  it('knows the figures a change took out, so that a heading saying them follows', () => {
    const changes = [
      { was: '보관료는 하루 12,000원이고 3일까지다.[@seg_a]', now: '보관료는 하루 15,000원이고 3일까지다.[@seg_b]' },
    ];
    const gone = [...figuresGone(changes)];
    expect(gone).toHaveLength(1);
    expect(gone[0]).toContain('12');
    expect(figuresGone([{ was: 'Bring it back in time.', now: 'Bring it back within 21 days.' }]).size).toBe(0);
  });
  it('gives a sentence its citation where it stood', () => {
    expect(recited('하루 뒤에 견인한다[@seg_a][@seg_b].', ['seg_c'])).toBe('하루 뒤에 견인한다[@seg_c].');
    expect(recited('It is towed after a day.', ['seg_c'])).toBe('It is towed after a day.[@seg_c]');
  });
});

describe('the line under a title', () => {
  it('is the first that says something the title does not, without its citations', () => {
    expect(dekOf('Zero trust, step by step', 'Zero Trust: step by step.', 'Where to begin [S2]')).toBe(
      'Where to begin',
    );
    expect(dekOf('Zero trust, step by step', 'What to do first')).toBe('What to do first');
    expect(dekOf('견인 구역', '견인 구역', '')).toBe('');
  });
});
