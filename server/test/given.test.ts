import { describe, expect, it } from 'vitest';
import { folded, given, namedFirst, type Offered, wholeBorneOut } from '../src/search/given.ts';

const clause =
  '제62조(신고자 보호 및 비밀보장) 불법 주차 신고를 처리하는 직원은 신고자의 이름이나 연락처, 신고 사진을 운영사나 다른 사람에게 알려서는 아니 된다.';
const other =
  '제8조(민원의 정보보호) 가람시 각 부서의 장은 민원을 처리하며 알게 된 민원인의 개인정보가 새어 나가지 않도록 필요한 조치를 하여야 한다.';
const passage = (segment: string, text: string, more: Partial<Offered> = {}): Offered => ({
  segment,
  part: false,
  text,
  cites: [],
  amended: false,
  ...more,
});
const section = (text: string, cites: string[]): Offered => ({ part: false, text, cites, amended: false });
const same = (x: Offered) => x;

describe('what is given of the passages found', () => {
  it('leaves out a section whose passages are all given above it, and keeps one that draws on more', () => {
    const list = [
      passage('s1', clause),
      section('신고자의 신분은 보호된다.', ['s1']),
      section('신고자 보호와 민원 정보보호를 함께 보면 이렇다.', ['s1', 's2']),
    ];
    expect(given(list, 10, same)).toEqual([list[0], list[2]]);
  });

  it('does not take a long passage given by one of its parts for the passage', () => {
    const list = [passage('s1', clause, { part: true }), section('신고자의 신분은 보호된다.', ['s1'])];
    expect(given(list, 10, same)).toEqual(list);
  });

  it('leaves out what only repeats what stands above it', () => {
    // A section drawing on three passages, one of them the clause it quotes, and the clause found below it.
    const list = [
      section(`신고자 보호 조항은 이렇게 정한다. ${clause}`, ['s1', 's8', 's9']),
      passage('s1', clause),
      passage('s2', other),
    ];
    expect(given(list, 10, same)).toEqual([list[0], list[2]]);
  });

  it('gives a passage an amendment changed all the same: it comes with what it read before', () => {
    const list = [
      section(`신고자 보호 조항은 이렇게 정한다. ${clause}`, ['s1', 's8', 's9']),
      passage('s1', clause, { amended: true }),
      passage('s2', other),
    ];
    expect(given(list, 10, same)).toEqual(list);
  });

  it('gives a section written from one passage found as well as that passage, in its place', () => {
    // An article's overview section, then another source, then the article's own passage: the passage comes up.
    const overview = section('신고자의 신분과 신고 내용은 공개하지 않는다.', ['s1']);
    const list = [overview, passage('s2', other), passage('s1', clause)];
    expect(folded(list, same)).toEqual([list[2], list[1]]);
    expect(given(list, 10, same)).toEqual([list[2], list[1]]);
    // A section that puts two passages together stays: given as both, it would take twice its room.
    const both = [
      section('신고자 보호와 민원 정보보호를 함께 보면 이렇다.', ['s1', 's2']),
      passage('s2', other),
      passage('s1', clause),
    ];
    expect(folded(both, same)).toEqual(both);
  });

  it('keeps a section that draws on a passage not found, or on a passage given by one of its parts', () => {
    const unfound = [section('신고자의 신분은 보호된다.', ['s7']), passage('s1', clause)];
    expect(folded(unfound, same)).toEqual(unfound);
    const inPart = [section('신고자의 신분은 보호된다.', ['s1']), passage('s1', clause, { part: true })];
    expect(folded(inPart, same)).toEqual(inPart);
  });

  it('stops at the most that is given', () => {
    const list = [
      passage('s1', clause),
      passage('s2', other),
      passage('s3', '세 번째 조각은 전혀 다른 내용을 정한다: 수수료는 열람 1건당 500원으로 한다.'),
    ];
    expect(given(list, 2, same)).toEqual(list.slice(0, 2));
  });
});

describe('a question the model read as being about a whole source', () => {
  it('is one when the cross-encoder finds the overview about as good an answer as the best passage', () => {
    expect(wholeBorneOut(0.963, 0.997)).toBe(true);
    expect(wholeBorneOut(0.99, 0.89)).toBe(true);
    expect(wholeBorneOut(1, 1)).toBe(true);
  });

  it('is not when a passage answers it far better than the overview does', () => {
    expect(wholeBorneOut(0.002, 0.999)).toBe(false);
    expect(wholeBorneOut(0.695, 0.965)).toBe(false);
    expect(wholeBorneOut(0.79, 0.979)).toBe(false);
  });

  it('is left to the model where the cross-encoder says nothing, or speaks on another scale', () => {
    expect(wholeBorneOut(undefined, 0.99)).toBe(true);
    expect(wholeBorneOut(0.2, undefined)).toBe(true);
    expect(wholeBorneOut(-3.1, 7.4)).toBe(true);
  });
});

describe('the passages of the source a question names', () => {
  const p = (id: string, relevance: number | undefined, named = false) => ({ id, relevance, named });
  const order = (list: Array<ReturnType<typeof p>>) =>
    namedFirst(
      list,
      (x) => x.named,
      (x) => x.relevance,
    ).map((x) => x.id);

  it('go before the others the cross-encoder found about as good, in their own order', () => {
    // Ten firms' tables of one company's year all read alike to it: the firm asked for is the third and the sixth.
    const list = [
      p('a', 0.9999),
      p('b', 0.9996),
      p('named-1', 0.9994, true),
      p('c', 0.998),
      p('d', 0.997),
      p('named-2', 0.95, true),
      p('e', 0.4),
    ];
    expect(order(list)).toEqual(['named-1', 'named-2', 'a', 'b', 'c', 'd', 'e']);
  });

  it('go first when they read as less of an answer than another source on the same matter', () => {
    // "While TechCrunch's articles imply that…": the paper asked about, against another paper's account of the same trial.
    const list = [
      p('verge', 0.85),
      p('fortune', 0.78),
      p('verge-2', 0.73),
      p('techcrunch', 0.53, true),
      p('techcrunch-2', 0.43, true),
      p('other', 0.2),
    ];
    expect(order(list)).toEqual(['techcrunch', 'techcrunch-2', 'verge', 'fortune', 'verge-2', 'other']);
  });

  it('stay where they were judged when they are beside the point', () => {
    const list = [p('a', 0.98), p('b', 0.9), p('named', 0.1, true), p('c', 0.05)];
    expect(order(list)).toEqual(['a', 'b', 'named', 'c']);
  });

  it('change nothing where nobody judged the passages, none is of the named source, or all are', () => {
    expect(order([p('a', undefined), p('named', undefined, true)])).toEqual(['a', 'named']);
    expect(order([p('a', 0.9), p('b', 0.8)])).toEqual(['a', 'b']);
    expect(order([p('x', 0.9, true), p('y', 0.85, true)])).toEqual(['x', 'y']);
    // Scores on another scale than 0 to 1 cannot be compared by a distance on it.
    expect(order([p('a', 7.2), p('named', 6.9, true)])).toEqual(['a', 'named']);
    expect(order([])).toEqual([]);
  });
});
