/**
 * Texts whose parts no heading names: what was said by whom (segment/turns.ts), and questions with their answers
 * (segment/questions.ts), cut into passages that go by the speaker and by what is asked.
 */
import { describe, expect, it } from 'vitest';
import type { Line, ParsedFile } from '../src/parse/types.ts';
import { byQuestions } from '../src/segment/questions.ts';
import { segmentFile } from '../src/segment/segmenter.ts';
import { byTurns } from '../src/segment/turns.ts';

const lines = (...said: string[]): Line[] => said.map((text) => ({ text }));
const named = (of: Line[]) => (byTurns(of) ?? []).flatMap((l) => (l.called ? [l.called] : []));
const STORM =
  '등대는 지난해 겨울 폭풍에 유리 두 장이 깨졌고 임시로 덧댄 판은 불빛을 절반이나 가린다. 유리는 바다 건너 공장에서 석 달에 한 번 들어온다. 이번 배를 놓치면 가을까지 기다려야 하고, 그동안 배들은 북쪽 여울을 피해 멀리 돌아야 한다. 그러니 이번 달 안에 값을 치르고 자리를 잡아 두자는 것이 등대과의 생각이다. 비용은 지난해 남은 돈으로 충분하다. 공사에는 사흘이 걸리고 그동안은 배 위에 등을 달아 자리를 알린다. 등을 다는 배는 항만과에서 빌린다.';
const COST =
  '값은 유리 두 장에 배로 실어 오는 삯을 더한 것이다. 다른 공장은 값이 눅지만 두께가 고르지 않아 불빛이 흔들린다는 말을 들었다. 재작년에 바꾼 창도 같은 공장의 것이고 지금까지 금 하나 가지 않았다. 덧댄 판은 떼어 창고에 두었다가 다음 폭풍에 다시 쓴다. 일은 등대지기 둘과 목수 한 사람이 맡고 다른 사람은 부르지 않는다. 끝나면 장부에 날짜와 쓴 돈을 적어 의회에 낸다.';
const LONG = `${STORM} ${COST}`;

