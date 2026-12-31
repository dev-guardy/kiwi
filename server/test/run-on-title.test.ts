/** A title that is text of the document, and what the document is called instead (ingest/run-on-title.ts). Invented papers. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const model = vi.hoisted(() => ({ asked: [] as string[], says: [] as unknown[] }));
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<typeof import('../src/llm/client.ts')>()),
  chatJson: vi.fn(async (o: { user: string }, schema: { parse: (x: unknown) => unknown }) => {
    model.asked.push(o.user);
    const next = model.says.shift();
    if (next === undefined) throw new Error('no answer');
    return schema.parse(next);
  }),
}));
const { calledInstead, runsOn } = await import('../src/ingest/run-on-title.ts');
const { retitleWanted } = await import('../src/ingest/profile-task.ts');

const caption =
  '지난달 문을 연 가람항 새 부두의 첫 모습. 배를 대려면 하루 전에 자리를 신청해야 한다. [사진 가람항만공사]';
const segments = [
  { text: `${caption}\n“새 부두가 열리자 어선이 먼저 들어왔다.” 가람항의 새 부두가 지난달 문을 열었다.` },
];
const ask = (title: string) => calledInstead(title, segments, { purpose: 'ingest.profile' });

beforeEach(() => Object.assign(model, { asked: [], says: [] }));

describe('a title that runs on', () => {
  it('holds one whole sentence after another', () => {
    expect(runsOn(caption)).toBe(true);
    expect(runsOn('The first ferry leaves at six. Tickets are sold on board.')).toBe(true);
  });
  it('is not told from an ordinary one by its stops alone', () => {
    for (const title of [
      'Publication 12. Mooring Fees and Exemptions',
      'Alder Harbour Co. v. Minister of Ports, et al.',
      'Vol. 3. No. 12. Harbour notices',
      '배를 하루 더 대도 되나요?',
      '부두 사용료 고시 (2026. 3. 1. 시행)',
      'How the quay was mended',
    ])
      expect(runsOn(title), title).toBe(false);
  });
  it('gives way to what the document is about where it is a caption or text of it', async () => {
    model.says = [{ is: 'caption' }, { is: 'text' }, { name: '가람항 새 부두 개장' }];
    expect(await ask(caption)).toBe('가람항 새 부두 개장');
    expect(model.asked[0]).toContain(caption);
    // The caption is left out where the subject is asked for: shown it, the model gives a part of it again.
    expect(model.asked[2]).not.toContain('첫 모습');
    expect(model.asked[2]).toContain('어선이 먼저 들어왔다');
  });
  it('stays where it is the headline, where the two answers differ, where no name is given and where nobody answers', async () => {
    const text = { is: 'text' };
    for (const says of [
      [{ is: 'headline' }],
      [text, { is: 'headline' }],
      [text, text, { name: '새 부두가 지난달 문을 열었다. 어선이 먼저 들어왔다.' }],
      [text, text, { name: null }],
      [],
    ]) {
      model.says = says;
      expect(await ask(caption)).toBeUndefined();
    }
  });
  it('is replaced on a source that stands under one already', () => {
    const chosen = { title: '가람항 새 부두 개장', from: 'described' };
    expect(retitleWanted(caption, chosen)).toBe(true);
    expect(retitleWanted('가람항 부두 안내', chosen)).toBe(false);
  });
});
