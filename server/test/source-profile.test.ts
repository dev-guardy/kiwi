/**
 * What is kept of a model's reading of a source, and the title a source is shown under. No
 * model and no database: the check (ingest/profile-check.ts) and the title choice
 * (ingest/cover.ts) are pure functions of what they are given.
 */
import { describe, expect, it } from 'vitest';
import {
  asPrinted,
  balanced,
  bannerLines,
  type CoverLine,
  casedFrom,
  chooseIssuer,
  chooseTitle,
  coverOf,
  isBanner,
  namesOnlyItsKind,
  noteName,
  partNames,
  prominentLine,
  type Recurrence,
  tidy,
  titleShaped,
  titleWorthReplacing,
  withItsTime,
} from '../src/ingest/cover.ts';
import { checkProfile, plainlyDescribed, realDate } from '../src/ingest/profile-check.ts';
import { retitleWanted } from '../src/ingest/profile-task.ts';

describe('what a source without a title is said to be', () => {
  const log = ['[09:02] mara: the pump trips again', '[10:26] teo: which one?'];

  it('names no day or year the source does not have', () => {
    expect(plainlyDescribed('#pump-room, 2026-03-26', log)).toBe('#pump-room');
    expect(plainlyDescribed('#pump-room IRC channel, March 2026', log)).toBe('#pump-room IRC channel');
    expect(plainlyDescribed('Log of 2026', log)).toBeUndefined();
    expect(plainlyDescribed('#pump-room, March 2026', [...log, '3/14/26'])).toBe('#pump-room, March 2026');
    expect(plainlyDescribed('서누리와 류도담, 2026년 12월 1일', ['[오전 9:02] …', 'KakaoTalk_20261201.txt'])).toBe(
      '서누리와 류도담, 2026년 12월 1일',
    );
  });

  it('names a day only as the source has it', () => {
    expect(plainlyDescribed('#pump-room, 2026-05-11', ['5/11/26 9:02 AM - mara: it trips again'])).toBe(
      '#pump-room, 2026-05-11',
    );
    expect(plainlyDescribed('#pump-room, 2026-05-11', ['pump-room-2026.log', '[05:11] mara: it trips again'])).toBe(
      '#pump-room',
    );
    expect(plainlyDescribed('Mail to the tenants, 4 October 2012', ['Date: 2012-10-04 09:20'])).toBe(
      'Mail to the tenants, 4 October 2012',
    );
  });

  it('is no example of the instructions', () => {
    const orders = [{ ordinal: 0, text: '| order | item | price |\n|---|---|---|\n| 1 | hinge | 4.20 |' }];
    const read = (said: string) =>
      checkProfile({ described_title: { v: said, c: 0.8, s: [1] } }, { segments: orders, cover: [] }).profile
        .described_title?.value;
    expect(read('가람 부품점 주문')).toBeUndefined();
    expect(read('부품 주문 목록')).toBe('부품 주문 목록');
  });

  it('does not string its columns together', () => {
    expect(plainlyDescribed('contact list of people with organisations, posts, numbers and notes', log)).toBe(
      'contact list of people',
    );
    expect(plainlyDescribed('부품 재고 목록 (품목, 창고, 수량, 단가)', log)).toBe('부품 재고 목록');
    expect(plainlyDescribed('Mara Quill with Teo Lind about the pump', log)).toBe(
      'Mara Quill with Teo Lind about the pump',
    );
    expect(plainlyDescribed('store data by prefecture (Tokyo and Osaka)', log)).toBe(
      'store data by prefecture (Tokyo and Osaka)',
    );
  });

  it('may spell a name in the letters of the wiki', () => {
    const chat = [
      {
        ordinal: 0,
        text: '[오전 9:02] 서누리: 보일러 점검 목요일 10시로 옮김\n[오전 9:03] 류도담: 안내는 누가 하나요?',
      },
    ];
    const read = (whose: string, said: string) =>
      checkProfile(
        { described_title: { v: said, c: 0.8, s: [1] }, stance: [{ kind: 'facts', whose, c: 0.8, s: [1] }] },
        { segments: chat, cover: [] },
      ).profile.described_title?.value;
    expect(read('Seo Nuri', 'Seo Nuri and Ryu Dodam about the boiler')).toBe('Seo Nuri and Ryu Dodam about the boiler');
    expect(read('서누리 and 류도담', '서누리 and 류도담 about the boiler')).toBe('서누리 and 류도담 about the boiler');
    expect(read('가람관리', '가람관리 직원들의 보일러 대화')).toBeUndefined();
  });
});

// A short analyst report: passages are shown to the model numbered from 1 (ordinal + 1).
const passages = [
  { ordinal: 0, text: 'COMPANY UPDATE\n2026.07.30\n서린투자리서치\n투자의견 BUY (유지) 목표주가 48,000원' },
  { ordinal: 1, text: '수주는 멈추지 않는다\n2Q26 영업이익은 시장 기대를 웃돌았다.' },
  { ordinal: 2, text: '본 자료는 투자 판단의 참고 자료이며 2026년 7월 29일 종가 기준이다.' },
];
const check = (reply: unknown, cover: string[] = []) => checkProfile(reply, { segments: passages, cover });

