/**
 * What an assistant's search does around the search itself: a question read as the searches it
 * takes (search/plan.ts), lists and sources taken in turn (search/turns.ts), whose a passage's source
 * is (search/indexer.ts), and what an amendment did to a passage (segment/amended.ts). No model and no
 * database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Breaker } from '../src/search/breaker.ts';
import { sourceLine } from '../src/search/indexer.ts';
import { planSearches } from '../src/search/plan.ts';
import { firstsThenBy, inTurn, inTurnByStrength, placesInTurn, sourcesInTurn } from '../src/search/turns.ts';
import { amendedNote, sentenceDiff } from '../src/segment/amended.ts';

describe('a question as the searches it takes', () => {
  it('is searched as it stands when no model is configured to read it, and when it is a name or a few words', async () => {
    expect(await planSearches('  북부 창고의   상자 수와 남부 창고의 보고 기한은 각각 무엇인가?  ')).toEqual([
      '북부 창고의 상자 수와 남부 창고의 보고 기한은 각각 무엇인가?',
    ]);
    expect(await planSearches('당직근무 예규')).toEqual(['당직근무 예규']);
  });

  it('takes several lists in turn, each passage once, up to the number asked for', () => {
    const lists = [['a1', 'a2', 'a3'], ['b1', 'a1', 'b2'], ['c1']];
    expect(inTurn(lists, (x) => x, 10)).toEqual(['a1', 'b1', 'c1', 'a2', 'a3', 'b2']);
    expect(inTurn(lists, (x) => x, 4)).toEqual(['a1', 'b1', 'c1', 'a2']);
    expect(inTurn([['only', 'one']], (x) => x, 5)).toEqual(['only', 'one']);
    expect(inTurn([], (x: string) => x, 5)).toEqual([]);
  });
});

describe('lists taking turns by what each holds well', () => {
  const r = (id: string, relevance?: number) => ({ id, relevance });
  const take = (lists: Array<Array<{ id: string; relevance?: number }>>, limit = 20) =>
    inTurnByStrength(
      lists,
      (x) => x.id,
      limit,
      (x) => x.relevance,
    ).map((x) => x.id);

  it('gives what one search found badly after what the others found well', () => {
    // The first search found one passage worth reading and then a passage beside the point; the third found three good ones.
    const lists = [
      [r('a1', 0.13), r('a2', 0.026), r('a3', 0.02)],
      [r('b1', 0.98), r('b2', 0.3)],
      [r('c1', 0.84), r('c2', 0.76), r('c3', 0.71)],
    ];
    expect(take(lists)).toEqual(['a1', 'b1', 'c1', 'b2', 'c2', 'c3', 'a2', 'a3']);
    // Strictly in turn, the second of the first search came fourth.
    expect(inTurn(lists, (x) => x.id, 20).map((x) => x.id)).toEqual(['a1', 'b1', 'c1', 'a2', 'b2', 'c2', 'a3', 'c3']);
  });

  it('gives each search its best, however it was judged, and judges each list against its own best', () => {
    // A vague search whose passages were all judged low keeps them: they are what it found best.
    const lists = [
      [r('a1', 0.16), r('a2', 0.11), r('a3', 0.06)],
      [r('b1', 0.59), r('b2', 0.077), r('b3', 0.005)],
    ];
    expect(take(lists)).toEqual(['a1', 'b1', 'a2', 'a3', 'b2', 'b3']);
    // A search that found nothing of use still gives its first.
    expect(
      take([
        [r('a1', 0.9), r('a2', 0.8)],
        [r('b1', 0.01), r('b2', 0.009)],
      ]),
    ).toEqual(['a1', 'b1', 'a2', 'b2']);
  });

  it('keeps the turn of what nobody judged, and takes lists nobody judged, or judged on another scale, in turn', () => {
    expect(
      take([
        [r('a1', 0.9), r('lead'), r('a2', 0.01)],
        [r('b1', 0.8), r('b2', 0.7)],
      ]),
    ).toEqual(['a1', 'b1', 'lead', 'b2', 'a2']);
    expect(take([[r('a1'), r('a2')], [r('b1')]])).toEqual(['a1', 'b1', 'a2']);
    expect(take([[r('a1', 7.5), r('a2', -2)], [r('b1', 3)]])).toEqual(['a1', 'b1', 'a2']);
  });

  it('takes each item once, up to the number asked for', () => {
    const lists = [
      [r('x', 0.9), r('a2', 0.01)],
      [r('b1', 0.8), r('x', 0.85)],
    ];
    expect(take(lists)).toEqual(['x', 'b1', 'a2']);
    expect(take(lists, 2)).toEqual(['x', 'b1']);
    expect(take([])).toEqual([]);
  });
});

describe('the passages of a question searched as several things, in the order of the whole question', () => {
  it('keep the best of each search at the head and put every other passage by what it makes of the whole', () => {
    // Two things asked: b2 answers both and was second for one search; a2 answers the first alone.
    const lists = [
      ['a1', 'a2', 'b2'],
      ['b1', 'b2', 'a3'],
    ];
    const turns = inTurn(lists, (x) => x, 10);
    expect(turns).toEqual(['a1', 'b1', 'a2', 'b2', 'a3']);
    const whole: Record<string, number> = { a2: 0.31, b2: 0.94, a3: 0.12 };
    expect(
      firstsThenBy(
        lists,
        turns,
        (x) => x,
        (x) => whole[x],
      ),
    ).toEqual(['a1', 'b1', 'b2', 'a2', 'a3']);
  });

  it('leave a passage nobody judged after those that were, in the order it had', () => {
    const lists = [['a1', 'a2', 'a3'], ['b1']];
    const turns = inTurn(lists, (x) => x, 10);
    expect(
      firstsThenBy(
        lists,
        turns,
        (x) => x,
        (x) => (x === 'a3' ? 0.5 : undefined),
      ),
    ).toEqual(['a1', 'b1', 'a3', 'a2']);
    // With no judgment at all, the turns stand.
    expect(
      firstsThenBy(
        lists,
        turns,
        (x) => x,
        () => undefined,
      ),
    ).toEqual(turns);
  });
});

describe('sources taking turns', () => {
  it('gives the best passage of each source, then the second of each, the sources in the order of their best', () => {
    const p = (id: string, of: string) => ({ id, of });
    // Best first: three passages of one firm's report, then another firm's, the first firm's page, a third firm's.
    const list = [
      p('a1', 'firm-a'),
      p('a2', 'firm-a'),
      p('a3', 'firm-a'),
      p('b1', 'firm-b'),
      p('a4', 'firm-a'),
      p('c1', 'firm-c'),
      p('b2', 'firm-b'),
    ];
    expect(
      sourcesInTurn(
        list,
        (x) => x.of,
        (x) => x.id,
      ).map((x) => x.id),
    ).toEqual(['a1', 'b1', 'c1', 'a2', 'b2', 'a3', 'a4']);
    expect(
      sourcesInTurn(
        [],
        (x: { of: string; id: string }) => x.of,
        (x) => x.id,
      ),
    ).toEqual([]);
    // One source: as it came.
    expect(
      sourcesInTurn(
        list.filter((x) => x.of === 'firm-a'),
        (x) => x.of,
        (x) => x.id,
      ).map((x) => x.id),
    ).toEqual(['a1', 'a2', 'a3', 'a4']);
  });
});

describe('whose a passage is', () => {
  it('names the one issuer and the date, and nobody for a page drawn from several issuers', () => {
    expect(sourceLine(['서린투자리서치'], '2026-05-11')).toBe('서린투자리서치, 2026-05-11');
    expect(sourceLine([' 가람시 ', '가람시'], null)).toBe('가람시');
    expect(sourceLine([], '2026-05')).toBe('2026-05');
    expect(sourceLine(['서린투자리서치', '나인폴드리서치'], '2026-05-11')).toBe('2026-05-11');
    expect(sourceLine([], undefined)).toBe('');
  });
});

describe('what an amendment did to a passage', () => {
  const before =
    '제3조(점검 주기) 시설 점검은 매주 1회 실시한다. 결과는 다음 달 5일까지 보고한다. 점검표는 별지 제1호서식에 따른다.';
  const now =
    '제3조(점검 주기) 시설 점검은 매월 1회 실시한다. 결과는 다음 달 5일까지 보고한다. 동절기에는 2회로 한다. 점검표는 별지 제1호서식에 따른다.';

  it('is the sentences that went and the sentences that came, not the whole passage', () => {
    expect(sentenceDiff(before, now)).toEqual({
      was: ['제3조(점검 주기) 시설 점검은 매주 1회 실시한다.'],
      now: ['제3조(점검 주기) 시설 점검은 매월 1회 실시한다.', '동절기에는 2회로 한다.'],
    });
    // Spacing, punctuation and line breaks are no change.
    expect(sentenceDiff('점검은  매월 1회\n실시한다.', '점검은 매월 1회 실시한다 .')).toEqual({ was: [], now: [] });
    // A long rewrite is cut: the rest is left to the document's history.
    const long = Array.from({ length: 20 }, (_, i) => `새 문장 ${i + 1}은 이렇게 정한다.`).join(' ');
    expect(sentenceDiff('옛 문장은 이렇게 정했다.', long).now.length).toBe(6);
    // An item renumbered because one above it went did not change: only what an item says counts.
    expect(
      sentenceDiff(
        '1. 민원 콜센터를 둔다.\n2. 처리 기간은 7일로 한다.\n3. 결과는 통지한다.',
        '1. 처리 기간은 10일로 한다.\n2. 결과는 통지한다.',
      ),
    ).toEqual({ was: ['1. 민원 콜센터를 둔다.', '2. 처리 기간은 7일로 한다.'], now: ['1. 처리 기간은 10일로 한다.'] });
  });

  it('is said after the passage in words a model reads', () => {
    expect(amendedNote({ since: '2026-05-11', before: '2024-01-02', ...sentenceDiff(before, now) })).toBe(
      '[Amended on 2026-05-11. Before (2024-01-02) it read: 제3조(점검 주기) 시설 점검은 매주 1회 실시한다. Now it reads: 제3조(점검 주기) 시설 점검은 매월 1회 실시한다. 동절기에는 2회로 한다.]',
    );
    expect(amendedNote({ since: null, before: null, was: ['빠진 문장이다.'], now: [] })).toBe(
      '[Amended. Before it read: 빠진 문장이다. What it said before was taken out and nothing put in its place.]',
    );
    // A sentence that was reworded comes with the words that went and the words in their place.
    expect(
      amendedNote({
        since: '2026-05-11',
        before: null,
        was: ['점검은 매주 1회 한다.'],
        now: ['점검은 매월 1회 본부에서 한다.'],
        words: [
          { out: '매주', in: '매월' },
          { out: '', in: '본부에서' },
          { out: '서면으로', in: '' },
        ],
      }),
    ).toBe(
      '[Amended on 2026-05-11. Before it read: 점검은 매주 1회 한다. Now it reads: 점검은 매월 1회 본부에서 한다. Word for word: "매주" became "매월"; "본부에서" was put in; "서면으로" was taken out.]',
    );
    expect(amendedNote({ since: '2026-05-11', before: null, was: [], now: [], added: true })).toBe(
      '[Added by the amendment on 2026-05-11: the edition before had no such passage.]',
    );
  });

  it('of a long table is its words that changed and how it opened, not both of it again', () => {
    const table = (n: number) =>
      Array.from({ length: 40 }, (_, i) => `| 창고 ${i} | 상자 ${i === 7 ? n : i}개 |`).join(' ');
    const note = amendedNote({
      since: '2026-05-11',
      before: null,
      was: [table(70)],
      now: [table(90)],
      words: [{ out: '70개', in: '90개' }],
    });
    expect(note.length).toBeLessThan(420);
    expect(note).toContain('it read: | 창고 0 |');
    expect(note).toContain('"70개" became "90개"');
    expect(note).not.toContain('Now it reads');
    // Rows put in are named by no word that changed: they are said.
    const added = Array.from({ length: 12 }, (_, i) => `| 별관 창고 ${i} | 상자 ${i}개 |`).join(' ');
    expect(
      amendedNote({
        since: null,
        before: null,
        was: [table(70)],
        now: [table(90), added],
        words: [{ out: '70개', in: '90개' }],
      }),
    ).toContain('별관 창고 11');
    // With nothing to say which words changed, both are said.
    expect(amendedNote({ since: null, before: null, was: [table(70)], now: [table(90)] })).toContain('Now it reads');
  });
});

describe('a model server that does not answer', () => {
  // By a clock of its own: a busy machine is late by more than these rests are long.
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  /** What a call comes to when this much time has passed. */
  const passing = async <T>(ms: number, asked: Promise<T>): Promise<T> => {
    await wait(ms);
    return asked;
  };

  it('is left alone after two failures in a row, and asked again when the rest is over', async () => {
    const b = new Breaker(2, 40);
    let calls = 0;
    const down = () => {
      calls++;
      return Promise.reject(new Error('refused'));
    };
    const up = () => {
      calls++;
      return Promise.resolve([1, 2]);
    };
    expect(await b.ask(down, 500)).toBeUndefined();
    expect(b.resting()).toBe(false);
    expect(await b.ask(down, 500)).toBeUndefined();
    expect(b.resting()).toBe(true);
    // While it rests, nothing is asked and nothing is waited for.
    const started = Date.now();
    expect(await b.ask(up, 500)).toBeUndefined();
    expect(Date.now()).toBe(started);
    expect(calls).toBe(2);
    await wait(60);
    expect(await b.ask(up, 500)).toEqual([1, 2]);
    expect(calls).toBe(3);
  });

  it('counts an answer that comes too late as no answer, and an answer in time as the end of its troubles', async () => {
    const b = new Breaker(2, 1000);
    const slow = () => new Promise<string>((r) => setTimeout(() => r('late'), 80));
    expect(await passing(10, b.ask(slow, 10))).toBeUndefined();
    expect(await b.ask(() => Promise.resolve('ok'), 50)).toBe('ok');
    // One failure after a success does not rest it: two in a row do.
    expect(await passing(10, b.ask(slow, 10))).toBeUndefined();
    expect(b.resting()).toBe(false);
  });

  it('is left alone briefly at first, and longer each time it is found still down', async () => {
    const b = new Breaker(2, 400, 30);
    const down = () => Promise.reject(new Error('refused'));
    await b.ask(down, 500);
    await b.ask(down, 500);
    expect(b.resting()).toBe(true);
    await wait(45);
    expect(b.resting()).toBe(false);
    // The first call after a rest finds out: one failure is enough to leave it alone again, for twice as long.
    await b.ask(down, 500);
    expect(b.resting()).toBe(true);
    await wait(45);
    expect(b.resting()).toBe(true);
    await wait(30);
    expect(b.resting()).toBe(false);
    // Back, it is trusted as before: one failure does not rest it, and the next rest is the short one again.
    expect(await b.ask(() => Promise.resolve('ok'), 500)).toBe('ok');
    await b.ask(down, 500);
    expect(b.resting()).toBe(false);
    await b.ask(down, 500);
    expect(b.resting()).toBe(true);
    await wait(45);
    expect(b.resting()).toBe(false);
  });

  it('learns nothing from the failure of a call that was already on its way', async () => {
    const b = new Breaker(2, 400, 30);
    const down = () => Promise.reject(new Error('refused'));
    const slowlyDown = () => new Promise<string>((_, reject) => setTimeout(() => reject(new Error('reset')), 50));
    // Asked while the server still stood; it fails after the rest it was not part of is over.
    const early = b.ask(slowlyDown, 500);
    await b.ask(down, 500);
    await b.ask(down, 500);
    expect(b.resting()).toBe(true);
    await passing(50, early);
    // Had it counted, the server would be resting again, for twice as long.
    expect(b.resting()).toBe(false);
  });

  it('is asked again at once when a call that was on its way answers in time', async () => {
    const b = new Breaker(2, 400, 200);
    const down = () => Promise.reject(new Error('busy'));
    const slowlyUp = () => new Promise<string>((r) => setTimeout(() => r('ok'), 30));
    const early = b.ask(slowlyUp, 500);
    await b.ask(down, 500);
    await b.ask(down, 500);
    expect(b.resting()).toBe(true);
    expect(await passing(30, early)).toBe('ok');
    expect(b.resting()).toBe(false);
  });
});

