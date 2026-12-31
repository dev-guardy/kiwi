/**
 * A table without its rows and a list that never comes (compile/whole.ts): put right from the passage the text cites,
 * or taken out, and nothing said twice.
 */
import { describe, expect, it } from 'vitest';
import { rowAsWritten } from '../src/compile/claims.ts';
import { listsIn, withWhole } from '../src/compile/whole.ts';
import { en } from '../src/content/en.ts';
import { ko } from '../src/content/ko.ts';

const GRADES = [
  '제12조(대출 기간의 연장) 연구 목적으로 빌리는 경우에는 대출 기간을 다음 각 호와 같이 연장할 수 있다.',
  '1. 정회원 : 14일',
  '2. 준회원 및 학생 : 7일',
  '3. 단체 : 1개월',
].join('\n');
const REFUSALS = [
  '제9조(대출의 제한) ① 관장은 회원이 다음 각 호의 어느 하나에 해당하면 대출하지 아니한다. <개정 2024. 3. 5.>',
  '1. 연체한 자료를 돌려주지 아니한 경우',
  '2. 자료를 잃어버리고 변상하지 아니한 경우',
  '가. 희귀 자료',
  '나. 전집의 낱권',
  '3. 열람실의 질서를 어지럽혀 경고를 받은 경우',
  '② 제1항에 따른 제한은 사유가 없어진 날에 풀린다.',
].join('\n');
const SCHEDULE = [
  '[별표 2]',
  '| 구분 | 자료 | 사유 |',
  '| 1 | 필사본 | 훼손의 우려 |',
  '| 2 | 지도 | 크기 |',
  '| 3 | 음반 | 저작권 |',
].join('\n');
const texts: Record<string, string> = {
  seg_g: GRADES,
  seg_r: REFUSALS,
  seg_s: SCHEDULE,
  seg_p: '도서관은 아침 아홉 시에 연다.',
};
const textOf = (id: string) => texts[id];
const whole = (body: string, o: { theirs?: (l: string) => boolean; embeds?: boolean } = {}) =>
  withWhole(body, { textOf, ...o });

describe('the lists a passage sets out', () => {
  it('reads the items, what stands under each, and the words over them', () => {
    const [refusals, ...more] = listsIn(REFUSALS);
    expect(more).toEqual([]);
    expect(refusals!.lead).toContain('대출하지 아니한다.');
    expect(refusals!.lead).not.toContain('개정');
    expect(refusals!.items.map((i) => i.under.length)).toEqual([0, 2, 0]);
  });

  it('takes no list that has lost its beginning, one item alone, or the fields of a form', () => {
    expect(listsIn('4. 넷째 항목\n5. 다섯째 항목')).toEqual([]);
    expect(listsIn('다음과 같다.\n1. 하나뿐인 항목')).toEqual([]);
    expect(listsIn('1. 신청인 성명 :\n2. 연락처 :')).toEqual([]);
  });
});

describe('a passage that may not be shown whole', () => {
  it('is not shown for a line that leads to it, which goes with it', () => {
    const body = '## 대출\n\n열흘이다.[@seg_p]\n\n## 자료\n\n대출하지 않는 자료는 다음과 같다.[@seg_s]';
    expect(withWhole(body, { textOf }).body).toContain('{{원문:seg_s}}');
    expect(withWhole(body, { textOf, shows: (id) => id !== 'seg_s' }).body).toBe('## 대출\n\n열흘이다.[@seg_p]');
  });
});

describe('what a long table comes to', () => {
  it('is no list of the source, and is not shown for one', () => {
    const tally =
      '[집계] 표의 111행을 모두 센 값\n열 3개: 부서, 성명, 직책\n\n- 부서: 17가지\n- 성명: 서로 다른 값 109개';
    const body = '## 구성\n\n열흘이다.[@seg_p]\n\n산하 팀은 다음과 같다.[@seg_t]';
    const done = withWhole(body, { textOf: (id) => (id === 'seg_t' ? tally : textOf(id)) }).body;
    expect(done).not.toMatch(/17가지|원문:seg_t/);
  });
});

describe('a section that says nothing', () => {
  it('goes with its heading, and one that says something stays', () => {
    const body = '## 대출\n\n열흘이다.[@seg_p]\n\n## 자료 간 차이\n\n없음.\n\n## 연체\n\n- 해당 사항 없음';
    expect(whole(body).body).toBe('## 대출\n\n열흘이다.[@seg_p]');
    const said = '## 수수료\n\n청구할 수 없다.[@seg_p]\n\n없음.';
    expect(whole(said).body).toBe(said);
  });

  it('and so does a heading whose last line went with its source', () => {
    expect(whole('## 대출\n\n열흘이다.[@seg_p]\n\n## 관련 원문\n\n').body).toBe('## 대출\n\n열흘이다.[@seg_p]');
    const over = '## 대출\n\n### 기간\n\n열흘이다.[@seg_p]';
    expect(whole(over).body).toBe(over);
    const theirs = '## 대출\n\n열흘이다.[@seg_p]\n\n## 쓸 곳';
    expect(whole(theirs, { theirs: (l) => l === '## 쓸 곳' }).body).toBe(theirs);
  });

  it('stays where a person wrote it', () => {
    const body = '## 자료 간 차이\n\n없음.';
    expect(whole(body, { theirs: (l) => l === '없음.' }).body).toBe(body);
  });
});

