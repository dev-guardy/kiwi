/**
 * `cli check` against services that live in this process: a model server, a search engine and a
 * sign-in provider, each answering as the real ones do, some of them wrongly on purpose. Nothing
 * leaves the machine. The database part runs in a database of its own (helpers/testdb.ts) and is
 * skipped when no PostgreSQL answers.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDatabase } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const API_KEY = 'sk-check-test-0123456789abcdef';
const CLIENT_SECRET = 'oidc-client-secret-for-the-check';
const DIMS = 8;

function body(req: IncomingMessage): Promise<string> {
  return new Promise((done) => {
    let text = '';
    req.on('data', (c: Buffer) => (text += c.toString()));
    req.on('end', () => done(text));
  });
}

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}

/** Requests the model server saw, to tell what the checks sent. */
const seen: Array<{ path: string; model?: string; images: number; authorization?: string }> = [];

/** One server playing every service; which one is asked is in the path. */
async function services(): Promise<{ server: Server; base: string }> {
  let base = '';
  const server = createServer(async (req, res) => {
    const path = req.url ?? '/';
    const text = req.method === 'POST' ? await body(req) : '';
    const sent = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (path.startsWith('/v1/')) {
      const messages = (sent.messages ?? []) as Array<{ content: unknown }>;
      const images = messages
        .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
        .filter((p) => (p as { type?: string }).type === 'image_url').length;
      seen.push({ path, model: sent.model as string | undefined, images, authorization: req.headers.authorization });
    }
    // The model server: one model it knows, and one it refuses, repeating the key it was sent the
    // way some providers do in their error messages.
    if (path === '/v1/chat/completions') {
      if (sent.model === 'unknown-model')
        return json(res, 404, { error: { message: `model not found for key ${req.headers.authorization}` } });
      return json(res, 200, {
        choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 9, completion_tokens: 1 },
      });
    }
    // It lists its models as vLLM does, owning them, and is not set as vLLM: the check says to.
    if (path === '/v1/models')
      return json(res, 200, { object: 'list', data: [{ id: 'known-model', object: 'model', owned_by: 'vllm' }] });
    if (path === '/v1/embeddings') {
      const inputs = sent.input as string[];
      return json(res, 200, {
        data: inputs.map((_, index) => ({ index, embedding: Array.from({ length: DIMS }, () => 0.1) })),
      });
    }
    // TEI's reranker shape: the first text is the related one.
    if (path === '/rerank')
      return json(res, 200, [
        { index: 0, score: 0.93 },
        { index: 1, score: 0.02 },
      ]);
    // The search engine: a version, the Korean analyser, and no indices yet.
    if (path === '/search/') return json(res, 200, { version: { number: '3.10.1', distribution: 'opensearch' } });
    if (path === '/search/_cat/plugins?format=json') return json(res, 200, [{ component: 'analysis-nori' }]);
    if (path.startsWith('/search/_alias/')) return json(res, 404, {});
    // The sign-in provider.
    if (path === '/realm/.well-known/openid-configuration') {
      return json(res, 200, {
        issuer: `${base}/realm`,
        authorization_endpoint: `${base}/realm/auth`,
        token_endpoint: `${base}/realm/token`,
        jwks_uri: `${base}/realm/keys`,
      });
    }
    json(res, 404, {});
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, base };
}

let stubs: { server: Server; base: string };
let dataDir: string;
let db: TestDatabase | undefined;
let check: typeof import('../src/check.ts');

beforeAll(async () => {
  stubs = await services();
  dataDir = await mkdtemp(join(tmpdir(), 'kiwi-check-'));
  db = await createTestDatabase();
  // The configuration is read when the code is imported: everything is set first.
  Object.assign(process.env, {
    DATABASE_URL: db?.url ?? 'postgres://kiwi:kiwi@127.0.0.1:1/none',
    // Without credentials: fetch() refuses an address that carries them (search/os.ts sends none).
    OPENSEARCH_URL: `${stubs.base}/search`,
    DATA_DIR: dataDir,
    LLM_BASE_URL: `${stubs.base}/v1`,
    LLM_API_KEY: API_KEY,
    LLM_MODEL: 'known-model',
    LLM_MODEL_VERIFY: 'unknown-model',
    VISION_MODEL: 'known-model',
    EMBEDDING_BASE_URL: `${stubs.base}/v1`,
    EMBEDDING_DIMS: String(DIMS),
    RERANK_BASE_URL: stubs.base,
    OIDC_ISSUER: `${stubs.base}/realm`,
    OIDC_CLIENT_ID: 'kiwi',
    OIDC_CLIENT_SECRET: CLIENT_SECRET,
    WATCH_DIR: join(dataDir, 'no-such-folder'),
  });
  for (const unset of [
    'LLM_STRONG_MODEL',
    'LLM_MODEL_WRITE',
    'LLM_MODEL_PLAN',
    'LLM_MODEL_ANSWER',
    'VISION_BASE_URL',
    'VISION_API_KEY',
    'SOFFICE_PATH',
    'LLM_EXTRA_BODY',
    'LLM_PROVIDER',
    'LLM_REASONING',
    'VISION_PROVIDER',
    'VISION_EXTRA_BODY',
  ])
    delete process.env[unset];
  check = await import('../src/check.ts');
});

