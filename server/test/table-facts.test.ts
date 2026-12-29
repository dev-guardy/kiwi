/** What a table shown whole comes to, told beside it (tables/facts.ts), and the sentences that stand on it (compile/claims.ts). */
import { describe, expect, it } from 'vitest';
import { countedSupport, rowSupport, tableSupport } from '../src/compile/claims.ts';
import { missingFigures } from '../src/compile/numbers.ts';
import { words } from '../src/content/index.ts';
import { factLines, tableFacts } from '../src/tables/facts.ts';
import { asRows } from '../src/tables/reckon.ts';
import { figure } from '../src/tables/tally.ts';

const table = (...rows: string[]) => rows.map((r) => `| ${r} |`).join('\n');
const facts = (text: string, label = '본문') => tableFacts({ label, text }, words.parse.facts);

const BRANCHES = `지점 손익
${table(
  '지점 | 지역 | 매출 | 손익 | 전년 대비',
  '가람점 | 동부 | 598 | 322 | -14.5%',
  '나래점 | 서부 | 552 | △236 | +0.0%',
  '다온점 | 서부 | 220 | △31 | +15.3%',
  '라온점 | 동부 | 437 | △75 | +22.7%',
  '바람점 | 동부 | 639 | 73 | -17.4%',
  '새벽점 | 서부 | 776 | 420 | +22.2%',
  '합계 | | 3,222 | 473 |',
)}`;

