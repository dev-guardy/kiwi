/**
 * The parts of a search that are rules rather than ranking: quoted phrases, the filters an address
 * carries, the period a date names, which address asks for Markdown, and what of a query may be
 * stored. No engine and no database.
 */
import { describe, expect, it } from 'vitest';

process.env.DATABASE_URL ??= 'postgres://127.0.0.1:1/none';
const { dayAfter, filtersOf, markedWords, namesSection, narrowingFilters, phrasesOf } = await import(
  '../src/search/queries.ts'
);
const { bearsWordOf, isQuestion, listedAside, partNamedLift, wordsIn } = await import('../src/search/query.ts');
const { formatWanted, prefersMarkdown } = await import('../src/api/page-formats.ts');
const { storableQuery } = await import('../src/search/query-log.ts');

const params = (o: Record<string, string>) => (name: string) => o[name];

describe('quoted phrases', () => {
  it('takes phrases out and keeps every word for the rest of the search', () => {
    expect(phrasesOf('"업무의 인계" 당직')).toEqual({ text: '업무의 인계 당직', phrases: ['업무의 인계'] });
    expect(phrasesOf('“night duty” rota')).toEqual({ text: 'night duty rota', phrases: ['night duty'] });
    expect(phrasesOf('no quotes')).toEqual({ text: 'no quotes', phrases: [] });
    expect(phrasesOf('"unclosed phrase').phrases).toEqual([]);
  });
});

describe('filters in an address', () => {
  it('reads collections, a kind and a period, and drops what is malformed', () => {
    expect(filtersOf(params({ collection: 'col_b,col_a,col_a', type: 'report', from: '2025-03', to: '2026' }))).toEqual(
      { collections: ['col_a', 'col_b'], type: 'report', from: '2025-03', to: '2026' },
    );
    expect(
      filtersOf(params({ collection: 'has space', type: 'a,b', from: '2025-13', to: 'yesterday' })),
    ).toBeUndefined();
    // An issuer is a name with spaces in it; it is trimmed, and a value no name could be is dropped.
    expect(filtersOf(params({ issuer: ' 가람시 교통정책과 ' }))).toEqual({ issuer: '가람시 교통정책과' });
    expect(filtersOf(params({ issuer: 'x'.repeat(121) }))).toBeUndefined();
    expect(filtersOf(params({ issuer: 'a\u0000b' }))).toBeUndefined();
    expect(filtersOf(params({}))).toBeUndefined();
  });

  it('ends a period after its last day, whether it is a year, a month or a day', () => {
    expect(dayAfter('2025')).toBe('2026-01-01');
    expect(dayAfter('2025-12')).toBe('2026-01-01');
    expect(dayAfter('2024-02')).toBe('2024-03-01');
    expect(dayAfter('2024-02-28')).toBe('2024-02-29');
  });

  it('becomes engine filters, an undated result never inside a period', () => {
    expect(
      narrowingFilters({
        collections: ['col_a'],
        type: 'report',
        issuer: '서린투자리서치',
        from: '2025',
        to: '2025-06',
      }),
    ).toEqual([
      { terms: { collection_ids: ['col_a'] } },
      { term: { doc_types: 'report' } },
      { term: { issuer_keys: '서린투자리서치' } },
      { range: { as_of: { gte: '2025', lt: '2025-07-01', format: 'strict_date_optional_time||yyyy-MM||yyyy' } } },
    ]);
    expect(narrowingFilters(undefined)).toEqual([]);
  });
});

describe('which address asks for Markdown', () => {
  it('is named by the address, or asked for above HTML', () => {
    expect(formatWanted('/a/art_x.md', undefined)).toBe('md');
    expect(formatWanted('/w/당직.md', undefined)).toBe('md');
    expect(formatWanted('/a/art_x.json', undefined)).toBe('json');
    expect(formatWanted('/a/art_x-Title', 'text/markdown')).toBe('md');
    expect(formatWanted('/a/art_x-Title', 'text/html,application/xhtml+xml,*/*;q=0.8')).toBeUndefined();
    expect(formatWanted('/d/doc_x.md', undefined)).toBeUndefined();
    expect(prefersMarkdown('text/html;q=0.9, text/markdown')).toBe(true);
    expect(prefersMarkdown('text/markdown;q=0.5, text/html')).toBe(false);
    expect(prefersMarkdown('*/*')).toBe(false);
  });
});

describe('what of a query is stored', () => {
  it('keeps words, dates and codes, and never a way to reach a person or an account', () => {
    for (const q of [
      '당직근무자 임무',
      '퀼론모빌리티 900120 목표주가',
      '2026/03/11 회의',
      'RD-200 12칸',
      '제12조 제3항',
    ])
      expect(storableQuery(q)).toEqual({ q, withheld: false });
    for (const q of [
      'someone@example.com 연락처',
      '010-1234-5678',
      '+82 10 1234 5678',
      '주민번호 900101-1234567',
      '카드 1234 5678 9012 3456',
      '02-123-4567 민원',
    ]) {
      const kept = storableQuery(q);
      expect(kept.withheld).toBe(true);
      expect(kept.q).not.toMatch(/\d{4}[\s-]?\d{4}|@example/);
    }
  });
});