describe('what was said, by whom', () => {
  it('is told from the parts of a book, whose volumes number them again', () => {
    const book = ['I', 'II'].flatMap((volume) =>
      ['I', 'II', 'III', 'IV'].flatMap((n) => [`CHAPTER ${n}: Of the lamps`, `${LONG} (${volume} ${n})`]),
    );
    expect(byTurns(lines(...book))).toBeUndefined();
  });

  it('is nobody whose name is initials: a ruling breaks its lines before the reports it cites', () => {
    const say = 'The Court often treated what a harbour board found as binding. So it held in Lamps v. Buoy, 338';
    const ruling = Array.from({ length: 12 }, (_, i) => [
      { text: say, full: true },
      { text: `${i % 3 ? 'U. S.' : 'F. C. C.'} 6${i}2, 644, and has not said otherwise since.` },
    ]).flat();
    expect(byTurns(ruling)).toBeUndefined();
  });

  it('opens a passage for a long turn and keeps short ones together, by their names', () => {
    const minutes = lines(
      '제12회 가람항 운영회의',
      '○의장 가온별 자리를 정돈하겠습니다.',
      `○한누리 의원 ${LONG}`,
      '○의장 가온별 등대과장 답변해 주십시오.',
      `○등대과장 나래솔 ${LONG}`,
      '○한누리 의원 배는 언제 빌리고 등은 누가 답니까? 지난번에는 등을 달 사람이 없어 이틀을 더 기다렸다고 들었습니다.',
      '○등대과장 나래솔 다음 주에 빌리고 등은 항만과 사람 둘이 와서 답니다. 배를 내어 주는 날에 맞추어 부르기로 했습니다.',
      '○한누리 의원 알겠습니다.',
      '○의장 가온별 더 물으실 분 있습니까? 없으면 마치겠습니다.',
    );
    const names = named(minutes);
    expect(names[0]).toBe('한누리 의원');
    expect(names).toContain('등대과장 나래솔');
    expect(names.some((n) => n.includes(' · '))).toBe(true);
    const { segments } = segmentFile({ format: 'pdf', lines: minutes, warnings: [] } as unknown as ParsedFile);
    const answer = segments.find((s) => s.text.includes('○등대과장 나래솔 등대는'))!;
    expect(answer.label ?? answer.path.at(-1)).toContain('등대과장 나래솔');
  });

  it('is told in capitals and with a colon as well, and by the hour beside a name', () => {
    const say = 'The glass was broken in the winter storm and the ship brings more only in the spring.';
    const court = lines(
      ...Array.from({ length: 5 }, () => [`MR. LAMPS: ${say}`, `THE CHAIR: ${say}`]).flat(),
      `MS. HARBOUR: ${say}`,
    );
    expect(byTurns(court)).toBeUndefined();
    // A warning that comes round with a note is no talk; one that asks and one that answers are.
    const heard = court.map((l, i) => (i % 4 ? l : { text: l.text.replace(/\.$/, ', did it not?') }));
    expect(named(heard)[0]).toContain('MR. LAMPS');
    const chat = lines(
      ...Array.from({ length: 5 }, (_, i) => [
        `[가온별] [오후 2:1${i}] 등대 유리는 어떻게 되었나요?`,
        `[한누리] [오후 2:1${i}] 다음 주에 들어온다고 합니다.`,
      ]).flat(),
    );
    expect(named(chat)[0]).toContain('가온별');
  });

  it('is an interview of two, who speak one after the other from beginning to end', () => {
    const talk = lines(
      ...Array.from({ length: 5 }, (_, i) => [
        `사회자: 등대에서 지낸 ${i + 1}년째는 어땠나요?`,
        `나래솔: ${LONG}`,
      ]).flat(),
    );
    expect(named(talk)).toEqual(Array(5).fill('나래솔'));
    // Marked as questions and answers, they go by what is asked.
    const asked = lines(
      ...Array.from({ length: 5 }, (_, i) => [`질문: 등대의 ${i + 1}층에는 무엇이 있나요?`, `답변: ${LONG}`]).flat(),
    );
    expect(byTurns(asked)).toBeUndefined();
  });

  it('is not the labels of a form, which come round in one order, nor the notes of a report', () => {
    const form = lines(
      ...Array.from({ length: 6 }, (_, i) => [
        `성명: 가온별은 ${i}반이다.`,
        `소속: 등대과에서 일한다.`,
        `비고: 야간에 근무한다.`,
      ]).flat(),
    );
    expect(byTurns(form)).toBeUndefined();
    const report = lines(
      ...Array.from({ length: 8 }, (_, i) => [LONG, `자료: 항만 통계를 정리한 것이다.`, `주: ${i}월은 뺐다.`]).flat(),
    );
    expect(byTurns(report)).toBeUndefined();
  });

  it('takes the business printed between two rules for what stands over the turns after it', () => {
    const rule = '─'.repeat(20);
    const item = (n: number, what: string) => [
      rule,
      `${n}. ${what}`,
      '(14시 05분)',
      rule,
      `○의장 가온별 ${n}번 안건을 올립니다.`,
      `○한누리 의원 ${LONG}`,
      '○의장 가온별 이의 있으십니까? 없으므로 가결되었음을 알립니다.',
    ];
    const minutes = lines(
      ...item(1, '등대 유리 구입의 건'),
      ...item(2, '당번표 변경의 건'),
      ...item(3, '항만 요금의 건'),
    );
    const names = named(minutes);
    for (const n of ['1. 등대 유리 구입의 건', '2. 당번표 변경의 건', '3. 항만 요금의 건']) expect(names).toContain(n);
    expect((byTurns(minutes) ?? []).some((l) => l.text === rule)).toBe(false);
  });
});

describe('questions and their answers', () => {
  const guide = lines(
    '등대 견학 안내',
    'Q1. 누가 볼 수 있나요?',
    'A. 여섯 살이 넘으면 누구나 볼 수 있다.',
    'Q2. 등대에 올라가던 도중에 비가 오기 시작했습니다. 이미 표를 샀고 일행 가운데 아이가 셋입니다. 안내하는 분은 자리를 비웠고 문은 열려 있으며 계단에는 불이 켜져 있습니다. 다른 분들은 벌써 올라갔습니다. 그대로 올라가도 되나요?',
    'A. 비가 오면 올라가지 않는다.',
    'Q3. 표는 어디서',
    '사나요?',
    'A. 항만 창구에서 산다.',
  );

  it('open a passage each, by what is asked: the sentence that asks, where a story comes first', () => {
    expect(byQuestions(guide).flatMap((l) => ('called' in l && l.called ? [l.called] : []))).toEqual([
      'Q1. 누가 볼 수 있나요?',
      'Q2. 그대로 올라가도 되나요?',
      'Q3. 표는 어디서 사나요?',
    ]);
  });

  it('are left as they are under headings of their own, and where there are only two', () => {
    const headed = guide.flatMap((l) =>
      /^Q/.test(l.text) ? [{ text: `물음 ${l.text.slice(1, 2)}`, heading: 2 }, l] : [l],
    );
    expect(byQuestions(headed)).toBe(headed);
    const two = guide.slice(0, 5);
    expect(byQuestions(two)).toBe(two);
  });
});
