/**
 * What a model writes of its passages by the numbers they were shown under, which mean nothing to a reader: a label
 * without its brackets is a citation, and a citation that stands as a word gets the name of its source (compile/markup.ts).
 */
import { describe, expect, it } from 'vitest';
import { citationAsWord, namingCited, resolveIn } from '../src/compile/markup.ts';

const ev = [
  { id: 'seg_a', text: '당직은 하루를 단위로 한다.' },
  { id: 'seg_b', text: '교대는 08시에 한다.' },
  { id: 'seg_c', text: 'Backups are kept in S3 for a year.' },
];

describe('a label written without its brackets', () => {
  it('is a citation, in round brackets and as a word', () => {
    expect(resolveIn('조직도(S2)와 연락망(S1)은 기준일이 다르다.', ev).text).toBe(
      '조직도[@seg_b]와 연락망[@seg_a]은 기준일이 다르다.',
    );
    expect(resolveIn('S1은 단위를 정하고, S2는 시각을 정한다[S1][S2].', ev).text).toBe(
      '[@seg_a]은 단위를 정하고, [@seg_b]는 시각을 정한다[@seg_a][@seg_b].',
    );
    expect(resolveIn('S1 sets the unit, while S2 sets the hour [S2].', ev).text).toBe(
      '[@seg_a] sets the unit, while [@seg_b] sets the hour [@seg_b].',
    );
  });

  it('is what the source calls something where the source has that name, and nothing where no passage has the number', () => {
    expect(resolveIn('S3 keeps the backups for a year [S3].', ev).text).toBe(
      'S3 keeps the backups for a year [@seg_c].',
    );
    expect(resolveIn('S2(2020년 답변)는 시각을 정한다.', ev).text).toBe('2020년 답변은[@seg_b] 시각을 정한다.');
    expect(resolveIn('L1: 단위를 정한다[S1].\n- L2: 시각을 정한다[S2].', ev).text).toBe(
      '단위를 정한다[@seg_a].\n- 시각을 정한다[@seg_b].',
    );
    expect(resolveIn('S20은 새 모델이다[S1].', ev).text).toBe('S20은 새 모델이다[@seg_a].');
    expect(resolveIn('| S1 | 단위 [S1] |', ev).text).toBe('| S1 | 단위 [@seg_a] |');
  });

  it('goes with its sentence where the sentence is about the passages themselves', () => {
    expect(resolveIn('원문의 S1, S2 조각은 표이다. 교대는 08시에 한다[S2].', ev)).toMatchObject({
      text: '교대는 08시에 한다[@seg_b].',
      dropped: 1,
    });
  });
});

describe('a citation that stands as a word', () => {
  const names: Record<string, string> = { a: '「당직 지침」', b: '「교대 기준」', e: '“Shift handbook”' };
  const nameOf = (id: string) => names[id] ?? null;

  it('has the name of its source before it, and the particle that goes with the name', () => {
    expect(namingCited('- [@a]는 단위를 정하고, [@b]는 시각을 정한다.', nameOf)).toBe(
      '- 「당직 지침」[@a]은 단위를 정하고, 「교대 기준」[@b]은 시각을 정한다.',
    );
    expect(namingCited('[@e] sets the hour.', nameOf)).toBe('“Shift handbook”[@e] sets the hour.');
    expect(namingCited('The shift begins at 8, according to [@e].', nameOf)).toBe(
      'The shift begins at 8, according to “Shift handbook”[@e].',
    );
    expect(citationAsWord('「당직 지침」[@a]은 단위를 정한다.')).toBe(false);
  });

  it('leaves a line whose citations are marks, and takes out what no name can be given to', () => {
    const line = '교대는 08시에 한다[@b]. 자료[@a]에 따르면 하루가 단위이다.';
    expect(namingCited(line, nameOf)).toBe(line);
    // A source that is not shown has no name to give; and two passages of one source are told apart by nothing.
    expect(namingCited('[@x]은 단위를 정한다. 교대는 08시에 한다[@b].', nameOf)).toBe('교대는 08시에 한다[@b].');
    expect(namingCited('[@a]은 단위를, [@c]는 시각을 정한다.', () => '「당직 지침」')).toBeNull();
  });
});