describe('profile check', () => {
  it('keeps a value only with passages that exist', () => {
    const { profile, dropped } = check({
      kinds: [{ label: 'Analyst  Report', c: 0.9, s: [1] }],
      issuer: { v: '서린투자리서치', c: 0.95, s: [1] },
      subjects: { v: ['RoveDock'], c: 0.8, s: [] },
      languages: { v: ['ko'], c: 0.9, s: [7] },
    });
    expect(profile.kinds).toEqual([{ value: 'analyst report', segments: [0], confidence: 0.9 }]);
    expect(profile.issuer).toEqual({ value: '서린투자리서치', segments: [0], confidence: 0.95 });
    expect(profile.subjects).toBeUndefined();
    expect(profile.languages).toBeUndefined();
    expect(dropped).toEqual(
      expect.arrayContaining([
        { field: 'subjects', reason: 'no_evidence' },
        { field: 'languages', reason: 'no_evidence' },
      ]),
    );
  });

  it('leaves out what the model is unsure of', () => {
    const { profile, dropped } = check({
      issuer: { v: '서린투자리서치', c: 0.4, s: [1] },
      dates: { as_of: { v: '2026-07-29', c: 0.5, s: [3] } },
    });
    expect(profile.issuer).toBeUndefined();
    expect(profile.dates.as_of).toBeUndefined();
    expect(dropped).toEqual([
      { field: 'issuer', reason: 'unsure' },
      { field: 'dates.as_of', reason: 'unsure' },
    ]);
    // Nothing unknown is written as empty: the keys are absent.
    expect(Object.keys(profile.dates)).toEqual([]);
  });

  it('names nobody the passages do not name as whose statements they are, nor in the words of its own', () => {
    const { profile } = check({
      stance: [
        { kind: 'facts', whose: '나인폴드전자', c: 0.9, s: [1] },
        { kind: 'opinions', whose: '서린투자리서치', c: 0.9, s: [1] },
      ],
      applies_to: { v: { text: '나인폴드전자 직원 112명의 인사 정보', entities: [] }, c: 0.8, s: [1] },
      excludes: { v: { text: '계약직 직원', entities: [] }, c: 0.8, s: [1] },
      described_title: { v: '나인폴드전자 직원 명부', c: 0.8, s: [1] },
    });
    expect(profile.stance.map((s) => [s.kind, s.whose])).toEqual([
      ['facts', null],
      ['opinions', '서린투자리서치'],
    ]);
    expect(profile.applies_to).toBeUndefined();
    expect(profile.described_title).toBeUndefined();
    expect(profile.excludes?.value.text).toBe('계약직 직원');
  });

  it('keeps copied values only when the passages hold them', () => {
    const { profile, dropped } = check({
      issuer: { v: '나인폴드리서치', c: 0.9, s: [1] },
      title: { v: '수주는 멈추지 않는다', c: 0.9, s: [2] },
      authors: { v: ['홍길동'], c: 0.9, s: [1] },
      identifiers: { report_id: { v: 'COMPANY UPDATE', c: 0.8, s: [1] } },
    });
    expect(profile.issuer).toBeUndefined();
    expect(profile.title?.value).toBe('수주는 멈추지 않는다');
    expect(profile.authors).toBeUndefined();
    expect(profile.identifiers.report_id?.value).toBe('COMPANY UPDATE');
    expect(dropped).toEqual(
      expect.arrayContaining([
        { field: 'issuer', reason: 'not_in_source' },
        { field: 'authors', reason: 'not_in_source' },
      ]),
    );
  });

  it('keeps a date only when it is a real one whose year the passages print', () => {
    const { profile, dropped } = check({
      dates: {
        issued: { v: '2026-07-30', c: 0.9, s: [1] },
        as_of: { v: '2026-02-30', c: 0.9, s: [3] },
        effective: { v: '2019-01-01', c: 0.9, s: [2] },
      },
    });
    expect(profile.dates.issued?.value).toBe('2026-07-30');
    expect(profile.dates.as_of).toBeUndefined();
    expect(profile.dates.effective).toBeUndefined();
    expect(dropped).toEqual(
      expect.arrayContaining([
        { field: 'dates.as_of', reason: 'not_in_source' },
        { field: 'dates.effective', reason: 'not_in_source' },
      ]),
    );
    expect([realDate('2026'), realDate('2026-13'), realDate('2024-02-29'), realDate('2025-02-29')]).toEqual([
      true,
      false,
      true,
      false,
    ]);
  });

  it('keeps a date of taking effect only for a document that lays down rules', () => {
    // A bulletin reporting when a regulation takes effect: the date is the regulation's.
    const bulletin = check({
      stance: [{ kind: 'facts', whose: '교통정책과', c: 0.9, s: [2] }],
      dates: { effective: { v: '2026-07-29', c: 0.9, s: [3] } },
    });
    expect(bulletin.profile.dates.effective).toBeUndefined();
    expect(bulletin.dropped).toContainEqual({ field: 'dates.effective', reason: 'not_rules' });
    const rules = check({
      stance: [{ kind: 'rules', whose: '가람시장', c: 0.9, s: [2] }],
      dates: { effective: { v: '2026-07-29', c: 0.9, s: [3] } },
    });
    expect(rules.profile.dates.effective?.value).toBe('2026-07-29');
  });

  it("keeps a description only for a source with no title, in the model's own words", () => {
    const described = check({ described_title: { v: '구별 분기 견인 실적', c: 0.8, s: [1] } });
    expect(described.profile.described_title?.value).toBe('구별 분기 견인 실적');
    const titled = check({
      title: { v: '수주는 멈추지 않는다', c: 0.9, s: [2] },
      described_title: { v: '모빌리티 리포트', c: 0.8, s: [1] },
    });
    expect(titled.profile.described_title).toBeUndefined();
    // One that does not tell which document this is stands with what it is of.
    const untold = check({
      title: { v: '수주는 멈추지 않는다', tells: false, c: 0.9, s: [2] },
      described_title: { v: '모빌리티 리포트', c: 0.8, s: [1] },
    });
    expect(untold.profile.title).toMatchObject({ value: '수주는 멈추지 않는다', tells: false });
    expect(untold.profile.described_title?.value).toBe('모빌리티 리포트');
    // A title that no line holds is the model's own words: what the file is, where nothing else says it.
    const own = check({ title: { v: '구별 견인 대수', c: 0.9, s: [1] } });
    expect(own.profile.title).toBeUndefined();
    expect(own.profile.described_title?.value).toBe('구별 견인 대수');
  });

  it('keeps a stated relation only with the quoted passage', () => {
    const { profile } = check({
      stated_relations: [
        {
          kind: 'corrects',
          target: '7월 23일자 보고서',
          passage: '2Q26 영업이익은 시장 기대를 웃돌았다',
          c: 0.9,
          s: [2],
        },
        { kind: 'retracts', target: '6월 보고서', passage: '이 보고서는 6월 보고서를 철회한다', c: 0.9, s: [2] },
      ],
    });
    expect(profile.stated_relations.map((r) => r.kind)).toEqual(['corrects']);
  });
});

