import { describe, expect, it } from 'vitest';
import { placeOf } from '../src/compile/write/place.ts';

describe('where a line stands on its page', () => {
  const page = `## 배상

우산을 잃어버리면 배상한다[@seg_a].

### 접수대 직원

- 주의를 다한 경우[@seg_a]

| 금액 | 배상 |
|---|---|
| 5천원 미만 | 없음 [@seg_a] |

- **주의를 게을리한 경우**[@seg_a]

| 금액 | 배상 |
|---|---|
| 5천원 미만 | 반액 [@seg_a] |

## 신청

신청 기한은 다음과 같다:

- 본관: 3일[@seg_a]
  - 휴관일은 빼고 센다[@seg_a]
- 별관: 5일[@seg_a]

서면으로 신청한다[@seg_a].`.split('\n');
  const at = (text: string, nth = 0) => {
    const found = page.flatMap((l, i) => (l.includes(text) ? [i] : []));
    return placeOf(page, found[nth]!);
  };

  it('is, for a row, the line over its table and the names of its columns', () => {
    expect(at('5천원 미만', 0)).toEqual({
      under: ['배상', '접수대 직원', '주의를 다한 경우'],
      columns: ['금액', '배상'],
    });
    expect(at('5천원 미만', 1).under).toEqual(['배상', '접수대 직원', '주의를 게을리한 경우']);
  });

  it('is, for an item, the items it is under and the line that opens the list', () => {
    expect(at('별관').under).toEqual(['신청', '신청 기한은 다음과 같다:']);
    expect(at('휴관일').under).toEqual(['신청', '신청 기한은 다음과 같다:', '본관: 3일']);
  });

  it('is, for a sentence, its headings alone, and nothing where there is none', () => {
    expect(at('서면으로')).toEqual({ under: ['신청'], columns: [] });
    expect(placeOf(['우산은 접수대에 맡긴다[@seg_a].'], 0)).toEqual({ under: [], columns: [] });
  });
});