describe('a section named by its source and its own name', () => {
  const source = '가람시 행정업무 운영 규정';
  const section = '업무의 인계·인수';

  it('is the full name when the query is the source title and the section name, in either order', () => {
    expect(namesSection('가람시 행정업무 운영 규정 업무의 인계·인수', source, section)).toBe('full');
    expect(namesSection('업무의 인계인수 가람시 행정업무 운영 규정', source, section)).toBe('full');
  });

  it('is a part when the other words all come from the source title and point at it', () => {
    expect(namesSection('행정업무 규정 업무의 인계·인수', source, section)).toBe('part');
    expect(namesSection('업무의 인계·인수 행정업무', source, section)).toBe('part');
    // Typed without a space between the two.
    expect(namesSection('행정업무 규정업무의 인계·인수', source, section)).toBe('part');
  });

  it('is neither without the whole section name, with too little of the title, or with other words', () => {
    expect(namesSection('행정업무 규정 인계·인수', source, section)).toBeUndefined();
    expect(namesSection('규정 업무의 인계·인수', source, section)).toBeUndefined();
    expect(namesSection('업무의 인계·인수', source, section)).toBeUndefined();
    expect(namesSection('행정업무 업무의 인계·인수는 어떻게 하나요', source, section)).toBeUndefined();
    expect(namesSection('동부구 규정 업무의 인계·인수', source, section)).toBeUndefined();
  });

  it('takes a short source title whole', () => {
    expect(namesSection('SECTOR 공유 킥보드 재편의 세 단계', 'SECTOR', '공유 킥보드 재편의 세 단계')).toBe('full');
    expect(namesSection('HBM 정의', 'HBM', '정의')).toBe('full');
  });
});

describe('a name or a question', () => {
  it('takes one or two words as a name, and three or more or a question word as a question', () => {
    for (const q of ['당직', '당직근무 예규', 'HBM', 'RoveDock Q']) expect(isQuestion(q)).toBe(false);
    for (const q of [
      '당직근무자는 누가 임명하나',
      '기록물 폐기 절차',
      '병가 기간은?',
      '민간요양기관이란 무엇인가',
      'when is it due',
    ])
      expect(isQuestion(q)).toBe(true);
  });

  it('finds every word of a query in a title, in any order', () => {
    const title = '가람시공유전동킥보드주차관리규정';
    expect(wordsIn('주차관리 규정', title)).toBe(true);
    expect(wordsIn('규정 주차관리', title)).toBe(true);
    expect(wordsIn('주차관리 세칙', title)).toBe(false);
  });

  it('lifts a part of a source whose own name has the words, by how much of the name they are', () => {
    const whole = partNamedLift('민원 접수', '민원의접수');
    expect(whole).toBeGreaterThan(0.25);
    expect(partNamedLift('접수 민원', '민원의접수절차')).toBe(whole);
    // Scattered in a long name that is about something else, they count for little.
    expect(partNamedLift('휴직 기간', '위탁교육을받은직원의휴직과의무근무기간')).toBeLessThan(whole / 3);
    expect(partNamedLift('민원 처리', '민원의접수')).toBe(0);
    // One word stands in many names, and says of none that it is meant.
    expect(partNamedLift('민원', '민원의접수')).toBe(0);
  });

  it('tells a page that bears a word of what is asked about from one that only speaks of it', () => {
    expect(bearsWordOf('출장 여비', ['공무출장'])).toBe(true);
    expect(bearsWordOf('출장 여비', ['수석연구원', '연구원'])).toBe(false);
    // A word made of the page's name is about it; two letters stand in too many words to say so.
    expect(bearsWordOf('주차장관리인 배치', ['주차장'])).toBe(true);
    expect(bearsWordOf('자원봉사자 모집', ['자원'])).toBe(false);
    expect(bearsWordOf('annual leave', ['leaveofabsence'])).toBe(true);
  });
});

describe('an entry of an index', () => {
  it('comes after text that answers half as well, and before what does not answer', () => {
    const index = Array.from({ length: 9 }, (_, i) => `잃어버린 회원증의 재발급 가부 · ${20 + i}-11${i}`).join('\n');
    const answers = '회원증을 잃어버린 사람은 신분증을 내고 다시 받을 수 있으며, 수수료는 천 원이다.';
    const [listed, said, aside] = listedAside([0.9, 0.5, 0.01], [index, answers, '주차장은 여덟 시에 연다.']);
    expect(said).toBe(0.5);
    expect(listed).toBeLessThan(said!);
    expect(listed).toBeGreaterThan(aside!);
    // A reranker that answers in scores under zero is left as it is.
    expect(listedAside([-3], [index])).toEqual([-3]);
  });
});

describe('what a snippet marks', () => {
  it('leaves out the words that only ask', () => {
    expect(markedWords('What did CSF 2.0 add to the Cybersecurity Framework?')).toBe(
      'CSF 2.0 add Cybersecurity Framework?',
    );
  });
  it('marks a query as it is when every word says what it is about, or when only asking words are left', () => {
    expect(markedWords('zero trust architecture')).toBeUndefined();
    expect(markedWords('가람시 견인 기준은?')).toBeUndefined();
    expect(markedWords('what is it')).toBeUndefined();
  });
});