/**
 * The first page of a report as such reports print it: page-header furniture ("COMPANY",
 * "UPDATE") in large type, a date, the company printed largest, then the report's headline,
 * summary bullets and a rating line.
 */
const reportCover: CoverLine[] = [
  { text: 'COMPANY', page: 1, scale: 2.7 },
  { text: 'UPDATE', page: 1, scale: 2.7 },
  { text: '2026. 7. 23', page: 1, scale: 1.3 },
  { text: '퀼론모빌리티 (900120)', page: 1, scale: 3.2 },
  { text: '2Q26 Review: 견인비 부담을 넘어서', page: 1, scale: 1.9 },
  { text: '• 2분기 영업이익은 견인 비용 증가로 컨센서스 4.8% 하회', page: 1, scale: 1.6 },
  { text: 'BUY (유지) 목표주가 48,000원', page: 1, scale: 1.4 },
  { text: '2Q26 실적은 견인·보관료 증가의 영향을 받았다.', page: 1 },
];

describe('title of a source', () => {
  it("takes the model's title when the cover holds it, and keeps the line it was printed as", () => {
    const choice = chooseTitle({
      modelTitle: '퀼론모빌리티 (900120): 2Q26 Review: 견인비 부담을 넘어서',
      modelConfidence: 0.9,
      supportingText: [],
      cover: reportCover,
      hints: ['COMPANY'],
      filename: 'quillon_0723.pdf',
    });
    expect(choice).toMatchObject({
      title: '퀼론모빌리티 (900120): 2Q26 Review: 견인비 부담을 넘어서',
      from: 'model',
      printed: '2Q26 Review: 견인비 부담을 넘어서',
      uncertain: false,
    });
    // What a person could pick instead: the prominent lines, the parser's guess, the file name.
    expect(choice.candidates.map((c) => c.title)).toEqual(
      expect.arrayContaining(['퀼론모빌리티 (900120)', 'COMPANY', 'quillon_0723']),
    );
  });

  it('without a model, takes the most prominent line, never a date, a bullet or a rating, and marks it unsure', () => {
    const choice = chooseTitle({
      supportingText: [],
      cover: reportCover,
      hints: ['COMPANY'],
      filename: 'quillon_0723.pdf',
    });
    expect(choice).toMatchObject({ title: '퀼론모빌리티 (900120)', from: 'cover', uncertain: true });
    expect(choice.candidates.map((c) => c.title)).toContain('2Q26 Review: 견인비 부담을 넘어서');
    expect(
      prominentLine([
        { text: '2026.01.07', scale: 3 },
        { text: '• 요약', scale: 2 },
      ]),
    ).toBeUndefined();
  });

  it("does not take a model's title the source does not hold", () => {
    const choice = chooseTitle({
      modelTitle: '퀼론모빌리티, 하반기 이용 회복으로 실적 반등 전망',
      modelConfidence: 0.95,
      supportingText: [],
      cover: reportCover,
      hints: [],
      filename: 'x.pdf',
    });
    expect(choice).toMatchObject({ title: '퀼론모빌리티 (900120)', from: 'cover' });
  });

  it("never takes a table's header row for a title; a data file is shown under what it holds", () => {
    const header = '| 구 | 분기 | 견인 대수(대) | 보관료 수입(천원) |';
    expect(
      chooseTitle({ supportingText: [], cover: [], hints: [header], filename: 'towing-by-district.csv' }),
    ).toMatchObject({ title: 'towing-by-district', from: 'filename' });
    const described = chooseTitle({
      describedTitle: '구별 분기 견인 대수와 보관료 수입',
      supportingText: [],
      cover: [],
      hints: [header],
      filename: 'towing-by-district.csv',
    });
    expect(described).toMatchObject({ title: '구별 분기 견인 대수와 보관료 수입', from: 'described', uncertain: true });
    expect(described.candidates.map((c) => c.title)).toEqual(['towing-by-district']);
    // It begins as a title does, unless its first word is written its own way.
    for (const [says, title] of [
      ['staff contacts of the logistics company', 'Staff contacts of the logistics company'],
      ['e-mail addresses by office', 'E-mail addresses by office'],
      ['iPhone repairs by month', 'iPhone repairs by month'],
    ] as const)
      expect(
        chooseTitle({ describedTitle: says, supportingText: [], cover: [], hints: [], filename: 'x.csv' }),
      ).toMatchObject({ title, from: 'described' });
    // A title it gives itself comes first.
    expect(
      chooseTitle({
        modelTitle: '분기별 견인 실적',
        modelConfidence: 0.9,
        describedTitle: '견인 표',
        supportingText: ['분기별 견인 실적'],
        cover: [],
        hints: [],
        filename: 'x.csv',
      }),
    ).toMatchObject({ from: 'model' });
    // A description replaces a header row standing as a title, nothing title-shaped.
    expect(retitleWanted(header, { title: '구별 견인 실적', from: 'described' })).toBe(true);
    expect(retitleWanted('가람시 견인 현황', { title: '구별 견인 실적', from: 'described' })).toBe(false);
  });

  it('keeps the title of a cover whose sidebar is read first, past the first forty lines', () => {
    const sidebar = Array.from({ length: 42 }, (_, i) => ({
      text: i === 3 ? '매수 (유지)' : `항목 ${i + 1} ${i * 1000}원`,
      page: 1,
      scale: i === 3 ? 2.6 : 1.3,
    }));
    const cover = coverOf([
      ...sidebar,
      { text: '퀼론모빌리티 (900120)', page: 1, scale: 4.9 },
      { text: '도킹이 답이었다!', page: 1, scale: 2.6 },
      { text: '본문은 이렇게 이어진다.', page: 1, scale: 1.5 },
    ]);
    expect(cover).toHaveLength(42);
    expect(cover.slice(40).map((l) => l.text)).toEqual(['퀼론모빌리티 (900120)', '도킹이 답이었다!']);
    expect(prominentLine(cover)).toBe('퀼론모빌리티 (900120)');
  });

  it("does not take a sheet's tab for a title: a workbook goes by the title it carries", () => {
    const cover = coverOf([
      { text: 'Quarterly', heading: 1, part: true },
      { text: '| Quarter | Revenue |', table: true },
    ]);
    expect(cover).toEqual([]);
    expect(
      chooseTitle({
        supportingText: [],
        cover,
        hints: ['Quillon Mobility quarterly figures', 'Quarterly'],
        filename: 'quillon-quarterly-2026.xlsx',
      }),
    ).toMatchObject({
      title: 'Quillon Mobility quarterly figures',
      from: 'hint',
    });
    // Nor when the model reads the tab, printed over the sheet's first passage, as the title.
    const chosen = chooseTitle({
      modelTitle: 'Quarterly',
      modelConfidence: 0.7,
      supportingText: ['Quarterly\n| Quarter | Revenue |'],
      cover,
      hints: ['Quillon Mobility quarterly figures', 'Quarterly'],
      parts: ['Quarterly'],
      filename: 'quillon-quarterly-2026.xlsx',
    });
    expect(chosen).toMatchObject({ title: 'Quillon Mobility quarterly figures', from: 'hint' });
    expect(chosen.candidates.map((c) => c.title)).toEqual(['quillon-quarterly-2026']);
  });

  it('shows a middle dot typed as a dot leader or as araea as a middle dot', () => {
    expect(tidy('가람시 공유 전동킥보드 주차\u2024견인 관리 규정')).toBe('가람시 공유 전동킥보드 주차·견인 관리 규정');
    expect(tidy('민원의 접수\u318d처리')).toBe('민원의 접수·처리');
    // A full stop stays a full stop.
    expect(tidy('Ver. 2.1 안내')).toBe('Ver. 2.1 안내');
  });

  it('closes up the space a statute page prints inside its brackets', () => {
    expect(tidy('가람시 기록 관리법 ( 약칭: 기록관리법 )')).toBe('가람시 기록 관리법 (약칭: 기록관리법)');
    expect(tidy('Annual report [ draft ]')).toBe('Annual report [draft]');
  });

  it("takes a news article's headline for its title however long it runs, where the file marks it as its top heading", () => {
    const headline =
      "Donald Trump defrauded banks with 'fantasy' to build his real estate empire, judge rules in a major repudiation against the former president";
    expect(headline.length).toBeGreaterThan(120);
    const cover = [
      { text: headline, heading: 1 },
      { text: 'Source: Fortune' },
      { text: 'Published: 2023-09-26' },
      {
        text: 'A judge ruled Tuesday that Donald Trump committed fraud for years while building the real estate empire.',
      },
    ];
    // Read by the model, and without one: the headline, not the file's name.
    expect(
      chooseTitle({
        modelTitle: headline,
        modelConfidence: 0.9,
        supportingText: [],
        cover,
        hints: [headline],
        filename: 'Fortune - 2023-09-26 - 0530.md',
      }),
    ).toMatchObject({ title: headline, from: 'model' });
    expect(
      chooseTitle({ supportingText: [], cover, hints: [headline], filename: 'Fortune - 2023-09-26 - 0530.md' }),
    ).toMatchObject({ title: headline, from: 'cover' });
    // A line as long that the file does not mark as its heading is prose: no title is read from it.
    const unmarked = cover.map((l) => ({ text: l.text }));
    expect(
      chooseTitle({
        supportingText: [],
        cover: unmarked,
        hints: [headline],
        filename: 'Fortune - 2023-09-26 - 0530.md',
      }),
    ).toMatchObject({ title: 'Fortune - 2023-09-26 - 0530', from: 'filename' });
    expect(titleShaped(headline)).toBe(false);
    expect(prominentLine(cover)).toBe(headline);
  });

  it('keeps a statute title block over everything', () => {
    expect(
      chooseTitle({
        statuteTitle: '가람시 기록관리 규정',
        modelTitle: '기록관리',
        supportingText: [],
        cover: [],
        hints: [],
        filename: 'a.hwp',
      }),
    ).toMatchObject({ title: '가람시 기록관리 규정', from: 'header', confidence: 1 });
  });

  it('replaces an existing title only when it is no title or shares nothing with the new one', () => {
    expect(retitleWanted('COMPANY', { title: 'GR로보틱스: 수주는 멈추지 않는다', from: 'model' })).toBe(true);
    expect(retitleWanted('2026.01.07', { title: '수주는 멈추지 않는다', from: 'cover' })).toBe(true);
    expect(retitleWanted('• 요약 문장', { title: '수주는 멈추지 않는다', from: 'cover' })).toBe(true);
    // A prominent line without a model does not replace a title-shaped one.
    expect(retitleWanted('SECTOR', { title: '반도체 업황 점검', from: 'cover' })).toBe(false);
    // The same title worded more fully is not a rename.
    expect(retitleWanted('2026년 업무계획', { title: '2026년 가람시 업무계획', from: 'model' })).toBe(false);
    // The company and its code alone become the report's headline with them.
    expect(
      retitleWanted('퀼론모빌리티 (900120)', {
        title: '퀼론모빌리티 (900120): 견인비 정점 통과, 다시 매수',
        from: 'model',
      }),
    ).toBe(true);
    expect(
      retitleWanted('GR 로보틱스 (900340/KS)', {
        title: 'GR로보틱스: 수주 사이클의 Re-rating은 이제 시작',
        from: 'model',
      }),
    ).toBe(true);
    // A shorter title read later does not replace a fuller one.
    expect(retitleWanted('가람시 정보보안 관리 지침', { title: '정보보안 관리 지침', from: 'model' })).toBe(false);
    expect(titleWorthReplacing('가람시 기록관리 규정', '가람시 기록관리 규정')).toBe(false);
  });
});

