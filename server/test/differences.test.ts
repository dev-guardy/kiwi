import { beforeEach, describe, expect, it, vi } from 'vitest';

const model = vi.hoisted(() => ({ answers: [] as object[], asked: [] as string[] }));
vi.mock('../src/llm/client.ts', () => ({
  chatJson: vi.fn(async (o: { user: string }, schema: { parse: (x: unknown) => unknown }) => {
    model.asked.push(o.user);
    const next = model.answers.shift();
    if (!next) throw new Error('no answer');
    return schema.parse(next);
  }),
}));

const { differenceSections, onlyHere, partsOf, withoutNoDifference } = await import(
  '../src/compile/write/differences.ts'
);

const o = { title: '거치대', taskId: 'tsk_1' };
const page = (section: string) =>
  [
    '## 신청',
    '',
    '신청은 열흘 전까지 한다[@seg_a]. 담당은 역무실이다[@seg_b].',
    '',
    '## 자료 간 차이',
    '',
    section,
    '',
    '## 관련 원문',
    '',
    '- 안내문[@seg_c]',
  ].join('\n');
const without = page('').replace('## 자료 간 차이\n\n\n\n', '');

describe('a section on what sources say differently', () => {
  beforeEach(() => {
    model.answers = [];
    model.asked = [];
  });

  it('goes where the model twice finds nothing they differ in', async () => {
    model.answers = [{ is: 'other_case' }, { is: 'same' }];
    const body = page('규칙은 신청을, 안내문은 담당을 다룬다[@seg_a][@seg_b]. 두 자료는 서로 어긋나지 않는다.');
    expect(await withoutNoDifference(body, o)).toBe(without);
    // The marks are not shown: they are no words of either source.
    expect(model.asked[0]).not.toContain('seg_a');
  });

  it('stays where one answer finds a difference, or an answer is none of the kinds', async () => {
    const body = page('규칙은 열흘 전까지, 안내문은 닷새 전까지로 정한다[@seg_a][@seg_b].');
    model.answers = [{ is: 'more' }, { is: 'differ' }];
    expect(await withoutNoDifference(body, o)).toBe(body);
    model.answers = [{ is: '' }];
    expect(await withoutNoDifference(body, o)).toBe(body);
  });

  it('loses the part that has no difference to tell of, and keeps the one that has', async () => {
    const [real, none] = [
      '### 기한\n\n규칙은 열흘 전까지, 안내문은 닷새 전까지로 정한다[@seg_a][@seg_b].',
      '### 담당\n\n규칙은 역무실을, 안내문은 역무실의 전화번호를 적는다[@seg_a][@seg_b].',
    ];
    model.answers = [{ is: 'differ' }, { is: 'more' }, { is: 'more' }];
    expect(await withoutNoDifference(page(`${real}\n\n${none}`), o)).toBe(page(real));
  });

  it('keeps what only it told, under a heading that promises less', async () => {
    model.answers = [{ is: 'unanswered' }, { is: 'other_case' }];
    const body = page('규칙은 신청을 다룬다[@seg_a]. 반면 별표는 헬멧을 빌려준다고 적는다[@seg_d]. 서로 다른 일이다.');
    expect(await withoutNoDifference(body, o)).toBe(
      page('별표는 헬멧을 빌려준다고 적는다[@seg_d].').replace('자료 간 차이', '그 밖의 사항'),
    );
  });

  it('is left alone where a person wrote in it, and where the model cannot be asked', async () => {
    const body = page('두 자료는 어긋나지 않는다[@seg_a].');
    expect(await withoutNoDifference(body, { ...o, theirs: (l) => l.includes('어긋나지') })).toBe(body);
    expect(model.asked).toHaveLength(0);
    expect(await withoutNoDifference(body, o)).toBe(body);
  });

  it('is asked about only where a page has one, and ends at the next heading of its level', async () => {
    expect(await withoutNoDifference(without, o)).toBe(without);
    expect(model.asked).toHaveLength(0);
    expect(differenceSections(['## 자료 간 차이', '### 기한', '열흘', '## 끝'])).toEqual([
      { from: 0, to: 3, level: '##' },
    ]);
  });
});

describe('the parts of a section', () => {
  it('are its paragraphs, tables and items, each with the line that leads to it', () => {
    expect(
      partsOf([
        '두 자료는 다음에서 다르다.',
        '- 기한은 열흘과 닷새이다[@seg_a][@seg_b].',
        '- 담당은 역무실과 총무팀이다[@seg_a][@seg_b].',
        '',
        '### 수수료',
        '',
        '| 규칙 | 안내문 |',
        '|---|---|',
        '| 무료[@seg_a] | 천 원[@seg_b] |',
        '',
        '자세히: [[자전거 규칙]]',
        '',
        '서로 어긋난다.',
      ]),
    ).toEqual([
      ['두 자료는 다음에서 다르다.', '- 기한은 열흘과 닷새이다[@seg_a][@seg_b].'],
      ['- 담당은 역무실과 총무팀이다[@seg_a][@seg_b].'],
      [
        '### 수수료',
        '',
        '| 규칙 | 안내문 |',
        '|---|---|',
        '| 무료[@seg_a] | 천 원[@seg_b] |',
        '',
        '자세히: [[자전거 규칙]]',
        '',
        '서로 어긋난다.',
      ],
    ]);
    expect(partsOf(['두 자료는 어긋나지 않는다.', ''])).toEqual([['두 자료는 어긋나지 않는다.']]);
    expect(partsOf([''])).toEqual([]);
  });
});

describe('what only a section tells', () => {
  it('is taken by sentences, and a table whole', () => {
    const elsewhere = new Set(['seg_a']);
    expect(onlyHere(['| 가 | 나 |', '|---|---|', '| 열흘[@seg_a] | 닷새[@seg_b] |'], elsewhere)).toHaveLength(3);
    expect(onlyHere(['| 가 |', '|---|', '| 열흘[@seg_a] |', '', '- 하나다[@seg_a].'], elsewhere)).toEqual([]);
    expect(onlyHere(['- 하나다[@seg_a]. 둘이다[@seg_b].'], elsewhere)).toEqual(['- 둘이다[@seg_b].']);
  });

  it('is no sentence that sets two sources side by side, and none that points at one that went', () => {
    const documentOf = (id: string) => ({ seg_a: 'doc_1', seg_b: 'doc_2', seg_c: 'doc_2' })[id];
    const only = (line: string) => onlyHere([line], new Set(['seg_a']), documentOf);
    expect(only('규칙은 신청을 정하고[@seg_a], 안내문은 담당을 정한다[@seg_b].')).toEqual([]);
    expect(only('한편 헬멧은 접수대에서 빌려준다[@seg_b][@seg_c].')).toEqual([
      '헬멧은 접수대에서 빌려준다[@seg_b][@seg_c].',
    ]);
    expect(only('규칙은 신청을 정한다[@seg_a]. 이는 담당이 따로 있다는 뜻이다[@seg_b].')).toEqual([]);
    expect(only('헬멧은 접수대에 있다[@seg_b]. 이는 무료이다[@seg_c].')).toHaveLength(1);
  });
});
