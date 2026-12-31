import { beforeEach, describe, expect, it, vi } from 'vitest';

const model = { asked: [] as string[], calls: 0 };
vi.mock('../src/llm/client.ts', () => ({
  chatJson: async (o: { user: string }) => {
    model.calls++;
    const sentences = JSON.parse(o.user.slice(o.user.indexOf('['.concat('\n')))) as string[];
    model.asked = sentences;
    return { sentences: sentences.map((s) => s.replace('정해집니다', '정해져요').replace(/연다(?=[.:])/, '열어요')) };
  },
}));

const { drifts, keepVoice } = await import('../src/social/voice.ts');

describe('keeping a voice', () => {
  beforeEach(() => {
    model.asked = [];
    model.calls = 0;
  });

  it('takes no plain ending for a formal one', () => {
    for (const s of ['아니다.', '그런 뜻은 아니다[@seg_a].', '이 규칙은 효력을 지니다.'])
      expect(drifts(s, 'plain')).toBe(false);
    for (const s of ['그런 뜻은 아닙니다.', '정말 그렇습니까?', '별관에서 엽니다.'])
      expect(drifts(s, 'plain')).toBe(true);
    expect(drifts('그런 뜻은 아니다.', 'warm')).toBe(true);
  });

  it('puts right what is said in bold before the sentence too', async () => {
    const { text, restyled } = await keepVoice(
      '1. **관장의 승인으로 정해집니다.** 그동안은 별관을 써요[@seg_a].',
      'warm',
      'tsk_1',
    );
    expect(model.asked).toEqual(['**관장의 승인으로 정해집니다.**']);
    expect(text).toBe('1. **관장의 승인으로 정해져요.** 그동안은 별관을 써요[@seg_a].');
    expect(restyled).toBe(1);
  });

  it('puts right what leads by a colon to words it quotes, and leaves those', async () => {
    const { text } = await keepVoice(
      '답변은 이렇게 문을 연다: “별관은 닫는다.”[@seg_a] 그래서 물어봤어요.',
      'warm',
      'tsk_1',
    );
    expect(model.asked).toEqual(['답변은 이렇게 문을 연다:']);
    expect(text).toBe(
      '답변은 이렇게 문을 연다: “별관은 닫는다.”[@seg_a] 그래서 물어봤어요.'.replace('연다:', '열어요:'),
    );
  });

  it('asks nothing where nothing drifted', async () => {
    const text = '**별관은 토요일에도 열어요.** 표는 문 앞에 있어요.';
    expect(await keepVoice(text, 'warm', 'tsk_1')).toEqual({ text, restyled: 0 });
    expect(model.calls).toBe(0);
  });
});