describe('a title that says only what kind of a document it is', () => {
  const cover = (...said: string[]) => said.map((text, i) => ({ text, scale: i ? 1 : 2 }));
  const chosen = (modelTitle: string, describedTitle?: string, coverSubject?: string) =>
    chooseTitle({
      modelTitle,
      modelConfidence: 0.9,
      describedTitle,
      coverSubject,
      supportingText: [],
      cover: cover(modelTitle, '가람 등대', '등대과'),
      hints: [],
      filename: 'a.pdf',
    }).title;

  it('is told from one that says which', () => {
    for (const t of ['사용설명서', '항만본부고시 제2024-31호', 'Minutes No. 3', '회의록 제12회'])
      expect(namesOnlyItsKind(t)).toBe(true);
    for (const t of ['가람 세탁기 사용설명서', '계선(mooring)', 'Harbour lights and their keepers'])
      expect(namesOnlyItsKind(t)).toBe(false);
  });

  it('has what it is of set after it, in the words of the model', () => {
    expect(chosen('사용설명서', '가람 세탁기 GR-100')).toBe('사용설명서(가람 세탁기 GR-100)');
    expect(chosen('사용설명서')).toBe('사용설명서');
    // One that says which is left alone.
    expect(chosen('등대 유리를 닦는 법', '등대 유리 청소')).toBe('등대 유리를 닦는 법');
  });

  it('stands after what the document is of where the model says that it does not tell', () => {
    const untold = (modelTitle: string, describedTitle: string) =>
      chooseTitle({
        modelTitle,
        titleTells: false,
        modelConfidence: 0.9,
        describedTitle,
        supportingText: [],
        cover: cover(modelTitle),
        hints: [],
        filename: 'a.pdf',
      }).title;
    expect(untold('The harbour at night', 'Garam Shipping, letter to shareholders 2025')).toBe(
      'Garam Shipping, letter to shareholders 2025: The harbour at night',
    );
    expect(untold('Highlights of the handling information', 'LUMENOR (lamp oil)')).toBe(
      'LUMENOR (lamp oil): Highlights of the handling information',
    );
    expect(untold('User manual', 'Garam GR-100')).toBe('User manual (Garam GR-100)');
    // What says it again is said once.
    expect(untold('표준 계약서(정규직)', '표준 계약서 (정규직, 계약직, 시간제)')).toBe(
      '표준 계약서 (정규직, 계약직, 시간제)',
    );
  });

  it('is what a web page is called, without the names of its site behind the bars', () => {
    const page = (modelTitle: string, describedTitle?: string) =>
      chooseTitle({
        modelTitle,
        ...(describedTitle ? { titleTells: false, describedTitle } : {}),
        modelConfidence: 0.9,
        supportingText: [],
        cover: cover(modelTitle, 'Closed on Mondays'),
        hints: [],
        filename: 'a.html',
      }).title;
    expect(page('Opening hours | Garam Library | Services | Garam City')).toBe('Opening hours – Garam Library');
    expect(page('Syllabus | Lamps and Lenses | Garam College', 'GC 101 Lamps and Lenses')).toBe(
      'GC 101 Lamps and Lenses: Syllabus',
    );
  });

  it('is cut to the printed lines it begins with where it runs on into the text', () => {
    const lines = ['LUMENOR lamps', 'for harbour use', 'Lit since 1926'];
    const text =
      'Keepers shall read all of this before the first lamp is lit and keep it by the lamp for whoever has the next watch.';
    const title = chooseTitle({
      modelTitle: `${lines.join(' ')} ${text}`,
      modelConfidence: 0.9,
      supportingText: [],
      cover: [...lines.map((t) => ({ text: t, scale: 1.6 })), { text }],
      hints: [],
      filename: 'a.pdf',
    }).title;
    expect(title).toBe(lines.join(' '));
  });
});

