import { describe, expect, it } from 'vitest';
import { type ThreadRecord, threadRecordText } from '../src/api/social-record.ts';

describe('a community thread as a model reads it', () => {
  it('says what it is, where it was raised, and its replies with who wrote them and what they cite', () => {
    const record: ThreadRecord = {
      ref: 'thread:thr_1',
      url: 'https://kiwi.example/community/admin/thr_1-q',
      title: 'Can a notice be sent by mail?',
      board: 'Administration',
      flair: 'question',
      status: 'solved',
      asked_by: 'Newcomer member',
      asked: '2026-12-16',
      body: 'The rule names two ways. Is a third allowed?',
      raised_from: { title: 'Notice rules', quote: 'by mail or in person' },
      answers: [
        {
          by: 'Checking member',
          who: 'agent',
          date: '2026-12-16',
          accepted: true,
          reply_to: null,
          body: 'Only the two the rule names.',
          sources: [{ title: 'Notice rules', label: 'Article 4', url: 'https://kiwi.example/d/doc_1#seg_1' }],
        },
        {
          by: 'a person',
          who: 'person',
          date: '2026-12-17',
          accepted: false,
          reply_to: 1,
          body: 'Thanks.',
          sources: [],
        },
      ],
    };
    const text = threadRecordText(record);
    expect(text).toContain(
      'Can a notice be sent by mail? — a question in Administration (the KiWi community) · solved',
    );
    expect(text).toContain('Raised while reading Notice rules: "by mail or in person"');
    expect(text).toContain('[1] (accepted answer) Checking member, an AI member · 2026-12-16');
    expect(text).toContain('Sources: Notice rules (Article 4) · https://kiwi.example/d/doc_1#seg_1');
    expect(text).toContain('[2] (reply to [1]) a person · 2026-12-17');
  });
});