describe('a passage shown whole', () => {
  it('stands on a line of its own, once', () => {
    expect(whole('- 서식은 별지에 따른다[@seg_p].{{원문:seg_p}}[@seg_p]\n- 열흘이다.[@seg_g]').body).toBe(
      '- 서식은 별지에 따른다[@seg_p].\n\n{{원문:seg_p}}\n\n- 열흘이다.[@seg_g]',
    );
    expect(whole('{{원문:seg_p}} 사서가 정한다.[@seg_p]').body).toBe('{{원문:seg_p}}\n\n사서가 정한다.[@seg_p]');
    expect(whole('- {{원문:seg_p}}\n\n끝이다.[@seg_p]').body).toBe('{{원문:seg_p}}\n\n끝이다.[@seg_p]');
    const apart = '열흘이다.[@seg_p]\n\n{{원문:seg_p}}';
    expect(whole(apart).body).toBe(apart);
    expect(whole(`${apart}\n\n서식이다. {{원문:seg_p}}`).body).toBe(`${apart}\n\n서식이다.`);
  });
});

describe('a heading with a citation in it', () => {
  it('leaves it to the lines under it', () => {
    expect(whole('## 여는 시각[@seg_p]\n\n아침 아홉 시다.[@seg_p]').body).toBe(
      '## 여는 시각\n\n아침 아홉 시다.[@seg_p]',
    );
    // The only place that cites it keeps it.
    const only = '## 여는 시각[@seg_p]\n\n아침 아홉 시다.';
    expect(whole(only).body).toBe(only);
  });
});

describe('a table left without its rows', () => {
  const head = '| 회원 | 연장 기간 |\n|------|----------|';

  it('is given the rows its passage lists, each cited to it', () => {
    const r = whole(`## 연장\n\n회원마다 정해진 기간만큼 늘어난다[@seg_g].\n\n${head}\n\n한 번만 늘릴 수 있다.`);
    expect(r.body).toBe(
      [
        '## 연장',
        '',
        '회원마다 정해진 기간만큼 늘어난다[@seg_g].',
        '',
        '| 회원 | 연장 기간 |',
        '|------|----------|',
        '| 정회원 | 14일 [@seg_g] |',
        '| 준회원 및 학생 | 7일 [@seg_g] |',
        '| 단체 | 1개월 [@seg_g] |',
        '',
        '한 번만 늘릴 수 있다.',
      ].join('\n'),
    );
    expect(r.tables).toBe(1);
    expect(r.added.map((a) => a.quote)).toEqual(['정회원 : 14일', '준회원 및 학생 : 7일', '단체 : 1개월']);
    // Once right, it is left alone.
    expect(whole(r.body).body).toBe(r.body);
  });

  it('is given back its rows where they were written under it with dots between the cells', () => {
    const r = whole(
      `## 비교\n\n| 구분 | 본관 | 별관 |\n|---|---|---|\n여는 때 · 아홉 시 · 열 시 [@seg_p]\n닫는 때 · 여섯 시 · 다섯 시 [@seg_p]`,
    );
    expect(r.body).toContain('| 여는 때 | 아홉 시 | 열 시 [@seg_p] |\n| 닫는 때 | 여섯 시 | 다섯 시 [@seg_p] |');
  });

  it('gives way to its passage where that is a table, and in a comment goes', () => {
    const body = `## 대출하지 않는 자료\n\n자료의 종류는 별표에 있다[@seg_s].\n\n| 자료 | 사유 |\n|---|---|\n\n나머지는 빌릴 수 있다.`;
    expect(whole(body).body).toBe(
      '## 대출하지 않는 자료\n\n자료의 종류는 별표에 있다[@seg_s].\n\n{{원문:seg_s}}\n\n나머지는 빌릴 수 있다.',
    );
    expect(whole(body, { embeds: false }).body).toBe(
      '## 대출하지 않는 자료\n\n자료의 종류는 별표에 있다[@seg_s].\n\n나머지는 빌릴 수 있다.',
    );
  });

  it('goes, and its heading with it, where no passage has its rows', () => {
    const r = whole(
      `## 여는 때\n\n아홉 시에 연다[@seg_p].\n\n## 비교 표\n| 항목 | 본관 | 별관 |\n|---|---|---|\n\n## 오는 길\n\n걸어서 온다[@seg_p].`,
    );
    expect(r.body).toBe('## 여는 때\n\n아홉 시에 연다[@seg_p].\n\n## 오는 길\n\n걸어서 온다[@seg_p].');
    expect(whole('## 표\n\n|---|---|---|\n\n{{원문:seg_s}}').body).toBe('## 표\n\n{{원문:seg_s}}');
  });

  it('is left to the person who wrote it, and a whole table to itself', () => {
    const empty = '| 이름 | 서명 |\n|---|---|';
    expect(whole(empty, { theirs: (l) => l.includes('서명') }).body).toBe(empty);
    const full = `${head}\n| 정회원 | 14일 [@seg_g] |`;
    expect(whole(full)).toMatchObject({ body: full, tables: 0, lists: 0 });
  });
});

