/**
 * A text cut by its own table of contents (segment/contents.ts), and headings that have no text under them
 * (segment/segmenter.ts). No model and no database.
 */
import { describe, expect, it } from 'vitest';
import type { Line, ParsedFile } from '../src/parse/types.ts';
import { byContents, contentsOf, numbering } from '../src/segment/contents.ts';
import { segmentFile } from '../src/segment/segmenter.ts';

const file = (lines: Line[], format = 'hwp'): ParsedFile => ({ format, lines, warnings: [] }) as unknown as ParsedFile;
const line = (text: string): Line => ({ text, ...(text.startsWith('|') ? { table: true } : {}) });
const text = (about: string): Line[] => [
  line(`${about}에 관하여 담당자는 이 절의 순서에 따라 처리하고 결과를 기록으로 남긴다.`),
  line(`${about}의 기록은 다음 해 첫 달까지 보관하며 필요하면 연장할 수 있다.`),
];

const CONTENTS = [
  '차  례',
  '제1장 문서의 작성 ··············· 3',
  '1. 문서의 개요 ················ 3',
  '2. 문서의 기안 ················ 8',
  '제2장 문서의 관리 ··············· 21',
  '1. 문서의 등록 ················ 21',
  '2. 문서의 보존 ················ 30',
];
/** A handbook: its parts headed in drawn tables, a sample letter with numbered lines, and the form of a rule. */
const handbook: Line[] = [
  line('가람시 문서 편람'),
  ...CONTENTS.map(line),
  line('제1장'),
  line('문서의 작성'),
  line('|  |  | 1 | 문서의 개요 |  |'),
  ...text('문서의 개요'),
  { text: '|  |  | 2 | 문서의 기안 |  |', table: true },
  ...text('문서의 기안'),
  line('1. 행사 개요'),
  line('2. 협조 사항'),
  ...text('본보기 편지'),
  line('[별지 제5호서식] 기안문'),
  ...text('기안문 서식'),
  line('제2장 문서의 관리'),
  line('1. 문서의 등록'),
  ...text('문서의 등록'),
  line('2. 문서의 보존'),
  ...text('문서의 보존'),
];

describe('the contents of a text', () => {
  it('reads what they list, how deep each part lies, and not the page', () => {
    const { listed } = contentsOf(handbook)!;
    expect(listed.map((e) => [e.level, e.name])).toEqual([
      [1, '제1장 문서의 작성'],
      [2, '1. 문서의 개요'],
      [2, '2. 문서의 기안'],
      [1, '제2장 문서의 관리'],
      [2, '1. 문서의 등록'],
      [2, '2. 문서의 보존'],
    ]);
  });

  it('knows contents without a title over them by the dots that fill their lines, and pages of a chapter', () => {
    const book = [
      '1장 대기의 구조',
      '1.1 대기의 성분 ············ 1-2',
      '1.2 기온과 고도 ············ 1-9',
      '2장 바람',
      '2.1 바람의 원인 ············ 2-1',
      '2.2 국지풍 ················ 2-8',
    ].map(line);
    expect(contentsOf([...book, ...text('대기')])!.listed.map((e) => [e.level, e.name])).toEqual([
      [1, '1장 대기의 구조'],
      [2, '1.1 대기의 성분'],
      [2, '1.2 기온과 고도'],
      [1, '2장 바람'],
      [2, '2.1 바람의 원인'],
      [2, '2.2 국지풍'],
    ]);
  });

  it('takes no table of figures and no list of years for contents', () => {
    expect(
      contentsOf(['연도별 방문객', '2021년 310', '2022년 415', '2023년 502', '2024년 640', '2025년 700'].map(line)),
    ).toBeUndefined();
  });

  it('tells how a heading is numbered', () => {
    for (const [given, style, number] of [
      ['제3장 바람', '장', '3'],
      ['3 장 바람', '장', '3'],
      ['Ⅳ. 추진 계획', 'Ⅰ', '4'],
      ['IV. 추진 계획', 'Ⅰ', '4'],
      ['3.1.2 돌풍', '1.1.1.', '3.1.2'],
      ['12. 결론', '1.', '12'],
      ['나) 절차', '가)', '2'],
      ['Chapter 2 Wind', 'chap', '2'],
    ] as const) {
      const n = numbering(given);
      expect([given, n.style.replace(/^(1\.)+$/, (s) => s), n.number]).toEqual([
        given,
        style === '1.1.1.' ? '1.1.1.' : style,
        number,
      ]);
    }
  });
});

