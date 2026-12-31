/**
 * Where a passage went when its file was read again (ingest/successors.ts): the passage of the new
 * reading that holds most of its text, whatever the new reading changed around it.
 */
import { describe, expect, it } from 'vitest';
import { cutInto, HELD, heldIn, restsOn, setOutAnew, shingles, successorsOf } from '../src/ingest/successors.ts';

const at = (id: string, text: string) => ({ id, text });

describe('the successor of a passage read again', () => {
  it('is the passage that holds its text, with what the reading took out or set apart', () => {
    const before = [
      // The deck's name read into every slide, as a running header was before.
      at('old1', '가람시 공유 킥보드 현황\n운영 대수\n공유 킥보드는 2019년 1,200대에서 2023년 6,800대로 늘었다.'),
      at('old2', '가람시 공유 킥보드 현황\n매출\n공유 킥보드 대여 매출은 2023년 1,500억 원을 넘었다.'),
      // Figures read as a line, now set as a table's row.
      at('old3', '포괄손익계산서\n매출액 1,462 1,503 1,720\n영업이익 129 152 248'),
    ];
    const now = [
      at('new1', '운영 대수\n가람시 공유 킥보드 현황\n공유 킥보드는 2019년 1,200대에서 2023년 6,800대로 늘었다.'),
      at('new2', '매출\n공유 킥보드 대여 매출은 2023년 1,500억 원을 넘었다.'),
      at('new3', '포괄손익계산서\n| 매출액 | 1,462 | 1,503 | 1,720 |\n| 영업이익 | 129 | 152 | 248 |'),
    ];
    const found = successorsOf(before, now);
    expect(found.map((f) => [f.segment_id, f.successor_id])).toEqual([
      ['old1', 'new1'],
      ['old2', 'new2'],
      ['old3', 'new3'],
    ]);
    // Lines in another order break only the letter pairs across them.
    expect(found[0]!.share).toBeGreaterThan(0.95);
    expect(found[1]!.share).toBeGreaterThan(HELD);
    expect(found[2]!.share).toBe(1);
  });

  it('goes to the part holding most of it when it was cut in two, to neither when cut evenly, and to the whole when passages were joined', () => {
    const lead =
      '투자의견 매수를 유지한다. 메모리 가격 상승이 이어지고 있다. 서버 수요가 회복되었고 재고는 정상 수준으로 내려왔다. 하반기 출하도 늘어날 것으로 본다.';
    const tail = '목표주가는 520,000원으로 올린다.';
    expect(successorsOf([at('old', `${lead} ${tail}`)], [at('a', lead), at('b', tail)])).toEqual([
      expect.objectContaining({ segment_id: 'old', successor_id: 'a' }),
    ]);
    // Cut in two halves, a claim cited to it may stand in either: it is shown in neither.
    const half = '메모리 가격 상승이 이어지고 있으며 서버 수요가 회복되었다.';
    const other = '목표주가는 520,000원으로 올리고 투자의견 매수를 유지한다.';
    expect(successorsOf([at('old', `${half} ${other}`)], [at('a', half), at('b', other)])).toEqual([]);
    const joined = successorsOf(
      [at('x', '제1조(목적) 이 규정은 학습을 정한다.'), at('y', '제2조(정의) 학습이란 업무 역량을 기르는 일이다.')],
      [at('xy', '제1조(목적) 이 규정은 학습을 정한다.\n제2조(정의) 학습이란 업무 역량을 기르는 일이다.')],
    );
    expect(joined.map((f) => f.successor_id)).toEqual(['xy', 'xy']);
  });

  it('is none where the new reading does not hold its text', () => {
    expect(
      successorsOf(
        [at('old', '분기 실적은 시장 기대를 크게 웃돌았다.')],
        [at('new', '목표주가는 520,000원으로 올린다.')],
      ),
    ).toEqual([]);
    expect(successorsOf([at('old', '무엇이든')], [])).toEqual([]);
  });

  it('counts the runs of letters held, not the spaces, the rules of a table or the order of the lines', () => {
    expect(heldIn(shingles(['매출액 1,462 1,503']), shingles(['| 매출액 | 1,462 | 1,503 |']))).toBe(1);
    expect(heldIn(shingles(['첫째 줄입니다', '둘째 줄입니다']), shingles(['둘째 줄입니다', '첫째 줄입니다']))).toBe(1);
    expect(heldIn(shingles(['가나다라마']), shingles(['바사아자차']))).toBe(0);
    expect(heldIn(new Set(), shingles(['아무것']))).toBe(0);
  });

  it('knows a table whose merged cells were once written into every column and row they cover', () => {
    const wide = [
      '별표 3 관찰 일지 보존기간',
      '| 온실 관리 | 온실 관리 | 온실 관리 | 물 준 기록 | 물 준 기록 | 2년 | 2년 | 2년 |',
      '| 온실 관리 | 온실 관리 | 온실 관리 | 온도 기록지 | 온도 기록지 | 5년 | 5년 | 5년 |',
      '| 씨앗 보관 | 씨앗 보관 | 씨앗 보관 | 종자 반출 대장 | 종자 반출 대장 | 영구 | 영구 | 영구 |',
    ].join('\n');
    const once = [
      '별표 3 관찰 일지 보존기간',
      '| 온실 관리 | 물 준 기록 | 2년 |',
      '| 온실 관리 | 온도 기록지 | 5년 |',
      '| 씨앗 보관 | 종자 반출 대장 | 영구 |',
    ].join('\n');
    expect(successorsOf([at('old', wide)], [at('other', '별표 4 온실 문 여는 때'), at('new', once)])).toEqual([
      { segment_id: 'old', successor_id: 'new', share: 1 },
    ]);
  });

  it('does not take one table of figures for another because both are figures', () => {
    const income = at('old', '당기순이익 9,736 13,118 21,402 25,877\n매출액 12.4 8.6 14.4 9.3');
    const balance = at(
      'bs',
      '재무상태표\n| 유동자산 | 23,604 | 25,112 | 27,035 | 29,870 |\n| 현금 | 4,215 | 5,038 | 4,871 | 6,402 |',
    );
    expect(successorsOf([income], [balance])).toEqual([]);
  });

  it('looks on the pages a passage stood on first', () => {
    const line = '목표주가는 520,000원으로 올린다.';
    const found = successorsOf(
      [{ id: 'old', text: line, page_start: 5, page_end: 5 }],
      [
        { id: 'p1', text: `요약\n${line}`, page_start: 1, page_end: 1 },
        { id: 'p5', text: `투자의견\n${line}`, page_start: 5, page_end: 5 },
      ],
    );
    expect(found.map((f) => f.successor_id)).toEqual(['p5']);
  });

  it('follows a picture to where the words printed in it are read now', () => {
    // A slide once read from its picture, now read from its text.
    const picture = at(
      'fig',
      "[그림]\n3개의 상자로 나뉘어 각각 '도크설치', '충전관리', '견인연계'를 주제로 사업 방향을 정리한 구성도\n그림 속 글자:\n보도 위 킥보드 없는 거리 만들기",
    );
    const slide = at(
      's38',
      '도킹 사업 방향\n보도 위 킥보드 없는 거리 만들기\n도크설치\n충전관리\n견인연계\n- 구청별 설치 구역 확대',
    );
    expect(successorsOf([picture], [at('other', '주차 단속 안내'), slide]).map((f) => f.successor_id)).toEqual(['s38']);
    // What it shows, without words enough to tell where they went, is followed nowhere.
    expect(
      successorsOf([at('fig2', "[그림]\n킥보드를 세우는 사람의 사진. '제자리'")], [slide, at('s7', '언제나 제자리')]),
    ).toEqual([]);
  });
});

