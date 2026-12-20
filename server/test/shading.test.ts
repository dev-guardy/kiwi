/**
 * A passage shaded on the pages of its file (web/src/shading.ts): from its head on the page it starts on, taken up
 * where the next page goes on with it, followed past the small differences between the read text and the printed
 * runs, and never past its own end.
 */
import { describe, expect, it } from 'vitest';
import { coveredRuns } from '../../web/src/shading.ts';

const passage = [
  '제2조(용어의 정의) 이 내규에서 쓰는 말의 뜻은 다음과 같다.',
  '1. "배차"란 업무용 차량을 부서에 내어 주는 일을 말한다.',
  '2. "운행기록"이란 출발과 도착 시각, 주행거리와 주유량을 적은 것을 말한다.',
  '3. "정비"란 차량을 정해진 주기에 점검하고 고치는 일을 말한다.',
].join('\n');
const shaded = (runs: string[], continued = false) => coveredRuns(runs, passage, continued).map((i) => runs[i]);

describe('a passage shaded on its pages', () => {
  it('runs from its head to the foot of its first page, and goes on at the top of the next until it ends', () => {
    const first = [
      '제1조(목적) 이 내규는 차량 운행을 정한다.',
      '제2조(용어의 정의) 이 내규에서 쓰는 말의 뜻은',
      '다음과 같다. 1. "배차"란 업무용 차량을 부서에',
      '내어 주는 일을 말한다. 2. "운행기록"이란 출발과',
      '- 3 -',
    ];
    const next = [
      '가람시 수송지원반 내규',
      '도착 시각, 주행거리와 주유량을 적은 것을 말한다.',
      '3. "정비"란 차량을 정해진 주기에 점검하고 고치는',
      '일을 말한다.',
      '제3조(배차 신청) 차량을 쓰려는 부서는 신청서를 낸다.',
    ];
    expect(shaded(first)).toEqual(first.slice(1, 4));
    expect(shaded(next, true)).toEqual(next.slice(1, 4));
  });

  it('picks up again after a line the text left out, and does not stop at the first difference', () => {
    const page = [
      '제2조(용어의 정의) 이 내규에서 쓰는 말의 뜻은 다음과 같다.',
      '1. "배차"란 업무용 차량을 부서에 내어 주는 일을 말한다.',
      '* 별표 1 참조',
      '2. “운행기록”이란 출발과 도착 시각, 주행거리와 주유량을 적은 것을 말한다.',
    ];
    expect(shaded(page)).toEqual([page[0], page[1], page[3]]);
  });

  it('takes up a passage on a later page only where a long stretch of it stands, not a phrase every item has', () => {
    expect(shaded(['다른 조문이다. 이 일을 말한다. 끝.'], true)).toEqual([]);
  });

  it('finds nothing on a page its head is not on, as the page it starts on is told by', () => {
    expect(shaded(['도착 시각, 주행거리와 주유량을 적은 것을 말한다.'])).toEqual([]);
  });
});
