/**
 * The MCP search tool's `plan` switch: a caller that has already split and phrased its queries
 * (an assistant's own planner does) asks for them to be searched as given, skipping the search's own reading
 * of the query, which costs a model call (search/plan.ts).
 */
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

const agent = vi.hoisted(() => ({
  agentSearch: vi.fn(async () => ({ results: [{ ref: 'passage:1' }] })),
  agentSearchText: vi.fn(async () => 'Search: 당직 근무 변경 절차'),
}));
vi.mock('../src/api/agent.ts', async (original) => ({ ...(await original<object>()), ...agent }));

const { mcpPost } = await import('../src/api/mcp.ts');
const viewer = { kind: 'guest' } as unknown as Parameters<typeof mcpPost>[1];
const app = new Hono();
app.post('/mcp', (c) => mcpPost(c, viewer));

const call = (method: string, params: Record<string, unknown> = {}) =>
  app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });

describe('MCP search plan switch', () => {
  it('describes plan as an optional boolean of the search tool', async () => {
    const body = (await (await call('tools/list')).json()) as {
      result: { tools: Array<{ name: string; inputSchema: { properties: Record<string, { type: string }> } }> };
    };
    const search = body.result.tools.find((tool) => tool.name === 'search')!;
    expect(search.inputSchema.properties.plan?.type).toBe('boolean');
  });

  it('searches the query as given when plan is false, and reads it first otherwise', async () => {
    await call('tools/call', { name: 'search', arguments: { query: '당직 근무 변경 절차', plan: false } });
    expect(agent.agentSearchText).toHaveBeenLastCalledWith(
      viewer,
      '당직 근무 변경 절차',
      10,
      expect.any(String),
      undefined,
      { plan: false },
    );
    await call('tools/call', { name: 'search', arguments: { query: '당직 근무 변경 절차', format: 'json' } });
    expect(agent.agentSearch).toHaveBeenLastCalledWith(
      viewer,
      '당직 근무 변경 절차',
      10,
      expect.any(String),
      undefined,
      { plan: true },
    );
  });

  it('passes on the question an assistant made its query of, word for word', async () => {
    const body = (await (await call('tools/list')).json()) as {
      result: { tools: Array<{ name: string; inputSchema: { properties: Record<string, { type: string }> } }> };
    };
    expect(body.result.tools.find((tool) => tool.name === 'search')!.inputSchema.properties.question?.type).toBe(
      'string',
    );
    await call('tools/call', {
      name: 'search',
      arguments: { query: '공정위', plan: false, question: '  공정위 위원장 누구야  ' },
    });
    expect(agent.agentSearchText).toHaveBeenLastCalledWith(viewer, '공정위', 10, expect.any(String), undefined, {
      plan: false,
      question: '공정위 위원장 누구야',
    });
  });

  it('says why an article asked for is not here even when nothing at all was found', async () => {
    const ask = async (query: string) => {
      const res = await call('tools/call', { name: 'search', arguments: { query, format: 'json' } });
      return ((await res.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text;
    };
    const places = [{ place: '제18조', source: '공공시설 이용법', refs: [], missing: 'source' }];
    agent.agentSearch.mockResolvedValueOnce({ results: [], places } as never);
    expect(JSON.parse(await ask('공공시설 이용법 18조'))).toMatchObject({ places });
    agent.agentSearch.mockResolvedValueOnce({ results: [] });
    expect(await ask('없는 말')).toContain('없는 말');
  });
});