describe('a passage cut in several when its file was read again', () => {
  const lend = '서식 1 표본 대여 신청서\n| 신청인 | 소속 | 대여할 표본 | 돌려줄 날 |\n| | | | |';
  const visit = '서식 2 온실 견학 신청서\n| 단체 이름 | 견학 인원 | 인솔자 연락처 |\n| | | |';
  const seeds = '서식 3 씨앗 나눔 접수 대장\n| 접수 번호 | 받은 씨앗 | 받은 사람 |\n| | | |';
  const now = [at('a', '제1조 온실은 아침에 연다.'), at('b', lend), at('c', visit), at('d', seeds)];

  it('went to each passage that stood in it, and to none that only shares a line with it', () => {
    expect(
      cutInto(`${lend}\n${visit}\n${seeds}`, now)
        .map((p) => p.id)
        .sort(),
    ).toEqual(['b', 'c', 'd']);
    expect(cutInto(lend, now).map((p) => p.id)).toEqual(['b']);
    expect(cutInto('안내문', now)).toEqual([]);
    // A line of it that is a passage by itself now is a part, however little of the whole it is.
    const last = at('e', '이 규칙은 봄부터 쓴다.');
    expect(cutInto(`${last.text}\n${lend}\n${visit}\n${seeds}`, [...now, last]).at(-1)?.id).toBe('e');
  });

  it('is the source of a line of a page where it holds what the line says', () => {
    const parts = now.slice(1);
    expect(restsOn('견학을 신청할 때는 인솔자 연락처와 견학 인원을 적는다.', parts)?.id).toBe('c');
    expect(restsOn('| 표본 대여 | 돌려줄 날 |', parts)?.id).toBe('b');
    expect(restsOn('비가 오면 문을 닫는다.', parts)).toBeUndefined();
    expect(restsOn('', parts)).toBeUndefined();
  });
});