describe('a list that is announced', () => {
  it('comes, in the words of the passage, items under items', () => {
    const r = whole('## 제한\n\n다음 세 가지 경우에는 빌릴 수 없다[@seg_r].\n\n## 문의\n\n안내대에 묻는다[@seg_p].');
    expect(r.body).toBe(
      [
        '## 제한',
        '',
        '다음 세 가지 경우에는 빌릴 수 없다[@seg_r].',
        '',
        '1. 연체한 자료를 돌려주지 아니한 경우[@seg_r]',
        '2. 자료를 잃어버리고 변상하지 아니한 경우[@seg_r]',
        '   - 가. 희귀 자료[@seg_r]',
        '   - 나. 전집의 낱권[@seg_r]',
        '3. 열람실의 질서를 어지럽혀 경고를 받은 경우[@seg_r]',
        '',
        '## 문의',
        '',
        '안내대에 묻는다[@seg_p].',
      ].join('\n'),
    );
    expect(whole(r.body).body).toBe(r.body);
  });

  it('comes after the paragraph where an exception follows the announcement', () => {
    const r = whole(
      '다음 각 호의 어느 하나에 해당하면 빌려주지 않는다[@seg_r]. 다만, 관장이 허락하면 그렇지 않다[@seg_r].',
    );
    expect(r.body.split('\n')[2]).toBe('1. 연체한 자료를 돌려주지 아니한 경우[@seg_r]');
  });

  it('is not said twice: the sentences after it, or lines elsewhere, say it already', () => {
    const inWords =
      '다음 각 호의 어느 하나에 해당하면 빌려주지 않는다[@seg_r]. 연체한 자료를 돌려주지 않은 경우, 잃어버린 자료를 변상하지 않은 경우, 열람실 질서를 어지럽혀 경고받은 경우이다[@seg_r].';
    expect(whole(inWords).body).toBe(inWords);
    const elsewhere =
      '다음 각 호의 어느 하나에 해당하면 빌려주지 않는다[@seg_r].\n\n연체한 자료를 돌려주지 아니한 경우에 그렇다[@seg_r].\n\n자료를 잃어버리고 변상하지 아니한 경우에 그렇다[@seg_r].';
    expect(whole(elsewhere).body).toBe(elsewhere);
  });

  it('is no list where the words mean the next day, a quotation, or what the headings below set out', () => {
    for (const body of [
      '다음 달 초의 경우에는 문을 닫는다[@seg_r].',
      '옛 규칙은 “다음 각 호의 어느 하나에 해당하는 경우”라고 적었다[@seg_r].',
      '## 제한\n\n대출의 제한은 다음과 같다[@seg_p].\n\n### 자료\n\n지도는 빌릴 수 없다[@seg_p].',
    ])
      expect(whole(body).body).toBe(body);
  });

  it('shows the passage where it lists nothing by itself, and a line that cites none and leads nowhere goes', () => {
    expect(
      whole('## 임명\n\n임명 절차는 다음과 같다[@seg_a][@seg_b].\n\n## 임기\n\n임기는 두 해다[@seg_c].').body,
    ).toBe(
      '## 임명\n\n임명 절차는 다음과 같다[@seg_a][@seg_b].\n\n{{원문:seg_a}}\n\n{{원문:seg_b}}\n\n## 임기\n\n임기는 두 해다[@seg_c].',
    );
    const full = '## 임명\n\n절차는 다음과 같다[@seg_a].\n\n- 추천을 받는다[@seg_a].';
    expect(whole(full).body).toBe(full);
    expect(whole('## 임명\n\n절차는 다음과 같다.\n\n## 임기\n\n임기는 두 해다[@seg_c].').body).toBe(
      '## 임기\n\n임기는 두 해다[@seg_c].',
    );
  });

  it('is known by the words of each language', () => {
    for (const s of [
      '다음 각 호의 사항',
      '아래 세 가지 경우',
      '빌리려면 아래 서류를',
      '다음 5개 항목',
      '다음과 같은 경우',
      '다음의 서류',
    ])
      expect(ko.words.announces.test(s), s).toBe(true);
    for (const s of [
      '다음 해의 경우',
      '표시 다음에 따옴표를 하고',
      '총장 다음의 서열을 가지며',
      '그다음 날의 순서',
      '새 계획 아래 하는 네 가지 사업',
      '제목 아래 내용을',
    ])
      expect(ko.words.announces.test(s), s).toBe(false);
    for (const s of ['any of the following cases', 'The steps are as follows.', 'the fees set out below'])
      expect(en.words.announces.test(s), s).toBe(true);
    for (const s of ['on the following day', 'the below-ground store'])
      expect(en.words.announces.test(s), s).toBe(false);
  });
});