describe('a note its writer keeps as a file', () => {
  const choose = (filename: string) =>
    chooseTitle({
      modelTitle: 'How to link to notes from your notes.',
      modelConfidence: 0.9,
      supportingText: ['How to link to notes from your notes.'],
      cover: [{ text: 'How to link to notes from your notes.' }],
      hints: [],
      filename,
      called: noteName(filename),
    });

  it('is called what the file is, and not by its first sentence', () => {
    expect(choose('Internal links.md')).toMatchObject({ title: 'Internal links', from: 'filename', uncertain: false });
    expect(choose('README.md').from).toBe('model');
    expect(retitleWanted('How to link to notes from your notes.', choose('Internal links.md'))).toBe(true);
  });

  it('is not where the name is one nobody gave', () => {
    const named = ['Tags.md', '휴가 정하기.md', '2026-12-03 Standup.md', '会議メモ.md', 'iOS.md'];
    expect(named.map(noteName)).toEqual(['Tags', '휴가 정하기', '2026-12-03 Standup', '会議メモ', 'iOS']);
    for (const name of [
      'index.md',
      'CHANGELOG.md',
      '2026-12-30.md',
      'api_v2_final.md',
      'how-we-sail.md',
      '새 노트 2.md',
      'Untitled 3.md',
      '회의록.md',
    ])
      expect(noteName(name), name).toBeUndefined();
  });
});

describe('a conversation', () => {
  const choose = (describedTitle?: string) =>
    chooseTitle({
      modelTitle: 'sam is now known as sammy',
      modelConfidence: 0.9,
      supportingText: ['sam is now known as sammy'],
      cover: [{ text: '2026-03-04', heading: 1 }, { text: 'sam is now known as sammy' }],
      hints: ['sam is now known as sammy'],
      untitled: true,
      filename: 'harbour chat.txt',
      ...(describedTitle ? { describedTitle } : {}),
    });

  it('is called by what it is, or by its file, and not by what was said first', () => {
    expect(choose('Chat about the harbour lamps').title).toBe('Chat about the harbour lamps');
    expect(choose().title).toBe('harbour chat');
  });
});

