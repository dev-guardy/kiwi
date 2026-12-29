/**
 * A model call whose record cannot be written spent tokens nobody can see: the day's budget, the
 * agents' daily limits and the usage pages all read the records. The failure is logged as an
 * error and counted, and after a few in a row the process stops calling models (one trial call a
 * minute) until records are written again. The database is replaced by one whose every statement
 * fails, as a database without the newest migration does.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ fail: true }));

vi.mock('../src/db.ts', () => {
  const sql = (() => {
    if (!db.fail) return Promise.resolve([]);
    const failed = Promise.reject(new Error('column "profile_id" of relation "llm_calls" does not exist'));
    // A part of a query, written out as a module is loaded (auth/acl.ts, SHOWN), is waited for by nobody.
    failed.catch(() => {});
    return failed;
  }) as unknown as Record<string, unknown>;
  return { sql, withLock: vi.fn() };
});

const { log } = await import('../src/util/log.ts');
const client = await import('../src/llm/client.ts');

describe('a call that cannot be recorded', () => {
  beforeEach(() => {
    client.resetRecording();
    db.fail = true;
    vi.restoreAllMocks();
  });

  it('is logged as an error with what it spent, and counted', async () => {
    const error = vi.spyOn(log, 'error').mockImplementation(() => {});
    await client.record(
      { purpose: 'compile.write' },
      'some-model',
      { promptTokens: 1200, completionTokens: 300 },
      null,
    );
    expect(error).toHaveBeenCalledWith(
      'model call not recorded',
      expect.objectContaining({
        purpose: 'compile.write',
        model: 'some-model',
        tokens: 1500,
        error: expect.stringContaining('profile_id'),
      }),
    );
    expect(client.recordingHealth()).toMatchObject({ failed: 1, inARow: 1, stopped: false });
  });

  it('stops model calls after a few in a row, lets one through a minute later, and resumes once a record is written', async () => {
    vi.spyOn(log, 'error').mockImplementation(() => {});
    vi.spyOn(log, 'info').mockImplementation(() => {});
    for (let i = 0; i < client.RECORD_FAILURES_TO_STOP; i++)
      await client.record({ purpose: 'x' }, 'm', { promptTokens: 1 }, null);
    expect(client.recordingHealth().stopped).toBe(true);
    expect(() => client.mayCall()).toThrow(client.SpendNotRecorded);
    // A minute on, one call may go to find out; the next is refused again until it is recorded.
    const later = Date.now() + 61_000;
    expect(() => client.mayCall(later)).not.toThrow();
    expect(() => client.mayCall(later + 1)).toThrow(client.SpendNotRecorded);
    db.fail = false;
    await client.record({ purpose: 'x' }, 'm', { promptTokens: 1 }, null);
    expect(client.recordingHealth()).toMatchObject({
      inARow: 0,
      stopped: false,
      failed: client.RECORD_FAILURES_TO_STOP,
    });
    expect(() => client.mayCall()).not.toThrow();
  });

  it('a connection check is neither recorded nor stopped, so `cli check` can still say what is wrong', async () => {
    vi.spyOn(log, 'error').mockImplementation(() => {});
    await client.record({ purpose: 'check', probe: true }, 'm', { promptTokens: 5 }, null);
    expect(client.recordingHealth()).toMatchObject({ failed: 0, inARow: 0 });
    for (let i = 0; i < client.RECORD_FAILURES_TO_STOP; i++)
      await client.record({ purpose: 'x' }, 'm', { promptTokens: 1 }, null);
    expect(client.recordingHealth().stopped).toBe(true);
    // A model server that answers OK to anything.
    // The configuration is read-only to the server's code; the test points it elsewhere for a moment.
    const llm = (await import('../src/config.ts')).config.llm as { baseUrl: string };
    const baseUrl = llm.baseUrl;
    llm.baseUrl = 'http://models.test/v1';
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 5, completion_tokens: 1 },
          }),
        ),
    );
    try {
      // The wiki's own calls are refused before anything is sent; the probe is sent and answered.
      await expect(client.chat({ purpose: 'compile.write', system: '', user: '', model: 'm' })).rejects.toThrow(
        client.SpendNotRecorded,
      );
      expect(fetched).not.toHaveBeenCalled();
      await expect(
        client.chat({ purpose: 'check', system: '', user: '', model: 'm', probe: true }),
      ).resolves.toMatchObject({ text: 'OK' });
      expect(fetched).toHaveBeenCalledTimes(1);
      // ...and it did not count as another failure to record.
      expect(client.recordingHealth().inARow).toBe(client.RECORD_FAILURES_TO_STOP);
    } finally {
      llm.baseUrl = baseUrl;
    }
  });

  it('a recorded call clears the run of failures', async () => {
    vi.spyOn(log, 'error').mockImplementation(() => {});
    await client.record({ purpose: 'x' }, 'm', { promptTokens: 1 }, null);
    db.fail = false;
    await client.record({ purpose: 'x' }, 'm', { promptTokens: 1 }, null);
    expect(client.recordingHealth()).toMatchObject({ failed: 1, inARow: 0 });
  });
});
