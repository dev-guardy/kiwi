/**
 * A question with set answers (a multiple-choice benchmark) in the comparison (eval/rag/answer.ts, chooseFrom):
 * the model is stood in for, so only what is made of its reply is tested. No database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const reply = vi.hoisted(() => ({ next: undefined as unknown, asked: [] as Array<{ system: string; user: string }> }));

vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  return {
    ...real,
    chatJson: vi.fn(async (o: { system: string; user: string }, schema: { parse: (x: unknown) => unknown }) => {
      reply.asked.push({ system: o.system, user: o.user });
      return schema.parse(reply.next);
    }),
  };
});

const { chooseFrom } = await import('../src/eval/rag/answer.ts');

beforeEach(() => Object.assign(reply, { next: undefined, asked: [] }));

describe('a question with set answers', () => {
  const options = ['7 years', '10 hours', '12 years', '1 hour'];

  it("is answered by one of its options, in the option's own words, with the context items it rests on", async () => {
    reply.next = { choice: 'B', cites: [2, 2, 9, 0] };
    const got = await chooseFrom('[1] …\n\n[2] …', 2, 'How much time has passed?', options);
    expect(got).toEqual({ found: true, answer: '10 hours', cites: [2] });
    // The model is shown the options by letter and told to choose one whatever the context holds.
    expect(reply.asked[0]!.user).toContain('[Options]\n(A) 7 years\n(B) 10 hours\n(C) 12 years\n(D) 1 hour');
    expect(reply.asked[0]!.system).toContain('always choose one');
  });

  it('takes the letter however the model writes it, and is no answer where the reply names none of the options', async () => {
    reply.next = { choice: '(c) 12 years' };
    expect((await chooseFrom('', 0, 'q', options)).answer).toBe('12 years');
    reply.next = { choice: 'The answer is b.' };
    expect((await chooseFrom('', 0, 'q', options)).answer).toBe('10 hours');
    // An option given back in its own words is that option, whatever letters it opens with.
    reply.next = { choice: '1 hour' };
    expect((await chooseFrom('', 0, 'q', options)).answer).toBe('1 hour');
    reply.next = { choice: 'A dog' };
    expect((await chooseFrom('', 0, 'q', ['A cat', 'B flat', 'A dog'])).answer).toBe('A dog');
    // Words that name no option, and a letter past the options, are no answer.
    reply.next = { choice: 'the second' };
    expect(await chooseFrom('', 0, 'q', options)).toEqual({ found: false, answer: '', cites: [] });
    reply.next = { choice: 'F' };
    expect((await chooseFrom('', 0, 'q', options)).found).toBe(false);
    reply.next = { choice: '?' };
    expect((await chooseFrom('', 0, 'q', options)).found).toBe(false);
    // Nothing found is said to the model as such.
    expect(reply.asked[0]!.user).toContain('(nothing was found)');
  });
});