describe('the passages of places asked for by number (search/turns.ts, placesInTurn)', () => {
  const part = (id: string, said: string, long = 2500) => ({
    id,
    text: `${said} ${'물때와 바람을 적는다. '.repeat(long / 12)}`,
  });
  const annex = ['가 해안등대', '나 안개신호 담당 부서', '다 선착장', '라 기름창고'].map((said, i) =>
    part(`1-${i + 1}`, said),
  );
  const ids = (list: Array<{ id: string }>) => list.map((p) => p.id);

  it('are given in their order where they are short, or where nothing more is asked', () => {
    const short = [part('a', '첫째', 60), part('b', '둘째', 60)];
    expect(ids(placesInTurn([{ named: '등대 규정 별표 1', parts: short }], '등대 규정 별표 1에서 둘째'))).toEqual([
      'a',
      'b',
    ]);
    expect(ids(placesInTurn([{ named: '등대 규정 별표 1', parts: annex }], '등대 규정 별표 1 보여 줘'))).toEqual(
      ids(annex),
    );
  });

  it('of a long one, the part that has what the question says comes first', () => {
    const asked = '등대 규정 별표 1에서 안개신호를 맡은 부서';
    expect(ids(placesInTurn([{ named: '등대 규정 별표 1', parts: annex }], asked))[0]).toBe('1-2');
  });

  it('a long one does not keep out the other place asked about', () => {
    const places = [
      { named: '등대 규정 별표 1', parts: annex },
      { named: '부두 규정 별표 20', parts: [part('20', '구분번호', 300)] },
    ];
    expect(ids(placesInTurn(places, '등대 규정 별표 1과 부두 규정 별표 20')).slice(0, 2)).toEqual(['1-1', '20']);
  });
});
