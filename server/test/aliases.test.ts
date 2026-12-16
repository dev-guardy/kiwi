/**
 * The other names a page answers to (compile/aliases.ts): only those a passage ties to the
 * subject, each with that passage.
 */
import { describe, expect, it } from 'vitest';
import { definedBeside, rowLabels, tiedNames } from '../src/compile/aliases.ts';

const p = (id: string, text: string) => ({ id, text });

describe('names a passage defines beside the subject', () => {
  it('takes an abbreviation in brackets after the name, however the name is spaced', () => {
    const found = definedBeside(
      ['영상정보처리기기'],
      [p('seg_a', '⑤ 동부구청장은 민원실의 안전을 위하여 영상정보 처리기기(CCTV)를 설치할 수 있다.')],
    );
    expect(found).toEqual([{ name: 'CCTV', segment_id: 'seg_a' }]);
    expect(definedBeside(['RoveDock Drive'], [p('seg_b', 'The RoveDock Drive (RDD) runs on 24 V.')])).toEqual([
      { name: 'RDD', segment_id: 'seg_b' },
    ]);
  });

  it('takes an abbreviation written before the bracketed name', () => {
    expect(definedBeside(['영상정보처리기기'], [p('seg_c', '청사에는 CCTV(영상정보처리기기)를 둔다.')])).toEqual([
      { name: 'CCTV', segment_id: 'seg_c' },
    ]);
  });

  it('takes nothing from a bracket that explains, from the end of a longer word, or from a unit', () => {
    const passages = [
      p('seg_d', '영상정보처리기기(공원에 설치된 경우는 제외한다)의 안내판'),
      p('seg_e', '고정형영상정보처리기기(FCD)를 둔다.'),
      p('seg_f', '| 목표주가(KRW) | 48,000 |\n목표주가는 KRW 48,000이다.'),
    ];
    expect(definedBeside(['영상정보처리기기', '목표주가'], passages)).toEqual([]);
  });

  it('does not give the page its own name again', () => {
    expect(definedBeside(['RDD', 'RoveDock Drive'], [p('seg_g', 'RoveDock Drive (RDD)')])).toEqual([]);
  });
});

describe('names the writer proposes', () => {
  it('stand only where a passage writes them together with the subject', () => {
    const passages = [
      p('seg_h', '청사에는 CCTV 등 영상정보처리기기를 둔다.'),
      p('seg_i', '민원실에는 CCTV, 녹취전화기 등을 갖춘다.'),
    ];
    expect(tiedNames(['CCTV', '녹취전화기'], ['영상정보처리기기'], passages)).toEqual([
      { name: 'CCTV', segment_id: 'seg_h' },
    ]);
  });
});

describe('what is not a name', () => {
  it('a label under a chart, a model code, or the last word of a longer name', () => {
    const chart = [p('seg_j', 'Capacity 성장률 (우측) 퀼론 QMX (RHS)\n자료: 추정')];
    expect(definedBeside(['QMX'], chart)).toEqual([]);
    expect(definedBeside(['RoveDock'], [p('seg_k', '그림 속 글자:\nROVEDOCK (RD-117) 충전 제품')])).toEqual([]);
    expect(definedBeside(['RDD'], [p('seg_l', 'RD, DOCKLINE, ROVEDOCK DRIVE(RDD) 등 실제 충전 제품')])).toEqual([]);
  });

  it('but a label line counts when the passages use the abbreviation on its own', () => {
    const passages = [p('seg_m', '장기 공급 계약 (LTA)\n고객사'), p('seg_n', '고객과의 LTA 체결이 늘었다.')];
    expect(definedBeside(['장기 공급 계약'], passages)).toEqual([{ name: 'LTA', segment_id: 'seg_m' }]);
  });
});

describe('what the page sets out as one of several', () => {
  it('is the label of a row of a table of two rows or more, however it is marked up', () => {
    const body = [
      '## 근무시간',
      '',
      '| 구분 | 근무시간 |',
      '|------|----------|',
      '| 일직 | 토요일과 공휴일[@seg_a] |',
      '| **숙직** | 다음 날까지[@seg_a] |',
      '',
      '| 항목 | 값 |',
      '| --- | --- |',
      '| 당직 근무시간 | 제3조[@seg_b] |',
    ].join('\n');
    expect([...rowLabels(body)].sort()).toEqual(['숙직', '일직']);
  });
});
