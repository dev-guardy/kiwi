/** Scripts written without spaces between words, and the spaces a file has in them (util/unspaced.ts). All made up. */
import { describe, expect, it } from 'vitest';
import { wrapGlue } from '../src/segment/segmenter.ts';
import { estimateTokens } from '../src/util/text.ts';
import { bothUnspaced, closedToWidth, closedUp } from '../src/util/unspaced.ts';

describe('a line whose letters are set apart', () => {
  it('is written as it is read', () => {
    expect(closedUp('灯 塔 的 工 具 由 仓 库 保 管 。 特别 感 谢 IPX 秘 书 处')).toBe(
      '灯塔的工具由仓库保管。特别感谢 IPX 秘书处',
    );
    expect(closedUp('备 用 灯 芯 2 1 0 支 ， 每 年 清 点')).toBe('备用灯芯 210 支，每年清点');
    expect(closedUp('第一章 总 则')).toBe('第一章 总则');
    expect(closedUp('| 目 次 | 有 無 |')).toBe('| 目次 | 有無 |');
  });

  it('keeps the spaces that part names, columns and other scripts', () => {
    for (const line of [
      '令和 5 年版 灯台白書 第 1 部',
      '大都市 中都市 小都市',
      '灯台　 灯船',
      '등대지기는 저녁마다 불을 켠다',
      'the lamp is lit at 5 p m',
      '「가온별 규정」 「나래솔 지침」',
    ])
      expect(closedUp(line)).toBe(line);
  });

  it('is told by how much of its width the letters fill', () => {
    // Fourteen letters of 10 in a line of 150: the three spaces have ten between them.
    expect(closedToWidth('灯台で用 いる備品を 職員に貸 す', 150, 10)).toBe('灯台で用いる備品を職員に貸す');
    expect(closedToWidth('大都市 中都市 小都市', 110, 10)).toBe('大都市 中都市 小都市');
    expect(bothUnspaced('備品', '貸出')).toBe(true);
    expect(bothUnspaced('「가온별」', '「나래솔」')).toBe(false);
    expect(bothUnspaced('등대', '불')).toBe(false);
  });
});

describe('two lines of such a script', () => {
  it('go on into each other without a space', () => {
    for (const [a, b] of [
      ['灯台で用いる備品を職員に貸し', '出す手続を定める'],
      ['コンピュー', 'ターの管理'],
      ['备用灯芯应当', '提前一日领取'],
      ['平成', '15年の規程'],
      ['ประภาคาร', 'เปิดทุกวัน'],
    ] as const)
      for (const trailing of [undefined, true]) expect(wrapGlue(a, b, trailing), `${a}|${b}`).toBe('');
    expect(wrapGlue('die Laterne', 'des Hafens')).toBe(' ');
  });
});

describe('the size of such a text', () => {
  it('is counted by its letters, as that of Korean is', () => {
    expect(estimateTokens('ランプのしんをとりかえる')).toBe(estimateTokens('등대지기가심지를갈아낀다'));
  });
});
