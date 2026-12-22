import { describe, expect, it } from 'vitest';
import {
  citedIds,
  citedNumbers,
  citingNow,
  dropProcessTalk,
  parseArticle,
  resolveCitations,
  ungroundedNumbers,
  units,
} from '../src/compile/markup.ts';

describe('citations', () => {
  it("turns the writer's local numbers into segment ids and drops unknown ones", () => {
    const ids = ['seg_a', 'seg_b'];
    const r = resolveCitations('보고 기한은 매년 9월 30일이다. [S1][S2] 근거 없는 말. [S9]', (n) => ids[n - 1]);
    expect(citedIds(r.text)).toEqual(['seg_a', 'seg_b']);
    expect(r.used).toEqual(['seg_a', 'seg_b']);
    expect(r.dropped).toBe(1);
    expect(r.text).not.toContain('[S');
  });
});

describe('citations of passages read again', () => {
  it('cites a sentence once when a model cites it before the full stop and again after it', () => {
    const ids = ['seg_a', 'seg_b', 'seg_c'];
    const cited = (text: string) => resolveCitations(text, (n) => ids[n - 1]);
    expect(cited('Docks need two approvals [S1]. [S1][S2]').text).toBe('Docks need two approvals [@seg_a][@seg_b].');
    expect(cited('도크는 80개다[S1][S2].[S3][S1] 다음 문장이다[S3].').text).toBe(
      '도크는 80개다[@seg_a][@seg_b][@seg_c]. 다음 문장이다[@seg_c].',
    );
    expect(cited('One thing.[S1] Another.[S2]').text).toBe('One thing.[@seg_a] Another.[@seg_b]');
    // What a person wrote stands as they wrote it.
    expect(resolveCitations('Two approvals[S1].[S2]', (n) => ids[n - 1], 'person').text).toBe(
      'Two approvals[@seg_a].[@seg_b]',
    );
  });

  it('name the passage that holds them now, and two that come to name one are one', () => {
    const moved = new Map([
      ['seg_old1', 'seg_new1'],
      ['seg_old2', 'seg_new1'],
    ]);
    expect(citingNow('보고 기한은 9월 30일이다.[@seg_old1][@seg_old2] 서식은 별지와 같다.[@seg_kept]', moved)).toBe(
      '보고 기한은 9월 30일이다.[@seg_new1] 서식은 별지와 같다.[@seg_kept]',
    );
    expect(citingNow('{{원문:seg_old1}}', moved)).toBe('{{원문:seg_new1}}');
    expect(citingNow('바뀐 것 없음.[@seg_a]', new Map())).toBe('바뀐 것 없음.[@seg_a]');
  });
});

describe('what a writer says of its own work', () => {
  it("drops a copy of a passage's caution and a sentence that names passages, keeping the rest of the line", () => {
    const body = [
      '## 실적',
      '매출은 84조 원이다.[S1] (주의: 이 조각은 표가 깨진 채 읽혀 수치를 옮겨 적지 않는다.)',
      '원문의 S2, S3, S7, S8 조각은 표가 깨진 채 읽혀 수치의 대응을 알 수 없으므로, 해당 조각의 수치는 근거로 사용하지 않았다.',
      '- 영업이익은 21조 원이다.[S4]',
      'Passages S5 and S6 were read broken, so their numbers are not used.',
    ].join('\n');
    const r = dropProcessTalk(body);
    expect(r.dropped).toBe(3);
    expect(r.text).toBe(['## 실적', '매출은 84조 원이다.[S1]', '- 영업이익은 21조 원이다.[S4]'].join('\n'));
  });

  it("keeps citations, tables and the subject's own names that look like labels", () => {
    const body = [
      '| 등급 | 상태 [S3] |',
      '갤럭시 S24는 2024년에 나왔다.[S1][S2]',
      '조각 작품은 3층에 전시한다.[S5]',
      '근거는 [S3, S5]에 있다.',
    ].join('\n');
    expect(dropProcessTalk(body)).toEqual({ text: body, dropped: 0 });
  });

  it('keeps the citations of a note that only says the line combines its sources, and drops its words', () => {
    const body = [
      '거치대는 40대가 설치되었다. (위키 정리: [S1], [S2], [S3]의 내용을 종합함)',
      'Both reports expect growth (Wiki summary: combines [S4] and [S5]).',
      '이미 실린 글도 같다. (위키 정리: [@seg_a][@seg_b]의 내용을 종합함)',
    ].join('\n');
    expect(dropProcessTalk(body)).toEqual({
      text: [
        '거치대는 40대가 설치되었다.[S1][S2][S3]',
        'Both reports expect growth[S4][S5].',
        '이미 실린 글도 같다.[@seg_a][@seg_b]',
      ].join('\n'),
      dropped: 0,
    });
  });

  it('keeps a parenthesis that says something of the subject, a caution included', () => {
    const body = [
      '기한은 9월 30일이다.[S1] (주의: 2025년 개정 전 기준)',
      '두 보고서는 매출이 늘 것으로 본다 (두 보고서를 함께 보면 증가 폭은 다르다 [S2][S3]).',
      '## 출처 비교 (AI 정리)',
      '거치대는 6베이다 ([S4], [S5]).',
    ].join('\n');
    expect(dropProcessTalk(body)).toEqual({ text: body, dropped: 0 });
  });

  it("leaves a person's words as they were written", () => {
    const written = 'S2 조각은 표가 깨졌다고 직접 적었다.[S1] (위키 정리: [S1]의 내용을 종합함)';
    const r = resolveCitations(written, () => 'seg_a', 'person');
    expect(r.text).toBe('S2 조각은 표가 깨졌다고 직접 적었다.[@seg_a] (위키 정리: [@seg_a]의 내용을 종합함)');
    expect(r.dropped).toBe(0);
  });

  it('is done before citations are resolved, and counted with what was dropped', () => {
    const r = resolveCitations('기한은 9월 30일이다.[S1] S2 조각은 읽지 못했다.', (n) =>
      n === 1 ? 'seg_a' : undefined,
    );
    expect(r.text).toBe('기한은 9월 30일이다.[@seg_a]');
    expect(r.dropped).toBe(1);
  });
});

