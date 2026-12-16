import { describe, expect, it } from 'vitest';
import { alignSegments, type NewSegment, type OldSegment } from '../src/segment/align.ts';
import { normForHash } from '../src/util/text.ts';

const old = (id: string, key: string, text: string): OldSegment => ({
  id,
  key,
  kind: 'article',
  norm_hash: normForHash(text),
  text,
});
const next = (ordinal: number, key: string, text: string): NewSegment => ({
  ordinal,
  key,
  kind: 'article',
  norm_hash: normForHash(text),
  text,
});

const purpose = '제1조(목적) 이 규정은 공유 전동킥보드 견인 비용의 정산에 필요한 사항을 규정함을 목적으로 한다.';
const report =
  '제6조(정산절차) 각 구청장은 다음연도 견인 비용 정산 대상 운영사를 매년 9월 31일까지 가람시장에게 보고하여야 한다.';
const review =
  '제9조(재검토기한) 가람시장은 이 규정에 대하여 매 3년이 되는 시점마다 그 타당성을 검토하여 개선 등의 조치를 하여야 한다.';

describe('alignSegments', () => {
  it('keeps unchanged clauses, links amended ones, reports new and removed ones', () => {
    const before = [old('a', '1', purpose), old('b', '6', report), old('c', '9', review)];
    const after = [
      next(0, '1', purpose),
      next(1, '6', report.replace('9월 31일', '9월 30일')),
      next(2, '7', '제7조(비용의 지급) 견인 비용은 예산의 범위에서 매월 말일에 지급한다.'),
    ];
    const r = alignSegments(before, after);
    expect(r.matches[0]).toMatchObject({ change: 'same', prev: 'a' });
    expect(r.matches[1]).toMatchObject({ change: 'modified', prev: 'b' });
    expect(r.matches[2]).toMatchObject({ change: 'added' });
    expect(r.removed).toEqual(['c']);
  });

  it('follows a clause whose number moved after an insertion', () => {
    const before = [old('a', '1', purpose), old('c', '9', review)];
    const after = [next(0, '1', purpose), next(1, '10', review.replace('제9조', '제10조'))];
    const r = alignSegments(before, after);
    expect(r.matches[1]).toMatchObject({ change: 'modified', prev: 'c', renumbered: true });
    expect(r.removed).toEqual([]);
  });

  it('does not link unrelated clauses that merely share a number', () => {
    const before = [old('b', '6', report)];
    const after = [next(0, '6', '제6조(기기의 보관) 견인한 기기는 잠금장치가 된 보관소에 두고 보관책임자를 지정한다.')];
    const r = alignSegments(before, after);
    expect(r.matches[0]!.change).toBe('added');
    expect(r.removed).toEqual(['b']);
  });
});
