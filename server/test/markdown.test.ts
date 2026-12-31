import { describe, expect, it } from 'vitest';
import { parseMarkdown } from '../src/parse/markdown.ts';

const read = (text: string) => parseMarkdown(Buffer.from(text));
const lines = async (text: string) => (await read(text)).lines.map((l) => l.text);

describe('Markdown', () => {
  it('reads what is said and not the marks it is typed with', async () => {
    expect(
      await lines(
        [
          '**①** 연차는 `15일`이고 ***반드시*** _먼저_ 알린다\\.',
          '**국가(정부)**는 **"인용"**이라고 쓴다.',
          '묶음 2*3*4는 24, 기간은 3~5일 또는 7~9일, file_name_v2',
          '`**그대로**` &amp; 5 < 6',
        ].join('\n'),
      ),
    ).toEqual([
      '① 연차는 15일이고 반드시 먼저 알린다.',
      '국가(정부)는 "인용"이라고 쓴다.',
      '묶음 2*3*4는 24, 기간은 3~5일 또는 7~9일, file_name_v2',
      '**그대로** & 5 < 6',
    ]);
  });

  it('reads tables, typed or in HTML', async () => {
    const r = await read(
      [
        '표는 다음과 같다.',
        '',
        '| 구분 | 일비 |',
        '|---|---:|',
        '| 가람 \\| 섬 | **20,000** |',
        '',
        '<table><tr><th>구분</th><th>금액</th></tr><tr><td rowspan=2>출장</td><td>10</td></tr><tr><td>20</td></tr></table>',
      ].join('\n'),
    );
    expect(r.lines.filter((l) => l.table).map((l) => l.text)).toEqual([
      '| 구분 | 일비 |',
      '| 가람 / 섬 | 20,000 |',
      '| 구분 | 금액 |',
      '| 출장 | 10 |',
      '| 출장 | 20 |',
    ]);
  });

  it('keeps the number of an item, and what is set in under it', async () => {
    expect(await lines('3. 셋째\n4. 넷째\n    가. 안쪽\n        1) 더 안쪽\n2) 둘째\n\n- [ ] 할 일\n* 점')).toEqual([
      '3. 셋째',
      '4. 넷째',
      '가. 안쪽',
      '1) 더 안쪽',
      '2) 둘째',
      '- [ ] 할 일',
      '- 점',
    ]);
  });

  it('ends a line where its writer did, and joins one an editor broke at its margin', async () => {
    expect(
      await lines(
        [
          '담당: 가람',
          '연락: 내선 12',
          '',
          '이 문장은 편집기의 폭 때문에 여기에서 잘린 긴 문장으로서 다음 줄까지 이어지는',
          '내용이므로 한 문장으로 읽혀야 한다.',
        ].join('\n'),
      ),
    ).toEqual([
      '담당: 가람',
      '연락: 내선 12',
      '이 문장은 편집기의 폭 때문에 여기에서 잘린 긴 문장으로서 다음 줄까지 이어지는 내용이므로 한 문장으로 읽혀야 한다.',
    ]);
  });

  it('reads the fields above the text, and takes the title from them', async () => {
    const r = await read(
      [
        '---',
        'title: "출장 여비 안내"',
        '시행일: 2026-10-02',
        'tags:',
        '  - 여비',
        '  - 출장',
        '첨부:',
        "- 번호: '1'",
        '  제목: 신청서',
        '  주소: https://example.org/1',
        '- 번호: 2',
        '  제목: 정산서',
        '비고:',
        '---',
        '## 일비',
      ].join('\n'),
    );
    expect(r.titleHint).toBe('출장 여비 안내');
    expect(r.lines.map((l) => l.text)).toEqual([
      '시행일: 2026-10-02',
      'tags: 여비, 출장',
      '첨부: 번호 1, 제목 신청서',
      '첨부: 번호 2, 제목 정산서',
      '일비',
    ]);
    expect(r.lines.at(-1)!.heading).toBe(2);
    expect(await lines('---\n본문이다.')).toEqual(['본문이다.']);
  });

  it('reads a field written over several lines as one, and leaves out what is said to who keeps the file', async () => {
    const r = await read(
      [
        '---',
        'title: 등대 켜기 # 바꾸지 말 것',
        'description: >-',
        '  해가 지기 한 시간 전에',
        '  불을 켜는 차례이다.',
        'draft: false',
        'weight: 30 # 차례의 자리',
        '---',
        '해가 지기 전에 켠다.',
      ].join('\n'),
    );
    expect(r.titleHint).toBe('등대 켜기');
    expect(r.lines.map((l) => l.text)).toEqual([
      'description: 해가 지기 한 시간 전에 불을 켜는 차례이다.',
      'weight: 30',
      '해가 지기 전에 켠다.',
    ]);
  });

  it('shows what the parts of a site stand for in its text, and nothing of those that only open one', async () => {
    expect(
      await lines(
        [
          '{{< note >}}',
          '불을 켜기 전에 {{< glossary_tooltip text="계선" term_id="mooring" >}}을 확인한다.',
          '{{< /note >}}',
          '배는 {{< glossary_tooltip term_id="mooring-line" >}}에 묶는다.',
          '{{% heading "whatsnext" %}}',
        ].join('\n\n'),
      ),
    ).toEqual(['불을 켜기 전에 계선을 확인한다.', '배는 mooring line에 묶는다.']);
  });

  it('says where a link leads, what a picture kept elsewhere shows, and which note is which', async () => {
    expect(
      await lines(
        [
          '[여비 규정](https://example.org/rule)과 [안내](guide.md), [[출장 규정|규정]]을 본다[^a].',
          '![2026년 조직도](org.png) ![image](x.png) ![[도면.png]]',
          '> [!note] 참고',
          '> https://example.org/a_b_c',
          '',
          '[[온실#물 주기]]와 [[#밤에 할 일]]을 본다.',
          '',
          '[^a]: 2026년에 고쳤다.',
        ].join('\n'),
      ),
    ).toEqual([
      '여비 규정 (https://example.org/rule)과 안내, 규정을 본다[1].',
      '2026년 조직도',
      '참고',
      'https://example.org/a_b_c',
      '온실 > 물 주기와 밤에 할 일을 본다.',
      '[1] 2026년에 고쳤다.',
    ]);
  });

  it('joins a paragraph its writer broke at a clause or before a link, and leaves a list of short lines', async () => {
    expect(
      await lines(
        [
          "A lamp's status field is a",
          '[LampStatus](/docs/lamp/#status)',
          'object, which has a `phase`. It is a simple summary',
          'of where the lamp is.',
          '',
          '- Paper lamps, which are seen to every evening by',
          '  {{< note_tip',
          '  text="the keeper" term_id="keeper" >}}',
          '',
          '* [lamps of',
          'glass](/docs/lamp/glass/)',
          'that are cleaned on the first day of the week',
          '',
          'What is needed:',
          'oil',
          'a wick',
          '',
          '준비물',
          'usb 케이블',
          'hdmi 케이블',
        ].join('\n'),
      ),
    ).toEqual([
      "A lamp's status field is a LampStatus object, which has a phase. It is a simple summary of where the lamp is.",
      '- Paper lamps, which are seen to every evening by the keeper',
      '- lamps of glass that are cleaned on the first day of the week',
      'What is needed:',
      'oil',
      'a wick',
      '준비물',
      'usb 케이블',
      'hdmi 케이블',
    ]);
  });

  it('leaves a program as it is typed', async () => {
    expect(await lines('```sh\ngrep ==x== **/*.md  # [[a|b]]\n```')).toEqual([
      '```sh\ngrep ==x== **/*.md  # [[a|b]]\n```',
    ]);
    const lamp = '```yaml\nlamp:\n  port: 80\n```';
    // Right under the words of an item, as its first words, and in a quote.
    expect(await lines('- 이렇게 쓴다:\n  ```yaml\n  lamp:\n    port: 80\n  ```\n- **끝**')).toEqual([
      '- 이렇게 쓴다:',
      lamp,
      '- 끝',
    ]);
    expect(await lines('1. 쓴다\n2. ```yaml\n   lamp:\n     port: 80\n   ```\n3. **끝**')).toEqual([
      '1. 쓴다',
      lamp,
      '3. 끝',
    ]);
    expect(await lines('> 예:\n> ```yaml\n> lamp:\n>   port: 80\n> ```')).toEqual(['예:', lamp]);
  });

  it('keeps no anchor of a heading as part of its name', async () => {
    expect(await lines('## 등대를 켜는 때 {#lighting}\n\n불을 켠다.\n\n### 유리 {: .wide }\n\n유리를 닦는다.')).toEqual(
      ['등대를 켜는 때', '불을 켠다.', '유리', '유리를 닦는다.'],
    );
  });

  it('ends a program where its fence ends, set in under an item or in a quote as the fence is', async () => {
    const text = [
      '- 켠다',
      '',
      '  ```sh',
      '  # 켜는 명령',
      '  lamp on',
      '  ```',
      '',
      '# 끄는 때',
      '',
      '불을 끈다.',
    ].join('\n');
    const read = (await parseMarkdown(new TextEncoder().encode(text))).lines;
    expect(read.filter((l) => l.heading).map((l) => l.text)).toEqual(['끄는 때']);
  });

  it('leaves out what an editor of notes keeps for itself', async () => {
    expect(
      await lines(
        [
          '---',
          'cssclasses: wide',
          'permalink: lamp/daily',
          'keeper: 서누리',
          '---',
          '등대는 해 질 녘에 켠다. ^4f2a1c',
          '',
          '렌즈는 매주 닦는다 %%누가 닦는지 물어볼 것%% 마른 천으로.',
          '',
          '%%',
          '아직 쓰는 중',
          '%%',
          '',
          '할인은 5%, 세금은 10%. `%%a%%`와 2 ^10은 그대로.',
        ].join('\n'),
      ),
    ).toEqual([
      'keeper: 서누리',
      '등대는 해 질 녘에 켠다.',
      '렌즈는 매주 닦는다 마른 천으로.',
      '할인은 5%, 세금은 10%. %%a%%와 2 ^10은 그대로.',
    ]);
  });
});