describe('units', () => {
  it('lists the lines that state something, not headings or table rules', () => {
    const body = [
      '## 보고절차',
      '',
      '각 부서장등은 매년 보고하여야 한다. [@seg_a]',
      '',
      '| 단계 | 기한 |',
      '|---|---|',
      '| 보고 | 매년 9월 30일까지 [@seg_a] |',
      '{{원문:seg_b}}',
    ].join('\n');
    const u = units(body);
    expect(u.map((x) => x.line)).toEqual([2, 4, 6]);
    expect(u[0]!.cites).toEqual(['seg_a']);
    expect(u[1]!.cites).toEqual([]); // the heading row of a table carries no citation
  });
});

describe('ungroundedNumbers', () => {
  const source = ['제정 2026.3.2. 가람시훈령 제1,101호', '초과근무시간이 월 52시간을 초과하는 직위'];
  it('finds numbers the sources do not contain', () => {
    expect(ungroundedNumbers('월 52시간을 초과하면 대상이다', source)).toEqual([]);
    expect(ungroundedNumbers('월 62시간을 초과하면 대상이다', source)).toEqual(['62']);
  });
  it('reads dotted dates and thousands separators in the source', () => {
    expect(ungroundedNumbers('2026년 3월 2일 제1101호로 제정되었다', source)).toEqual([]);
  });
  it('does not accept a number that is only part of a longer one', () => {
    expect(ungroundedNumbers('월 5시간', source)).toEqual(['5']);
  });
});

describe('lists in the writer reply', () => {
  const reply = (aliases: string, questions: string) =>
    `<title>업무계획</title><aliases>${aliases}</aliases><summary>요약입니다.</summary><questions>${questions}</questions><categories>없음</categories><body>${'본문 '.repeat(20)}</body>`;

  it('drops list markers but keeps a number an item begins with', () => {
    const a = parseArticle(
      reply(
        '2026년 업무계획 | 5급 충원 | 2.0 계획',
        '- 2026년 도킹 2.0의 성과는 무엇인가\n1. 당직근무자는 누가 임명하나\n2) 5급 충원 기준은?\n* 병가는 며칠까지',
      ),
    );
    expect(a.aliases).toEqual(['2026년 업무계획', '5급 충원', '2.0 계획']);
    expect(a.questions).toEqual([
      '2026년 도킹 2.0의 성과는 무엇인가',
      '당직근무자는 누가 임명하나',
      '5급 충원 기준은?',
      '병가는 며칠까지',
    ]);
    expect(a.categories).toEqual([]);
  });

  it('files a page under categories named as titles are', () => {
    const a = parseArticle(
      '<title>Privacy risk</title><summary>Privacy risk is a risk.[S1]</summary><categories>risk management | privacy | NIST frameworks</categories><body>' +
        'Privacy risk is a risk to individuals.[S1] '.repeat(3) +
        '</body>',
    );
    expect(a.categories).toEqual(['Risk management', 'Privacy', 'NIST frameworks']);
  });
});

describe('a citation the writer numbers its own way', () => {
  const ids: Record<number, string> = { 1: 'seg_a', 8: 'seg_h', 9: 'seg_i', 10: 'seg_j' };
  it('writes a range out, as a list is', () => {
    expect(citedNumbers('[S8–S10]')).toEqual([8, 9, 10]);
    expect(citedNumbers('[S8-10]')).toEqual([8, 9, 10]);
    expect(citedNumbers('[S1, S8]')).toEqual([1, 8]);
    expect(resolveCitations('The notice sets it [S8–S10].', (n) => ids[n]).text).toBe(
      'The notice sets it [@seg_h][@seg_i][@seg_j].',
    );
  });
  it('cites the passage when the writer names a part of it', () => {
    expect(citedNumbers('[S6:1]')).toEqual([6]);
    expect(citedNumbers('[S2:10]')).toEqual([2]);
    expect(citedNumbers('[S8②]')).toEqual([8]);
    expect(citedNumbers('[S5:①~②]')).toEqual([5]);
    expect(citedNumbers('[S1 서문]')).toEqual([1]);
    expect(citedNumbers('[S1-2, 사·아호]')).toEqual([1, 2]);
    expect(resolveCitations('보고한다[S1:1]. 거쳐야 한다[S8②], [S9 제3항].', (n) => ids[n]).text).toBe(
      '보고한다[@seg_a]. 거쳐야 한다[@seg_h], [@seg_i].',
    );
  });
  it('takes one that names no passage out with the space before it', () => {
    expect(resolveCitations('The report [S99] states 12,000 [S77]. Fine [S1].', (n) => ids[n]).text).toBe(
      'The report states 12,000. Fine [@seg_a].',
    );
  });
});