afterAll(async () => {
  const { sql } = await import('../src/db.ts');
  await sql.end({ timeout: 1 });
  await db?.drop();
  await rm(dataDir, { recursive: true, force: true });
  await new Promise((done) => stubs.server.close(done));
});

describe('cli check', () => {
  it('tells what works, what is not set up and what fails, and fails only for the last', async () => {
    const checks = await check.runChecks();
    const by = (name: string) => checks.filter((c) => c.name === name || c.name.startsWith(`${name} (`));

    // One request per distinct model, named by the stages it serves.
    const chats = by('chat model');
    expect(chats.map((c) => [c.name, c.outcome]).sort()).toEqual([
      ['chat model (verify)', 'failed'],
      ['chat model (write, plan, answer)', 'ok'],
    ]);
    expect(chats.find((c) => c.outcome === 'ok')?.detail).toMatch(
      /\(openai\) answered in \d+ ms; the server is vLLM: set LLM_PROVIDER=vllm/,
    );
    expect(by('vision model')[0]?.outcome).toBe('ok');
    expect(by('embeddings')[0]).toMatchObject({ outcome: 'ok', detail: expect.stringContaining(`${DIMS} dimensions`) });
    expect(by('reranker')[0]?.outcome).toBe('ok');
    expect(by('search')[0]).toMatchObject({ outcome: 'ok', detail: expect.stringContaining('OpenSearch 3.10.1') });
    expect(by('korean analysis')[0]?.outcome).toBe('ok');
    // No index yet is what a new installation looks like, not a failure.
    expect(by('indices')[0]?.outcome).toBe('missing');
    expect(by('single sign-on')[0]).toMatchObject({ outcome: 'ok', detail: expect.stringContaining('with a secret') });
    expect(by('file storage')[0]?.outcome).toBe('ok');
    expect(by('LibreOffice')[0]?.outcome).toBe('missing');
    expect(by('watched folder')[0]?.outcome).toBe('failed');

    if (db) {
      expect(by('database')[0]?.outcome).toBe('ok');
      // A database nobody has migrated: every migration is still to come.
      expect(by('migrations')[0]).toMatchObject({
        outcome: 'missing',
        detail: expect.stringMatching(/^(\d+) of \1 not applied yet/),
      });
    } else {
      expect(by('database')[0]?.outcome).toBe('failed');
    }

    // The vision check sent a picture; the chat checks did not.
    expect(seen.filter((s) => s.path === '/v1/chat/completions' && s.images === 1)).toHaveLength(1);
    // The key went where it is configured for: the chat and vision calls (vision falls back to
    // LLM_API_KEY), not the embedding server, which has a key setting of its own and none here...
    const chatCalls = seen.filter((s) => s.path === '/v1/chat/completions');
    expect(chatCalls.length).toBeGreaterThanOrEqual(3);
    expect(chatCalls.every((s) => s.authorization === `Bearer ${API_KEY}`)).toBe(true);
    expect(seen.filter((s) => s.path === '/v1/embeddings').every((s) => s.authorization === undefined)).toBe(true);
  });

  it('never prints a secret, even one a service repeats back', async () => {
    const checks = await check.runChecks();
    const printed = `${check.formatChecks(checks)}\n${JSON.stringify(checks)}`;
    // ...but it is not in what is printed, although the refusing model server quoted it.
    expect(checks.find((c) => c.name === 'chat model (verify)')?.detail).toContain('Bearer [secret]');
    for (const secret of [API_KEY, CLIENT_SECRET]) expect(printed).not.toContain(secret);
    expect(printed).toContain('1 ok'.replace('1', String(checks.filter((c) => c.outcome === 'ok').length)));
  });

  it('scrubs secrets, credentials in addresses and bearer tokens', () => {
    expect(check.scrub('key abc123secret here', ['abc123secret'])).toBe('key [secret] here');
    expect(check.scrub('at postgres://user:pa55word@db:5432/x', [])).toBe('at postgres://[secret]@db:5432/x'); // secret-scan: allow (made up)
    expect(check.scrub('sent Authorization: Bearer sk-or-v1-0123', [])).toBe('sent Authorization: Bearer [secret]');
    expect(check.place('https://user:pw@models.example:8443/v1/?key=1')).toBe('https://models.example:8443/v1');
  });
});
