import { describe, expect, it } from 'vitest';
import { topHeadings } from '../src/search/indexer.ts';

describe('the main sections of a page', () => {
  it('lists the top-level headings in order, as plain words', () => {
    const body = [
      '## 개요',
      '본문 [@seg_1].',
      '### 세부 항목',
      '내용',
      '## **신고** 절차',
      '## [[당직근무|당직]] 편성',
      '#### 더 깊은 제목',
    ].join('\n');
    expect(topHeadings(body)).toEqual(['개요', '신고 절차', '당직 편성']);
  });

  it('is empty for a page without sections', () => {
    expect(topHeadings('한 문단뿐인 글.')).toEqual([]);
  });
});