describe('the facts of a table', () => {
  const told = facts(BRANCHES)!;

  it('names whose value is the largest and the least, the rows of totals left out', () => {
    expect(told).toContain('6행 (합계 행 1개 제외)');
    expect(told).toContain('매출: 최대 776 (새벽점), 최소 220 (다온점)');
    expect(told).toContain('전년 대비: 최대 22.7% (라온점), 최소 -17.4% (바람점)');
  });

  it('counts nothing in a few rows without amounts, which a page would tell for its own sake', () => {
    const rows = Array.from(
      { length: 8 },
      (_, i) => `${'가나다라마바사아'[i]}람 행사 | ${i % 3 ? '총무팀' : '기획팀'}`,
    );
    expect(facts(table('일정 | 담당', ...rows))).toBeUndefined();
  });

  it('counts the kinds, and the losses', () => {
    expect(told).toContain('지역: 2가지 — 동부 3, 서부 3');
    expect(told).toContain('손익: 최대 420 (새벽점), 최소 -236 (나래점), 0보다 작은 값 3행');
  });

  it('gives sums of money to the cent, and other figures as exactly as they are written', () => {
    const bills = facts(
      table(
        '거래처 | 분류 | 금액 | 무게',
        '가람 | 임차 | $12,500.00 | 6.6 kg',
        '나래 | 임차 | $12,750.00 | 65.986 kg',
        '다온 | 수도 | $1,348.70 | 5.885 kg',
        '라온 | 수도 | $1,402.10 | 4 kg',
        '바람 | 수선 | $3,975.50 | 1 kg',
        '새벽 | 수선 | $86.40 | 2 kg',
        '합계 | | $32,062.70 | 85.471 kg',
      ),
    )!;
    expect(bills).toContain('금액: 최대 $12,750 (나래), 최소 $86.40 (새벽)');
    expect(figure(52891.8, '€', { places: 2, cents: true })).toBe('€52,891.80');
    expect(figure(4407.65, '€')).toBe('€4,408');
    expect(bills).toContain('무게: 최대 65.986kg (나래)');
    expect(asRows({ columns: ['합계', '건수'], rows: [[52891.8, 12]], total: 1 }, true)).toContain(
      '| 52,891.80 | 12 |',
    );
    expect(asRows({ columns: ['평균'], rows: [[5.5]], total: 1 })).toContain('| 5.5 |');
  });

  it('adds up the money of a ledger whose author did not, in all and by kind', () => {
    const rows = [
      '임차 | 2025-01-01 | 12,500.00',
      '전기 | 2025-01-15 | 1,348.75',
      '청소 | 2025-01-31 | 2,150.00',
      '임차 | 2025-02-01 | 12,750.00',
      '전기 | 2025-02-15 | 1,402.10',
      '청소 | 2025-02-28 | 1,900.00',
    ];
    const told = facts(table('항목 | 일자 | 금액', ...rows))!;
    expect(told).toContain('금액: 최대 12,750 (');
    expect(told).toContain('합계 32,050.85');
    expect(told).toContain('항목별 금액 합: 임차 25,250 > 청소 4,050 > 전기 2,750.85');
  });

  it('never adds what came in to what went out', () => {
    const rows = [
      '회비 | 2025-01-02 | 수입 | 300,000원',
      '간식 | 2025-01-09 | 지출 | 45,500원',
      '인쇄 | 2025-01-20 | 지출 | 120,000원',
      '회비 | 2025-02-03 | 수입 | 310,000원',
      '대관 | 2025-02-11 | 지출 | 200,000원',
      '간식 | 2025-02-27 | 지출 | 38,200원',
    ];
    const told = facts(table('내용 | 일자 | 구분 | 금액', ...rows))!;
    expect(told).not.toContain('합계');
    expect(told).toContain('구분별 금액 합: 수입 610,000원 > 지출 403,700원');
  });

  it('adds up no balance, no reading of a meter and no length', () => {
    const balance = [
      '회비 | 2025-01-02 | 300.00 | 1,300.00',
      '간식 | 2025-01-09 | -45.50 | 1,254.50',
      '인쇄 | 2025-01-20 | -120.00 | 1,134.50',
      '회비 | 2025-02-03 | 310.00 | 1,444.50',
      '대관 | 2025-02-11 | -200.00 | 1,244.50',
      '간식 | 2025-02-27 | -38.20 | 1,206.30',
    ];
    const told = facts(table('내용 | 일자 | 입출금 | 잔액', ...balance))!;
    expect(told).toContain('합계 206.30');
    expect(told.match(/합계/g)).toHaveLength(1);
    const meter = ['가', '나', '다', '라', '마'].map(
      (n, i) => `${n}동 점검 | 2025-0${i + 1}-01 | ${1200 + i * i * 37}.50`,
    );
    expect(facts(table('점검 | 일자 | 요금 지침', ...meter)) ?? '').not.toContain('합계');
    const bridges = [
      '가람교 | 1998-04-05 | 1,991 m',
      '나래교 | 2004-12-16 | 2,460 m',
      '다온교 | 2002-09-20 | 475 m',
      '라온교 | 1998-03-29 | 17,185 m',
      '바람교 | 2016-07-01 | 2,682 m',
    ];
    expect(facts(table('다리 | 개통 | 길이', ...bridges))).not.toContain('합계');
  });

  it('calls no telephone number of its source the largest', () => {
    const duties = table(
      '담당 | 직급 | 처리 건수 | 내선',
      '강나연 | 부장 | 12 | 2918',
      '서지안 | 과장 | 40 | 5552',
      '김민수 | 대리 | 31 | 3478',
      '류준서 | 차장 | 27 | 3056',
      '이주원 | 과장 | 18 | 2103',
    );
    const text = { label: '업무분장', text: duties };
    expect(tableFacts(text, words.parse.facts)).toContain('내선: 최대 5,552');
    const calls = new Set(['2918', '5552', '3478', '3056', '2103']);
    expect(tableFacts(text, words.parse.facts, calls)).toContain('처리 건수: 최대 40 (서지안)');
    expect(tableFacts(text, words.parse.facts, calls)).not.toContain('내선:');
  });

  it('counts the rows of each building, and calls none of them the largest', () => {
    const rows = [101, 106, 101, 103, 106, 101, 103, 101].map(
      (b, i) => `2025. 1. ${i + 1}. | ${b}동 | ${(i % 2) + 1}명 | ${b === 101 ? '소음' : '누수'}`,
    );
    const t = facts(table('접수일 | 동 | 인원 | 분류', ...rows))!;
    expect(t).toContain('동: 3가지 — 101동 (4행), 103동 (2행), 106동 (2행)');
    // Nor is "the largest: 2명 (4행)" worth telling where four rows have it.
    expect(t).toContain('인원: 2가지 — 1명 (4행), 2명 (4행)');
    expect(t).not.toMatch(/최대|최소/);
  });

  it('tells when each row was at its most, quarters beside quarters and never beside a year', () => {
    const t = facts(
      table(
        '(억 원) | 1Q25 | 2Q25 | 3Q25 | 4Q25 | 2025',
        '매출액 | 278 | 291 | 313 | 319 | 1201',
        '영업이익 | 50 | 52 | 57 | 61 | 220',
        '순이익 | 42 | 49 | 73 | 16 | 180',
        '자본 | 90 | 91 | 92 | 93 | 93',
        '부채 | 30 | 28 | 27 | 26 | 26',
      ),
    )!;
    expect(t).toContain('순이익 3Q25 73 / 4Q25 16');
    expect(t).not.toContain('2025 1,201');
    // An account has its sales over its profit: the larger of the two is no news.
    expect(t).not.toContain('최대 319 (매출액)');
  });

  it.each([
    ['part of a table', facts(BRANCHES, '본문 (2/3)')],
    ['a few rows', facts(table('지점 | 매출', '가람점 | 5', '나래점 | 7'))],
    [
      'rows of different things',
      facts(
        table('항목 | 값', '매출액(원) | 9000', '직원(명) | 40', '이익률(%) | 12', '점포(곳) | 7', '면적(평) | 300'),
      ),
    ],
    [
      'a total nobody called one',
      facts(
        table(
          '부서 | 인원 | 예산',
          '전 부서 | 60 | 600',
          'ㄱ팀 | 10 | 100',
          'ㄴ팀 | 20 | 200',
          'ㄷ팀 | 14 | 140',
          'ㄹ팀 | 16 | 160',
        ),
      ),
    ],
    [
      'a head that has swallowed the first entry',
      facts(
        table(
          '물질 물 | 상태 액체',
          '얼음 | 고체',
          '철 | 고체',
          '납 | 고체',
          '수은 | 액체',
          '공기 | 기체',
          '모래 | 고체',
        ),
      ),
    ],
  ])('says nothing of %s', (_, t) => expect(t ?? '').not.toMatch(/최대|가지/));

  it('takes tables that stand under each other for two', () => {
    const t = facts(
      table(
        '구분 | 1월 | 2월 | 3월 | 4월',
        '도심 | 3 | 5 | 9 | 1',
        '외곽 | 2 | 8 | 4 | 6',
        '구분 | 1월 | 2월 | 3월 | 4월',
        '주택 | 7 | 2 | 1 | 5',
        '상가 | 4 | 3 | 8 | 9',
      ),
    )!;
    expect(t).toContain('도심 3월 9 / 4월 1 · 외곽 2월 8 / 1월 2');
    expect(t).toContain('주택 1월 7 / 3월 1 · 상가 4월 9 / 2월 3');
  });
});

