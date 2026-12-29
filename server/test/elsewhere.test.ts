/**
 * A question asked again in the words its answer may stand in (search/elsewhere.ts). The model is a server on this
 * machine that replies as it is told.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type ModelServer, modelServer } from './helpers/model-server.ts';

vi.mock('../src/db.ts', () => ({ sql: () => Promise.resolve([]), withLock: vi.fn() }));

const { live } = await import('../src/config.ts');
const { otherWords } = await import('../src/search/elsewhere.ts');

describe('other words for a question', () => {
  let server: ModelServer;
  let reply = '';
  const kept = { baseUrl: live.llm.baseUrl, model: live.llm.model };
  beforeAll(async () => {
    server = await modelServer({ reply: () => ({ text: reply }) });
    Object.assign(live.llm, { baseUrl: `${server.url}/v1`, model: 'small' });
  });
  afterAll(async () => {
    Object.assign(live.llm, kept);
    await server.close();
  });

  it('are two searches at the most, none that was made already', async () => {
    reply = JSON.stringify({
      searches: ['소금기가 유리를 상하게 하는 까닭?', '염화물 부식', 'chloride corrosion of glass', 'marine glazing'],
    });
    const asked = '소금기가 유리를 상하게 하는 까닭';
    expect(await otherWords(asked, [asked], ['가람 등대 보고서', '가람 등대 보고서'])).toEqual([
      '염화물 부식',
      'chloride corrosion of glass',
    ]);
    // What the sources found are called is shown to it, each once.
    expect(JSON.stringify(server.asked.at(-1)!.body).split('가람 등대 보고서')).toHaveLength(2);
  });

  it('are asked for with the languages the sources are written in', async () => {
    reply = '{"searches": ["lamplighters"]}';
    expect(await otherWords('кто такие фонарщики', [], [], ['English', 'German'])).toEqual(['lamplighters']);
    expect(JSON.stringify(server.asked.at(-1)!.body)).toContain('English, German');
  });

  it('are none where the model says none, or nothing that can be read', async () => {
    reply = '{"searches": []}';
    expect(await otherWords('등대는 언제 켜?', [], [])).toEqual([]);
    reply = '잘 모르겠습니다';
    expect(await otherWords('등대는 언제 켜?', [], [])).toEqual([]);
  });
});