describe('the title of a workbook', () => {
  const line = (page: number, text: string, more: { part?: boolean; table?: boolean } = {}) => ({
    page,
    text,
    ...more,
  });
  const monthly = [1, 2, 3].flatMap((m) => [
    line(m, `${m}월`, { part: true }),
    line(m, `2025년 ${m}월 별빛도서관 이용 현황`),
    line(m, '| 일자 | 이용자 |', { table: true }),
    line(m, `| 2025-0${m}-02 | ${m}0 |`, { table: true }),
    line(m, `2025년 ${m}월 말 기준`),
  ]);

  it('is not what heads the first of its sheets, where the others are headed alike', () => {
    expect(partNames(monthly)).toEqual([
      '1월',
      '2월',
      '3월',
      '2025년 1월 별빛도서관 이용 현황',
      '2025년 2월 별빛도서관 이용 현황',
      '2025년 3월 별빛도서관 이용 현황',
    ]);
    const cover = [{ text: '2025년 1월 별빛도서관 이용 현황' }];
    const read = {
      modelTitle: '2025년 1월 별빛도서관 이용 현황',
      modelConfidence: 0.9,
      supportingText: [],
      cover,
      hints: ['2025년 1월 별빛도서관 이용 현황'],
      filename: '별빛도서관 이용 현황 2025.xlsx',
    };
    expect(chooseTitle({ ...read, parts: partNames(monthly) }).title).toBe('별빛도서관 이용 현황 2025');
    // A workbook of one sheet, or whose sheets have titles of their own, is called what it is headed.
    const [one] = [monthly.filter((l) => l.page === 1)];
    expect(partNames(one)).toEqual(['1월']);
    expect(chooseTitle({ ...read, parts: partNames(one) }).title).toBe('2025년 1월 별빛도서관 이용 현황');
  });

  it("keeps the year the file's name says, and nothing else of it", () => {
    expect(withItsTime('매장별 월 매출 (만원)', '매장별 월 매출 2025 (만원)')).toBe('매장별 월 매출 2025 (만원)');
    expect(withItsTime('부서별 인원 현황', '부서별 인원 현황 2025-10')).toBe('부서별 인원 현황 2025-10');
    expect(withItsTime('매장별 월 매출', '매장별 월 매출 최종 v2')).toBe('매장별 월 매출');
    expect(withItsTime('구별 견인 대수와 보관료', 'towing 2025')).toBe('구별 견인 대수와 보관료');
  });
});

describe('who issued a source', () => {
  it('takes the name as the source prints it, without a letter-spaced banner', () => {
    expect(asPrinted('NF 증권', ['NF 증권 리서치센터', '본 자료는 NF증권이 작성하였다'])).toBe('NF증권');
    // Printed only spaced: as printed. Spaces between Latin words are words.
    expect(asPrinted('NF 증권', ['NF 증권'])).toBe('NF 증권');
    expect(asPrinted('Seorin Investment Research', ['SeorinInvestment Research', 'Seorin Investment Research'])).toBe(
      'Seorin Investment Research',
    );
  });

  it("prefers a statute's title block, without the kind of rule glued to the name, and the profile otherwise", () => {
    const block = { rule_no: '제11호', rule_type: '지침', origin: '인사팀 내부지침 제7호', issuer: '인사팀 내부' };
    expect(chooseIssuer(block, '인사팀', [])).toBe('인사팀');
    expect(
      chooseIssuer(
        { rule_no: '제118호', rule_type: '훈령', origin: '가람시훈령 제1호', issuer: '가람시' },
        '가람시 기획조정실',
        [],
      ),
    ).toBe('가람시');
    // A banner's abbreviation a profile under an older prompt left behind gives way to the full name.
    expect(chooseIssuer({ issuer: 'SIR' }, '서린투자리서치', ['서린투자리서치 리서치본부'])).toBe('서린투자리서치');
    expect(chooseIssuer({ issuer: 'SIR' }, undefined, [])).toBe('SIR');
  });
});

describe('a title never leaves a quote or bracket open', () => {
  it('keeps the close the cover prints, and takes out one it does not', () => {
    expect(tidy('Fully ‘CHARGED', ['퀼론모빌리티 (900120/KS)', 'Fully ‘CHARGED’'])).toBe('Fully ‘CHARGED’');
    expect(tidy('Fully ‘CHARGED', ['Fully CHARGED'])).toBe('Fully CHARGED');
    expect(tidy('목표주가 상향 (BUY', ['목표주가 상향 (BUY)'])).toBe('목표주가 상향 (BUY)');
    expect(tidy('목표주가 상향)')).toBe('목표주가 상향');
    // Quotes around the whole title are not part of it; an apostrophe is no quote; balanced titles stay as they are.
    expect(tidy('「가람시 기록관리 규정」')).toBe('가람시 기록관리 규정');
    expect(tidy('Korea’s chip cycle')).toBe('Korea’s chip cycle');
    expect(tidy('퀼론모빌리티 (900120/KS): Fully ‘CHARGED’')).toBe('퀼론모빌리티 (900120/KS): Fully ‘CHARGED’');
    expect(tidy('(주)가나다 인수')).toBe('(주)가나다 인수');
    for (const t of ['Fully ‘CHARGED', '“A” and ‘B', '[2026 전망', '「보고서'])
      expect(balanced(tidy(t, ['“A” and ‘B’']))).toBe(true);
  });

  it("keeps the model's closing quote, and gives an open title way to the closed one", () => {
    const cover: CoverLine[] = [
      { text: '퀼론모빌리티 (900120/KS)', scale: 3 },
      { text: 'Fully ‘CHARGED’', scale: 2.3 },
    ];
    const t = chooseTitle({
      modelTitle: 'Fully ‘CHARGED’',
      coverSubject: '퀼론모빌리티 (900120/KS)',
      supportingText: [],
      cover,
      hints: [],
      filename: 'x.pdf',
    });
    expect(t.title).toBe('퀼론모빌리티 (900120/KS): Fully ‘CHARGED’');
    expect(retitleWanted('퀼론모빌리티 (900120/KS): Fully ‘CHARGED', { title: t.title, from: 'model' })).toBe(true);
    expect(retitleWanted(t.title, { title: t.title, from: 'model' })).toBe(false);
  });
});