describe('a passage whose rows were set out anew', () => {
  const rows = '| 순찰 일지 누락 | | ◉ | |\n| 열쇠 분실 | ◉ | | |\n| 전등 고장 미신고 | | | ◉ |';
  const named = '| 어긴 일 | 처분 | 처분 | 처분 |\n| 어긴 일 | 정직 | 경고 | 주의 |';

  it('tells its page: its columns have names they did not have, or its lines have become a table', () => {
    // The second row of the head was left out of the part of a long table that goes on over a page.
    expect(setOutAnew(`별표 (계속)\n| 어긴 일 | 처분 | 처분 | 처분 |\n${rows}`, `별표 (계속)\n${named}\n${rows}`)).toBe(
      'table_read',
    );
    // A part that began at its first row, and has its head now.
    expect(setOutAnew(rows, `${named}\n${rows}`)).toBe('table_read');
    expect(
      setOutAnew(
        '분기별 반납\n1분기 2분기\n본관 1,240 1,310\n동관 860 905\n서관 412 388',
        '분기별 반납\n| | 1분기 | 2분기 |\n| --- | --- | --- |\n| 본관 | 1,240 | 1,310 |\n| 동관 | 860 | 905 |\n| 서관 | 412 | 388 |',
      ),
    ).toBe('table_read');
  });

  it('tells its page when what stood in it as lines of text is code, which its indents belong to', () => {
    const flat = '설정은 이렇게 쓴다\nlamp:\nport: 80\noil: 3';
    const code = '설정은 이렇게 쓴다\n```yaml\nlamp:\n  port: 80\n  oil: 3\n```';
    expect(setOutAnew(flat, code)).toBe('code_read');
    expect(setOutAnew(code, code.replace('80', '80 '))).toBeUndefined();
  });

  it('says nothing where the same table was only cut elsewhere, or is no table', () => {
    const whole = `${named}\n${rows}`;
    expect(setOutAnew(whole, whole)).toBeUndefined();
    expect(setOutAnew(whole, `${whole}\n| 초소 이탈 | ◉ | | |`)).toBeUndefined();
    expect(setOutAnew(`${whole}\n| 초소 이탈 | ◉ | | |`, whole)).toBeUndefined();
    expect(
      setOutAnew('본관은 1층에 있다.\n동관은 2층에 있다.', '본관은 1층에 있다. 동관은 2층에 있다.'),
    ).toBeUndefined();
  });
});