describe('a list that lost some of its items', () => {
  it('has them again where the items are pairs, or are most of the passage’s, in the form the text gives them', () => {
    // Two of three, the one between them gone: read as it stood, nothing said that there was another.
    expect(whole('## 연장 기간\n- 정회원: 14일[@seg_g]\n- 단체: 1개월[@seg_g]\n\n한 번만 늘릴 수 있다.').body).toBe(
      '## 연장 기간\n- 정회원: 14일[@seg_g]\n- 준회원 및 학생 : 7일[@seg_g]\n- 단체: 1개월[@seg_g]\n\n한 번만 늘릴 수 있다.',
    );
    expect(whole('| 회원 | 기간 |\n|---|---|\n| 준회원 및 학생 | 7일 [@seg_g] |\n| 단체 | 1개월 [@seg_g] |').body).toBe(
      '| 회원 | 기간 |\n|---|---|\n| 정회원 | 14일 [@seg_g] |\n| 준회원 및 학생 | 7일 [@seg_g] |\n| 단체 | 1개월 [@seg_g] |',
    );
    // Numbered again, and with what stands under the item.
    const r = whole(
      '다음 각 호의 어느 하나에 해당하면 빌려주지 않는다[@seg_r].\n\n1. 연체한 자료를 돌려주지 않은 경우[@seg_r]\n2. 열람실의 질서를 어지럽혀 경고를 받은 경우[@seg_r]',
    );
    expect(r.body.split('\n').slice(2)).toEqual([
      '1. 연체한 자료를 돌려주지 않은 경우[@seg_r]',
      '2. 자료를 잃어버리고 변상하지 아니한 경우[@seg_r]',
      '   - 가. 희귀 자료[@seg_r]',
      '   - 나. 전집의 낱권[@seg_r]',
      '3. 열람실의 질서를 어지럽혀 경고를 받은 경우[@seg_r]',
    ]);
    expect(whole(r.body).body).toBe(r.body);
  });

  it('is left as it is where the text took a few of many, says the rest elsewhere, or a person wrote it', () => {
    texts.seg_t =
      '제2조(정의) 용어의 뜻은 다음과 같다.\n1. “자료”란 책과 지도를 말한다.\n2. “회원”이란 등록한 사람을 말한다.\n3. “관장”이란 도서관의 장을 말한다.\n4. “서가”란 자료를 두는 곳을 말한다.\n5. 삭제 <2024. 3. 5.>';
    const few = '- “자료”란 책과 지도를 말한다[@seg_t].\n- “회원”이란 등록한 사람을 말한다[@seg_t].';
    expect(whole(few).body).toBe(few);
    const most = `${few}\n- “관장”이란 도서관의 장을 말한다[@seg_t].`;
    expect(whole(most).body).toBe(`${most}\n- “서가”란 자료를 두는 곳을 말한다.[@seg_t]`);
    const elsewhere = `${most}\n\n서가란 자료를 두는 곳을 말한다[@seg_t].`;
    expect(whole(elsewhere).body).toBe(elsewhere);
    expect(whole(most, { theirs: (l) => l.includes('관장') }).body).toBe(most);
    expect(whole(most, { embeds: false }).body).toBe(most);
  });
});

describe('a row that is a line of its passage', () => {
  const at = (row: string) => rowAsWritten(row, [{ id: 'seg_g', text: GRADES }]);
  it('is known by its cells, in order, with the figures of the line', () => {
    expect(at('| 정회원 | 14일 [@seg_g] |')).toEqual({ segment_id: 'seg_g', quote: '정회원 : 14일' });
    expect(at('| 준회원 및 학생 | 7일 [@seg_g] |')?.quote).toBe('준회원 및 학생 : 7일');
  });
  it('is not one with another figure, another order, or half of the line', () => {
    expect(at('| 정회원 | 4일 |')).toBeUndefined();
    expect(at('| 14일 | 정회원 |')).toBeUndefined();
    expect(at('| 준회원 | 7일 |')).toBeUndefined();
    expect(at('| 단체 | 14일 |')).toBeUndefined();
  });
});