describe('the subject the cover prints, in front of the headline', () => {
  const cover: CoverLine[] = [
    { text: 'COMPANY' },
    { text: '퀼론모빌리티 (900120)', scale: 3.2 },
    { text: 'Micro-mobility 재편의 중심', scale: 1.9 },
  ];
  const title = (modelTitle: string, coverSubject?: string) =>
    chooseTitle({ modelTitle, coverSubject, supportingText: [], cover, hints: [], filename: 'x.pdf' }).title;

  it('puts the one subject the cover prints in front, as printed, and only once', () => {
    expect(title('Micro-mobility 재편의 중심', '퀼론모빌리티 (900120)')).toBe(
      '퀼론모빌리티 (900120): Micro-mobility 재편의 중심',
    );
    expect(title('퀼론모빌리티 (900120): Micro-mobility 재편의 중심', '퀼론모빌리티 (900120)')).toBe(
      '퀼론모빌리티 (900120): Micro-mobility 재편의 중심',
    );
    // A sector note names no one subject: its headline stands as printed.
    expect(title('Micro-mobility 재편의 중심')).toBe('Micro-mobility 재편의 중심');
    // A title that gains its subject is renamed; the old one stays a former name (identity.ts).
    expect(
      retitleWanted('Micro-mobility 재편의 중심', {
        title: '퀼론모빌리티 (900120): Micro-mobility 재편의 중심',
        from: 'model',
      }),
    ).toBe(true);
  });

  it('leaves a headline that names the subject and says more, whatever is printed larger under it', () => {
    const brief: CoverLine[] = [
      { text: 'Lumenor | Lumenor 5 Product Brief' },
      { text: 'Lumenor 5' },
      { text: 'Published November 2026', scale: 1.8 },
    ];
    const o = { supportingText: [], cover: brief, hints: [], filename: 'x.pdf' };
    expect(chooseTitle({ ...o, modelTitle: 'Lumenor 5 Product Brief', coverSubject: 'Lumenor 5' }).title).toBe(
      'Lumenor 5 Product Brief',
    );
  });

  it('takes a line under the heading for no subject, where the file marks headings and gives no sizes', () => {
    const book: CoverLine[] = [{ text: 'The Lantern Keeper', heading: 1 }, { text: 'A Fable' }, { text: 'by R. Vale' }];
    const o = { supportingText: [], cover: book, hints: [], filename: 'x.epub' };
    expect(chooseTitle({ ...o, modelTitle: 'The Lantern Keeper', coverSubject: 'A Fable' }).title).toBe(
      'The Lantern Keeper',
    );
  });

  it('keeps a subject only when a line of the cover prints it', () => {
    const reply = {
      title: { v: 'Micro-mobility 재편의 중심', c: 0.9, s: [1] },
      cover_subject: { v: '퀼론모빌리티 (900120)', c: 0.9, s: [1] },
    };
    expect(
      check(
        reply,
        cover.map((l) => l.text),
      ).profile.cover_subject?.value,
    ).toBe('퀼론모빌리티 (900120)');
    const guessed = check(
      { ...reply, cover_subject: { v: '퀼론모빌리티 주식회사', c: 0.9, s: [1] } },
      cover.map((l) => l.text),
    );
    expect(guessed.profile.cover_subject).toBeUndefined();
    expect(guessed.dropped).toContainEqual({ field: 'cover_subject', reason: 'not_in_source' });
  });
});

