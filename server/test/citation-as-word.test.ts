import { describe, expect, it } from 'vitest';
import { citationAsWord } from '../src/compile/markup.ts';

describe('a citation standing where a word of the sentence should be', () => {
  it.each([
    'Both sources discuss product design, but they differ in emphasis. [@seg_a1] focuses on process, while [@seg_b2] emphasizes decisions.',
    '[@seg_a1] states that Meta has been designated as a gatekeeper under the DMA.',
    '- [@seg_a1] describes LeCun as "a French computer scientist".',
    'According to [@seg_a1], the limit is thirty days.',
    'The limit is thirty days, as [@seg_a1] notes.',
    'Source [@seg_a1] describes TOM as the host, while source [@seg_b2] lists the programmes.',
    '한국은행의 기준금리와 관련하여, [@seg_a1]은 대다수 위원이 현 수준 유지를 전망했다고 밝힌다.',
    '- [@seg_a1]에 따르면 고지의무는 계약의 부수적 의무이다.',
    '각 별표의 제목과 면수는 [@seg_a1]에 표로 정리되어 있다.[@seg_a1]',
    '[@seg_a1][@seg_b2] agree on the date.',
    "- [@seg_a1]의 그림에는 '다양한 유형의 보고서 지원'이라는 문구가 있다.",
    '기준금리 운용 방향에 대해 [@seg_a1]은 긴축기조를 지속할 것이라고 밝혔다.',
    '(위키 정리: [@seg_a1]과 [@seg_b2]의 내용을 종합함)',
  ])('finds it in: %s', (line) => {
    expect(citationAsWord(line)).toBe(true);
  });

  it.each([
    'Product design is a multidisciplinary process.[@seg_a1] It is a process and not a discipline.[@seg_b2]',
    'The limit is thirty days[@seg_a1], and a second request extends it by ten.[@seg_b2]',
    'The limit is thirty days [@seg_a1] and a second request extends it by ten [@seg_b2].',
    '- Thirty days for the first request.[@seg_a1]',
    '| Kind of leave | Days[@seg_a1] |',
    '| [@seg_a1] | thirty days |',
    '특별휴가는 30일 이내로 한다.[@seg_a1] 다만 한 차례 연장할 수 있다.[@seg_b2]',
    '휴가 일수는 30일이다[@seg_a1].',
    'TechCrunch reported on 21 December 2023 that product design is a process.[@seg_a1]',
    '## Differences between sources',
    'In March the firm cut its target.[@seg_a1] As the report notes, the cut follows weaker orders.[@seg_b2]',
    // A citation straight after a word marks that word, and the particle is the word's: read whole without the mark.
    '내시경 점막하박리술은 대장[@seg_a1]과 위[@seg_b2]에서 각각 다른 적응증으로 사용된다.',
    '금융투자협회의 2019년 하반기 증시 대전망 자료[@seg_a1]에 따르면, 세 쟁점에 이견이 있다.',
    '방사선 검사로는 일반 촬영[@seg_a1]과 특수 촬영을 한다.[@seg_b2]',
    '이 법(제3조)[@seg_a1]에 따르면 신고는 30일 안에 한다.',
  ])('does not find it in: %s', (line) => {
    expect(citationAsWord(line)).toBe(false);
  });
});
