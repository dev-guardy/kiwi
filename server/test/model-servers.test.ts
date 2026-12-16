/** Several servers of one model (llm/client.ts): how the list is read, and that requests go to them in turn. */
import { describe, expect, it } from 'vitest';
import { nextServer, serversOf } from '../src/llm/client.ts';

describe('the servers of one model', () => {
  it('reads a list separated by commas, without spaces, trailing slashes or empty entries', () => {
    expect(serversOf(' http://gpu1:8002/v1/ , http://gpu2:8002/v1,, ')).toEqual([
      'http://gpu1:8002/v1',
      'http://gpu2:8002/v1',
    ]);
    expect(serversOf('http://gpu1:8003')).toEqual(['http://gpu1:8003']);
    expect(serversOf('')).toEqual([]);
    expect(serversOf(undefined)).toEqual([]);
  });

  it('gives each server its turn, and one server every time', () => {
    const two = 'http://a:1,http://b:2';
    expect([nextServer(two), nextServer(two), nextServer(two), nextServer(two)]).toEqual([
      'http://a:1',
      'http://b:2',
      'http://a:1',
      'http://b:2',
    ]);
    const one = 'http://only:3/';
    expect([nextServer(one), nextServer(one)]).toEqual(['http://only:3', 'http://only:3']);
  });
});