describe('series banners and the headline under the subject', () => {
  const recur = (covers: number, lines: Record<string, number>): Recurrence => ({
    covers,
    lines: new Map(Object.entries(lines)),
  });
  const choose = (o: {
    modelTitle: string;
    coverSubject?: string;
    cover: CoverLine[];
    recurrence?: Recurrence;
    coverText?: string[];
  }) => chooseTitle({ ...o, supportingText: [], hints: [], filename: 'x.pdf' });

  it('takes a line the issuer prints on several other covers for a banner, never for the headline', () => {
    const cover: CoverLine[] = [
      { text: 'COMPANY', scale: 2 },
      { text: 'UPDATE', scale: 2 },
      { text: 'GR로보틱스 (900340)', scale: 2.4 },
      { text: '2026. 3. 11' },
      { text: '충전 도크 표준을 만든 부품 회사', scale: 1.4 },
      { text: 'BUY', scale: 1.4 },
    ];
    const recurrence = recur(7, { company: 4, update: 7, buy: 4, gr로보틱스900340: 0 });
    expect(isBanner('COMPANY UPDATE', bannerLines(recurrence))).toBe(true);
    const t = choose({ modelTitle: 'COMPANY UPDATE', coverSubject: 'GR로보틱스 (900340)', cover, recurrence });
    expect(t.title).toBe('GR로보틱스 (900340): 충전 도크 표준을 만든 부품 회사');
    expect(t.subject).toBe('GR로보틱스 (900340)');
    // Printed on one other cover only ("Fully ‘CHARGED’" on two notes of one issuer), a line is a headline.
    expect(bannerLines(recur(1, { fullycharged: 1 })).size).toBe(0);
    // A company name on several covers of the issuer is still the subject of each, unless it is on most of them.
    expect(bannerLines(recur(7, { 퀼론모빌리티900120: 2 }), true).size).toBe(0);
    expect(bannerLines(recur(7, { update: 7 }), true)).toEqual(new Set(['update']));
    // Without a subject, a banner gives way to the most prominent line that is none.
    expect(
      choose({ modelTitle: 'COMPANY UPDATE', cover: cover.filter((l) => !l.text.startsWith('GR로보틱스')), recurrence })
        .title,
    ).toBe('충전 도크 표준을 만든 부품 회사');
  });

  it('takes the line under the subject over a label printed above it', () => {
    const cover: CoverLine[] = [
      { text: 'Issue & News', scale: 1.3 },
      { text: 'GR로보틱스', scale: 3.7 },
      { text: '승승장구', scale: 3.7 },
      { text: '(900340)', scale: 2.9 },
    ];
    expect(choose({ modelTitle: 'Issue & News', coverSubject: 'GR로보틱스', cover }).title).toBe(
      'GR로보틱스: 승승장구',
    );
    const dated: CoverLine[] = [
      { text: '기업 업데이트  2026. 5. 11', scale: 1.9 },
      { text: 'BUY(Maintain)', scale: 2.3 },
      { text: '퀼론모빌리티 (900120)', scale: 3.7 },
      { text: '목표주가: 48,000원' },
      { text: '2Q26 영업이익 60억원 예상', scale: 2.6 },
    ];
    expect(choose({ modelTitle: '기업 업데이트', coverSubject: '퀼론모빌리티 (900120)', cover: dated }).title).toBe(
      '퀼론모빌리티 (900120): 2Q26 영업이익 60억원 예상',
    );
    // A headline printed above the subject stays when nothing larger is printed under it.
    const first: CoverLine[] = [
      { text: '견인비 정점 통과, 다시 매수', scale: 2.3 },
      { text: '퀼론모빌리티 (900120)', scale: 4.2 },
      { text: '목표주가 48,000원', scale: 1.5 },
    ];
    expect(
      choose({ modelTitle: '견인비 정점 통과, 다시 매수', coverSubject: '퀼론모빌리티 (900120)', cover: first }).title,
    ).toBe('퀼론모빌리티 (900120): 견인비 정점 통과, 다시 매수');
    // The subject read again as the headline is no headline.
    expect(
      choose({
        modelTitle: 'Mobility',
        coverSubject: 'Mobility',
        cover: [
          { text: 'Mobility', scale: 3 },
          { text: 'Docks take over the curb', scale: 1.8 },
        ],
      }).title,
    ).toBe('Mobility: Docks take over the curb');
  });

  it('keeps a subject only as a whole line of the cover, printed at least as large as the headline', () => {
    const sector: CoverLine[] = [
      { text: 'Mobility (OVERWEIGHT)', scale: 2.4 },
      { text: '하반기 공유 킥보드 전망: 도킹 경쟁', scale: 1.4 },
      { text: '퀼론모빌리티 (900120 KS, 41,500)' },
    ];
    expect(
      choose({
        modelTitle: '하반기 공유 킥보드 전망: 도킹 경쟁',
        coverSubject: '퀼론모빌리티 (900120 KS, 41,500)',
        cover: sector,
      }).title,
    ).toBe('하반기 공유 킥보드 전망: 도킹 경쟁');
    const industry: CoverLine[] = [
      { text: '공유 킥보드 시장, 2030년 1조원 간다', scale: 2.8 },
      { text: '도킹 확대로 퀼론모빌리티와 GR로보틱스의 이익이 늘어난다' },
    ];
    expect(
      choose({
        modelTitle: '공유 킥보드 시장, 2030년 1조원 간다',
        coverSubject: '퀼론모빌리티와 GR로보틱스',
        cover: industry,
      }).title,
    ).toBe('공유 킥보드 시장, 2030년 1조원 간다');
  });

  it('spells the subject as first printed, and renames to follow', () => {
    const cover: CoverLine[] = [
      { text: 'Company Analysis', scale: 1.5 },
      { text: '퀼론모빌리티 900120', scale: 3.9 },
      { text: 'Micro-mobility 재편의 중심', scale: 2.4 },
    ];
    const t = choose({
      modelTitle: 'Micro-mobility 재편의 중심',
      coverSubject: '퀼론모빌리티 900120',
      cover,
      coverText: ['퀼론모빌리티 (900120)\nMicro-mobility\n재편의 중심'],
    });
    expect(t.title).toBe('퀼론모빌리티 (900120): Micro-mobility 재편의 중심');
    expect(retitleWanted('퀼론모빌리티 900120: Micro-mobility 재편의 중심', t)).toBe(true);
    // The same words otherwise, with no subject and nothing left open, are not worth a rename.
    expect(retitleWanted('2026년 가람시 업무 계획', { title: '2026년 가람시 업무계획', from: 'model' })).toBe(false);
  });

  it('renames a title to gain the subject, and to lose one the cover does not print as such', () => {
    expect(
      retitleWanted('4Q25 Review: 숨 고르기', {
        title: '퀼론모빌리티: 4Q25 Review: 숨 고르기',
        from: 'model',
        subject: '퀼론모빌리티',
      }),
    ).toBe(true);
    const back = { title: '공유 킥보드 시장, 2030년 1조원 간다', from: 'model' };
    expect(
      retitleWanted('퀼론모빌리티와 GR로보틱스: 공유 킥보드 시장, 2030년 1조원 간다', back, {
        readSubject: '퀼론모빌리티와 GR로보틱스',
      }),
    ).toBe(true);
    expect(retitleWanted('퀼론모빌리티와 GR로보틱스: 공유 킥보드 시장, 2030년 1조원 간다', back)).toBe(false);
    // A banner standing as a title gives way to what the cover offers instead.
    expect(
      retitleWanted('SECTOR', { title: '반도체 업황 점검', from: 'cover' }, { banners: new Set(['sector']) }),
    ).toBe(true);
    expect(retitleWanted('SECTOR', { title: '반도체 업황 점검', from: 'cover' })).toBe(false);
  });
});

describe('a title a cover sets in capitals', () => {
  const own = 'NIST Privacy Framework: A Tool for Improving Privacy through Enterprise Risk Management, Version 1.0';
  it('is written in the case of the title the file gives itself, as far as the same words go', () => {
    expect(
      casedFrom('NIST PRIVACY FRAMEWORK: A TOOL FOR IMPROVING PRIVACY THROUGH ENTERPRISE RISK MANAGEMENT', [own]),
    ).toBe('NIST Privacy Framework: A Tool for Improving Privacy through Enterprise Risk Management');
  });
  it('is left alone where no title of the file has its words, and a title in case is not touched', () => {
    expect(casedFrom('ZERO TRUST ARCHITECTURE', ['Something else'])).toBe('ZERO TRUST ARCHITECTURE');
    expect(casedFrom('Zero Trust Architecture', [own])).toBe('Zero Trust Architecture');
    expect(casedFrom('가람시 기록관리 규정', [own])).toBe('가람시 기록관리 규정');
  });
  it('is renamed to that case when its source is read again, and a title in case is not set back in capitals', () => {
    expect(titleWorthReplacing('NIST PRIVACY FRAMEWORK', 'NIST Privacy Framework')).toBe(true);
    expect(titleWorthReplacing('NIST Privacy Framework', 'NIST PRIVACY FRAMEWORK')).toBe(false);
  });
});