describe('a text cut by its contents', () => {
  const { segments } = segmentFile(file(handbook));
  const at = (said: string) => segments.find((s) => s.text.includes(said))!;

  it('heads its passages with the parts listed, drawn in a table or not', () => {
    for (const [said, label, path] of [
      ['문서의 개요에 관하여', '1. 문서의 개요', '제1장 문서의 작성'],
      ['문서의 기안에 관하여', '2. 문서의 기안', '제1장 문서의 작성'],
      ['문서의 등록에 관하여', '1. 문서의 등록', '제2장 문서의 관리'],
      ['문서의 보존에 관하여', '2. 문서의 보존', '제2장 문서의 관리'],
    ] as const) {
      expect(at(said).label).toBe(label);
      expect(at(said).path).toEqual([path]);
    }
  });

  it('lets a numbered line of a sample letter and a printed form head nothing', () => {
    expect(segments.map((s) => s.label)).not.toContain('1. 행사 개요');
    expect(at('본보기 편지에').label).toBe('2. 문서의 기안');
    expect(at('기안문 서식에').label).toBe('2. 문서의 기안');
    expect(segments.every((s) => !s.key.startsWith('별지'))).toBe(true);
  });

  it('leaves alone a text whose parts are not where its contents say, and a rule, which has a grammar of its own', () => {
    expect(byContents([...CONTENTS.map(line), ...text('다른 이야기')])).toBeUndefined();
    const rule = [
      '별빛도서관 이용 규정',
      '목 차',
      '제1장 총칙 ············ 1',
      '제1조(목적) ············ 1',
      '제2조(정의) ············ 1',
      '제2장 이용 ············ 2',
      '제3조(대출) ············ 2',
      '제1장 총칙',
      '제1조(목적) 이 규정은 도서관의 이용에 필요한 사항을 정함을 목적으로 한다.',
      '제2조(정의) 이 규정에서 쓰는 용어의 뜻은 다음과 같다.',
      '제2장 이용',
      '제3조(대출) 한 사람이 다섯 권까지 두 주 동안 빌릴 수 있다.',
    ].map(line);
    expect(byContents(rule)).toBeUndefined();
    expect(segmentFile(file(rule)).segments.map((s) => s.key)).toEqual(
      expect.arrayContaining(['제1조', '제2조', '제3조']),
    );
  });

  it('cuts by its articles a rule printed whole among its parts, and goes on by its contents after it', () => {
    const lines = [
      '차 례',
      'Ⅰ. 제도의 이해 ············ 1',
      'Ⅱ. 신청 절차 ············ 5',
      'Ⅲ. 도서관 운영 규칙 ············ 9',
      'Ⅳ. 자주 묻는 질문 ············ 14',
      'Ⅴ. 연락처 ············ 20',
    ].map(line);
    const rule = ['목적', '정의', '신청', '심사', '지원'].map((t, i) =>
      line(`제${i + 1}조(${t}) 이 규칙은 별빛도서관의 ${t}에 관한 사항을 다음과 같이 정한다.`),
    );
    const cut = segmentFile(
      file([
        ...lines,
        line('Ⅰ. 제도의 이해'),
        ...['제도의 취지', '제도의 대상', '제도의 연혁'].flatMap(text),
        line('Ⅱ. 신청 절차'),
        ...['신청서의 작성', '신청서의 접수'].flatMap(text),
        line('Ⅲ. 도서관 운영 규칙'),
        ...rule,
        line('Ⅳ. 자주 묻는 질문'),
        ...text('질문'),
        line('Ⅴ. 연락처'),
        ...text('연락처'),
      ]),
    ).segments;
    expect(cut.filter((s) => s.kind === 'article').map((s) => s.key)).toEqual([1, 2, 3, 4, 5].map((n) => `제${n}조`));
    expect(cut.find((s) => s.text.includes('질문에 관하여'))?.label).toBe('Ⅳ. 자주 묻는 질문');
  });
});

