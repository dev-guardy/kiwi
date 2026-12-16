/**
 * Passages that repeat what a clause of another document said before it was amended
 * (compile/restated.ts): the pure part, how such a passage is told.
 */
import { describe, expect, it } from 'vitest';
import { type AmendedClause, outdatedRestatements, quantities, restates } from '../src/compile/restated.ts';

const clause: AmendedClause = {
  document_id: 'doc_city',
  title: '가람시 공유 전동킥보드 주차 관리 규정',
  now: {
    id: 'seg_5_now',
    label: '제5조',
    text: '제5조(견인 유예시간) ① 시장은 운영사에 알린 때부터 35분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.',
  },
  taken: [{ quantity: '50분', version_id: 'ver_2', date: '2026-09-01', rule_no: '제117호' }],
  brought: ['35분'],
};

describe('quantities', () => {
  it('are numbers with their unit, not clause numbers', () => {
    expect([...quantities('제5조제1항에 따라 50분이 지나면 12,000원을 낸다. 50미터 안쪽, 61%.')]).toEqual([
      '50분',
      '12000원',
      '50미',
      '61%',
    ]);
    expect([...quantities('towed 50 minutes after')]).toEqual(['50m']);
    expect([
      ...quantities('견인 유예시간은 90분으로 한다. <개정 2026. 11. 16.> 2026년 6월 1일부터, 2026-06-30 기준'),
    ]).toEqual(['90분']);
  });
});

describe('a passage repeating an earlier wording', () => {
  it('names the document and states what the amendment took out', () => {
    const bulletin =
      '「가람시 공유 전동킥보드 주차 관리 규정」이 2026년 4월 1일부터 시행되었습니다. 신고가 들어온 기기는 운영사에 알린 뒤 50분이 지나면 견인될 수 있습니다.';
    expect(restates(bulletin, clause)).toEqual(clause.taken);
  });

  it('is not one that speaks of the change, of another quantity, or of another document', () => {
    expect(restates('가람시 공유 전동킥보드 주차 관리 규정의 유예시간을 50분에서 35분으로 줄인다.', clause)).toEqual(
      [],
    );
    expect(
      restates('가람시 공유 전동킥보드 주차 관리 규정에 따라 출입구에서 50미터 안쪽에 주차구역을 둔다.', clause),
    ).toEqual([]);
    expect(restates('동부구 세칙에서는 신고 뒤 50분이 지나면 견인한다.', clause)).toEqual([]);
  });
});

describe('a line that still gives the earlier value', () => {
  const repeating = [{ passage: 'seg_news', clause: 'seg_5_now', taken: ['50분'], brought: ['35분'] }];
  const none = () => false;

  it('is taken out, and the clause as it now reads is shown in its place once', () => {
    const lines = [
      '## 견인',
      '횡단보도에는 세울 수 없다[@seg_3].',
      '신고된 기기는 알린 뒤 50분이 지나면 견인될 수 있다[@seg_news].',
      '50분 안에 옮긴 기기가 많았다[@seg_news].',
      '견인료는 30,000원이다[@seg_news].',
    ];
    const r = outdatedRestatements(lines, repeating, none);
    expect(r.lines).toEqual([
      '## 견인',
      '횡단보도에는 세울 수 없다[@seg_3].',
      '',
      '{{원문:seg_5_now}}',
      '',
      '견인료는 30,000원이다[@seg_news].',
    ]);
    expect(r.taken).toHaveLength(2);
  });

  it('stays when it gives the value in force, cites the clause, or is a person’s', () => {
    const lines = [
      '견인 유예시간은 35분(2026-09-01 개정 전에는 50분)이다[@seg_news].',
      '알린 때부터 35분이 지나면 견인할 수 있다[@seg_5_now]. 소식지는 50분이라고 알렸다[@seg_news].',
      '소식지는 50분이라고 알렸다[@seg_news].',
    ];
    expect(outdatedRestatements(lines, repeating, (l) => l.startsWith('소식지')).lines).toEqual(lines);
  });

  it('in a table waits for the table to end', () => {
    const lines = [
      '| 항목 | 값 |',
      '| --- | --- |',
      '| 유예시간 | 50분[@seg_news] |',
      '| 견인료 | 30,000원[@seg_news] |',
      '',
      '끝.',
    ];
    expect(outdatedRestatements(lines, repeating, none).lines).toEqual([
      '| 항목 | 값 |',
      '| --- | --- |',
      '| 견인료 | 30,000원[@seg_news] |',
      '',
      '{{원문:seg_5_now}}',
      '',
      '',
      '끝.',
    ]);
  });
});