describe('what a table comes to, for a question asked of it', () => {
  const account = table(
    '(십억원) | 1Q31 | 2Q31 | 3Q31 | 4Q31 | 2031 | 2032',
    '매출액 | 90.5 | 120.1 | 88.0 | 101.7 | 400.3 | 510.0',
    '서비스 | 20.0 | 31.5 | 18.2 | 25.1 | 94.8 | 130.2',
    '대여료 | 12.0 | 9.5 | 14.4 | 11.0 | 46.9 | 60.0',
    '임차료 | 7.0 | 7.1 | 7.4 | 7.3 | 28.8 | 30.1',
    '전년 대비 | 3.1% | 9.9% | -2.0% | 1.4% | 3.0% | 27.4%',
    '서비스 | 5.0% | 8.8% | 1.0% | 12.7% | 6.6% | 37.3%',
    '대여료 | 2.2% | -1.0% | 4.0% | 3.3% | 2.0% | 27.9%',
  );
  const asked = (q: string) => factLines({ label: '본문', text: account }, words.parse.facts, q);

  it('is of the rows it names, each in its own unit, and a year is no quarter', () => {
    expect(asked('서비스 매출이 가장 큰 분기는?').at(-1)).toMatch(
      /1Q31~4Q31.*: 서비스 2Q31 31\.5 \/ 3Q31 18\.2 · 서비스 4Q31 12\.7% \/ 3Q31 1\.0%$/,
    );
  });

  it('is of none where a table of many rows is asked about something else', () => {
    expect(asked('점포는 어디에 있나?')).toEqual([]);
  });
});