describe('the index at the end of a book cut by its contents', () => {
  const dots = '·····································';
  const index = [
    '가람시 문서 편람 총목차',
    '1. 문서 일반',
    `옛 서식을 쓴 문서의 효력 ${dots} 1-13`,
    `도장을 찍지 않은 문서의 접수 ${dots} 2-29`,
    // An entry over three lines, one whose name leaves no room for the dots, and one whose dots have a line of their own.
    '두 부서가 함께 쓴 문서를 한 부서가 나중에 고쳐 쓴 때 처음',
    '문서를 보관하던 부서에 그 사실을 알려야 하는지와 알리지',
    `않은 때의 효력 ${dots} 14-161`,
    '시민이 우편으로 보낸 문서가 늦게 닿은 때 접수한 날을 정하는 방법 ·24-82',
    '이름이 바뀐 부서가 앞서 만든 문서를 고치는 절차와 그 표시를 하는 자리',
    `${dots}${dots} 27-151`,
    `없어진 부서의 문서 ${dots} 28-16`,
    '2. 보존 일반',
    `보존 기간의 셈 ${dots} 9-44`,
    `물에 젖은 문서의 복원 ${dots} 9-46`,
    `빌려 준 문서의 독촉 ${dots} 11-47`,
  ];

  it('stands by itself, an entry to a line, and is no part of the last chapter', () => {
    const { segments } = segmentFile(
      file([...handbook, ...index.map((t): Line => ({ text: t, full: true, trailingSpace: false }))], 'pdf'),
    );
    const last = segments.findLast((s) => s.label.includes('문서의 보존'))!;
    expect(last.text).not.toContain('옛 서식');
    const said = segments
      .filter((s) => [...s.path, s.label].includes('가람시 문서 편람 총목차'))
      .map((s) => s.text)
      .join('\n');
    expect(said.split('\n').filter((l) => / · \d+-\d+$/.test(l))).toEqual([
      '옛 서식을 쓴 문서의 효력 · 1-13',
      '도장을 찍지 않은 문서의 접수 · 2-29',
      '두 부서가 함께 쓴 문서를 한 부서가 나중에 고쳐 쓴 때 처음 문서를 보관하던 부서에 그 사실을 알려야 하는지와 알리지 않은 때의 효력 · 14-161',
      '시민이 우편으로 보낸 문서가 늦게 닿은 때 접수한 날을 정하는 방법 · 24-82',
      '이름이 바뀐 부서가 앞서 만든 문서를 고치는 절차와 그 표시를 하는 자리 · 27-151',
      '없어진 부서의 문서 · 28-16',
      '보존 기간의 셈 · 9-44',
      '물에 젖은 문서의 복원 · 9-46',
      '빌려 준 문서의 독촉 · 11-47',
    ]);
  });
});

describe('a heading with nothing under it', () => {
  const h = (t: string, heading: number): Line => ({ text: t, heading });
  const cut = segmentFile(
    file([
      h('제3장 기상 관측', 1),
      h('3.1 레이더의 원리', 2),
      h('3.2 레이더의 활용', 2),
      h('3.1 레이더의 원리', 2),
      ...text('레이더의 원리'),
      h('3.2 레이더의 활용', 2),
      ...text('레이더의 활용'),
    ]),
  ).segments;

  it('goes into the passage of the next that has a text, and is none by itself', () => {
    expect(cut.map((s) => s.label)).toEqual(['3.1 레이더의 원리', '3.2 레이더의 활용']);
    expect(cut[0]!.path).toEqual(['제3장 기상 관측']);
    expect(cut[0]!.text.split('\n').slice(0, 4)).toEqual([
      '제3장 기상 관측',
      '3.1 레이더의 원리',
      '3.2 레이더의 활용',
      '3.1 레이더의 원리',
    ]);
  });

  it('stays where nothing comes after it, and a slide stays a passage of its own', () => {
    const last = segmentFile(file([h('1. 개요', 1), ...text('개요'), h('2. 붙임 자료', 1)])).segments;
    expect(last.map((s) => s.label)).toEqual(['1. 개요', '2. 붙임 자료']);
    const deck = segmentFile(file([h('시장 현황', 1), h('성장 전망', 1), ...text('성장 전망')], 'pptx')).segments;
    expect(deck.map((s) => s.label)).toEqual(['시장 현황', '성장 전망']);
  });
});