describe('a sentence that tells of a table as a whole', () => {
  const passage = { id: 'seg_b', text: BRANCHES, counted: facts(BRANCHES) };
  const holds = (line: string) => tableSupport(`${line}[@seg_b]`, [passage]);

  it('stands on the rows it takes its values from', () => {
    const quotes = holds('매출은 새벽점이 776으로 가장 크고 다온점이 220으로 가장 작다.')!;
    expect(quotes.map((q) => q.quote)).toEqual([
      '| 새벽점 | 서부 | 776 | 420 | +22.2% |',
      '| 다온점 | 서부 | 220 | △31 | +15.3% |',
    ]);
    for (const q of quotes) expect(BRANCHES.slice(q.start, q.end)).toBe(q.quote);
  });

  it('may say how many rows there are, and what they are of', () => {
    expect(holds('가람점, 나래점, 다온점, 라온점, 바람점, 새벽점의 매출과 손익을 적은 표이다.')).toBeDefined();
    expect(holds('동부와 서부의 6개 지점을 다룬다.')).toBeDefined();
  });

  it('does not stand with a figure the table has not, or one of a row it does not name', () => {
    expect(holds('새벽점의 매출은 777이다.')).toBeUndefined();
    expect(holds('새벽점의 매출은 598이다.')).toBeUndefined();
  });

  it('may be a row of the page that says more in a cell than the source', () => {
    expect(holds('| 새벽점 (서부) 매출 | 776 | 420 |')).toBeDefined();
    expect(holds('| 새벽점 (서부) 매출 | 777 | 420 |')).toBeUndefined();
  });

  it('does not stand on a table it hardly names', () => {
    expect(holds('경기 침체로 어려움이 이어졌다.')).toBeUndefined();
    expect(holds('새벽점은 앞으로도 성장할 것이다.')).toBeUndefined();
  });
});

describe('a count of what the sentence itself lists', () => {
  const cited = [{ id: 'seg_b', document_id: 'd', text: '가, 나, 다' }];
  const names = Array.from({ length: 13 }, (_, i) => `${'가나다라마바사아자차카타파'[i]}점`);

  it('needs no source of its own', () => {
    expect(missingFigures(`${names.join(', ')}의 13개 지점이 적자이다.`, cited)).toEqual([]);
  });
  it('is wrong where the list is of another length', () => {
    expect(missingFigures(`${names.slice(0, 12).join(', ')}의 13개 지점이 적자이다.`, cited)).toEqual(['13']);
    expect(missingFigures('지점 13개가 적자이다.', cited)).toEqual(['13']);
  });
});

describe('a line that tells the count of a list of people', () => {
  const list = {
    id: 'seg_l',
    text: '[Tally] Counted from all 112 rows of the table\n| Department | Rows |\n|---|---|\n| Sales | 40 |',
    counted: words.parse.listed({
      here: 112,
      total: 112,
      tops: 2,
      under: false,
      units: [
        { name: 'Sales', depth: 0, people: 40 },
        { name: 'Audit', depth: 0, people: 4 },
      ],
    }),
  };

  it('stands on the count, as a row or as what the verifier quoted of it', () => {
    expect(rowSupport('| Audit | 4 |[@seg_l]', [list])).toBeDefined();
    expect(rowSupport('| Audit | 5 |[@seg_l]', [list])).toBeUndefined();
    expect(rowSupport('| Audit office | 4 |[@seg_l]', [list])).toBeUndefined();
    const whole = list.counted.split('\n')[1]!;
    expect(countedSupport([whole], [list])).toEqual([
      { segment_id: 'seg_l', quote: '| Department | Rows |', start: 47, end: 68 },
    ]);
    expect(countedSupport(['The audit office is new'], [list])).toBeUndefined();
  });
});
