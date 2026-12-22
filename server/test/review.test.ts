/**
 * Reviews by another perspective: which changes are important enough, what a checked problem
 * comes to, when a review stops, who may then let the change through, and that an agent's
 * memory never becomes a source. No database (settings are held in the settings cache), no model.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db.ts', () => {
  const tx = Object.assign(() => Promise.resolve([]), { json: (v: unknown) => v });
  // A setting is changed in a transaction with its record (settings.ts setSetting).
  const sql = Object.assign(() => Promise.resolve([]), {
    json: (v: unknown) => v,
    begin: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  });
  return { sql, withLock: vi.fn() };
});

const { importance, reviewNeed, IMPORTANCE } = await import('../src/review/importance.ts');
const { itemOutcome, reviewOutcome, reviewPassed, pingPong, disputedAgain } = await import('../src/review/outcome.ts');
const { locate, replaceClaim, sentences } = await import('../src/review/sentences.ts');
const { pickReviewer } = await import('../src/review/route.ts');
const { claimsOf, claimKey } = await import('../src/compile/change.ts');
const settings = await import('../src/settings.ts');
const { notesLine } = await import('../src/agents/memory.ts');
const P = await import('../src/agents/profiles.ts');
const { prompts } = await import('../src/content/index.ts');

type Claim = import('../src/compile/change.ts').Claim;
const claim = (text: string, cites: string[] = ['s1']): Claim => ({ key: claimKey(text), text, cites });
const many = (n: number, prefix = '문장', cite = 's1') =>
  Array.from({ length: n }, (_, i) => claim(`${prefix} ${i + 1}번은 충분히 긴 내용이다.`, [cite]));
const facts = (o: Partial<Parameters<typeof importance>[0]> = {}): Parameters<typeof importance>[0] => ({
  isNew: false,
  acrossDocuments: false,
  documents: 1,
  before: [],
  after: [],
  docOf: (s) => `doc_${s}`,
  conflicts: [],
  ...o,
});

describe('what makes a change important', () => {
  it('a new page across two or more documents, not a new page of one document', () => {
    expect(
      importance(facts({ isNew: true, acrossDocuments: true, documents: 2, after: many(3) })).map((r) => r.rule),
    ).toEqual(['new_synthesis']);
    expect(importance(facts({ isNew: true, acrossDocuments: false, documents: 3, after: many(3) }))).toEqual([]);
    expect(importance(facts({ isNew: true, acrossDocuments: true, documents: 1, after: many(3) }))).toEqual([]);
  });

  it('cited claims taken out: three, or two that are a fifth of what the page cited', () => {
    const page = many(20);
    expect(importance(facts({ before: page, after: page.slice(IMPORTANCE.removedMin) })).map((r) => r.rule)).toEqual([
      'removed_claims',
    ]);
    expect(importance(facts({ before: page, after: page.slice(2) }))).toEqual([]);
    const small = many(8);
    expect(importance(facts({ before: small, after: small.slice(2) })).map((r) => r.rule)).toEqual(['removed_claims']);
  });

  it('many claims touched at once, counted against the size of the page', () => {
    const page = many(10);
    const rewritten = [...page.slice(0, 2), ...many(8, '새 문장')];
    expect(importance(facts({ before: page, after: rewritten })).map((r) => r.rule)).toContain('many_claims');
    const big = many(40);
    expect(importance(facts({ before: big, after: [...big, ...many(8, '추가')] })).map((r) => r.rule)).not.toContain(
      'many_claims',
    );
  });

  it('a change that touches a claim citing a passage the page was known to disagree about', () => {
    const before = [claim('보고는 매일 한다.', ['s1']), claim('보고는 주 1회 한다.', ['s9'])];
    const after = [claim('보고는 매일 한다.', ['s1']), claim('보고는 주 2회 한다.', ['s9'])];
    expect(importance(facts({ before, after, conflicts: [{ a: 's1', b: 's9' }] })).map((r) => r.rule)).toEqual([
      'conflict',
    ]);
    expect(importance(facts({ before, after, conflicts: [{ a: 's5', b: 's6' }] }))).toEqual([]);
  });

  it('the same words now resting on other documents', () => {
    const before = [claim('가는 나이다.', ['a']), claim('다는 라이다.', ['b']), claim('마는 바이다.', ['c'])];
    const moved = before.map((c, i) => ({ ...c, cites: [`x${i}`] }));
    expect(importance(facts({ before, after: moved })).map((r) => r.rule)).toEqual(['attribution']);
    expect(importance(facts({ before, after: [moved[0]!, ...before.slice(1)] }))).toEqual([]);
  });

  it('asks for a counter-evidence reviewer for syntheses and disagreements, a careful one otherwise', () => {
    expect(reviewNeed([{ rule: 'new_synthesis', count: 2 }])).toBe('counter');
    expect(reviewNeed([{ rule: 'removed_claims', count: 3 }])).toBe('verify');
  });
});

describe('what a checked problem comes to', () => {
  const base = {
    issue: 'unsupported' as const,
    severity: 'major' as const,
    counterShown: false,
    fix: { action: 'none' as const, applied: false, citesBoth: false },
  };
  it('settled by the passages when a verified fix was applied', () => {
    expect(itemOutcome({ ...base, fix: { action: 'remove', applied: true, citesBoth: false } }, false)).toEqual({
      outcome: 'by_evidence',
      resolved: true,
    });
    expect(
      itemOutcome(
        { ...base, issue: 'missing_condition', fix: { action: 'replace', applied: true, citesBoth: false } },
        false,
      ),
    ).toEqual({ outcome: 'narrowed', resolved: true });
    expect(
      itemOutcome(
        { ...base, issue: 'contradicted', counterShown: true, fix: { action: 'both', applied: true, citesBoth: true } },
        false,
      ),
    ).toEqual({ outcome: 'both_conditions', resolved: true });
  });
  it('a contradiction no fix settles goes to a person; a major problem holds; a minor one holds only a cautious reviewer', () => {
    expect(itemOutcome({ ...base, issue: 'contradicted', counterShown: true }, false).outcome).toBe('ask_person');
    expect(itemOutcome({ ...base, fix: { action: 'replace', applied: false, citesBoth: false } }, false).outcome).toBe(
      'held',
    );
    expect(itemOutcome({ ...base, severity: 'minor' }, false)).toEqual({ outcome: null, resolved: false });
    expect(itemOutcome({ ...base, severity: 'minor' }, true).outcome).toBe('held');
    expect(itemOutcome({ ...base, fix: { action: 'ask', applied: false, citesBoth: false } }, false).outcome).toBe(
      'ask_person',
    );
  });
  it('a review passes only when it was read, finished, and nothing holds', () => {
    expect(reviewOutcome([], { reviewed: false, complete: false, stopped: null })).toBe('unreviewed');
    expect(reviewOutcome([], { reviewed: true, complete: true, stopped: null })).toBe('passed');
    expect(
      reviewOutcome([{ outcome: 'narrowed', resolved: true }], { reviewed: true, complete: true, stopped: null }),
    ).toBe('changes_applied');
    expect(reviewOutcome([{ outcome: null, resolved: false }], { reviewed: true, complete: true, stopped: null })).toBe(
      'passed',
    );
    expect(reviewOutcome([], { reviewed: true, complete: false, stopped: 'cost' })).toBe('held');
    expect(
      reviewOutcome(
        [
          { outcome: 'held', resolved: false },
          { outcome: 'ask_person', resolved: false },
        ],
        { reviewed: true, complete: true, stopped: null },
      ),
    ).toBe('ask_person');
    expect(reviewOutcome([], { reviewed: true, complete: true, stopped: 'ping_pong' })).toBe('ask_person');
    expect(reviewPassed('changes_applied')).toBe(true);
    expect(reviewPassed('held')).toBe(false);
  });
  it('notices a text going back and forth, and a claim disputed again', () => {
    expect(pingPong(new Set(['k1']), ['k2'])).toBe(false);
    expect(pingPong(new Set(['k1']), ['k2', 'k1'])).toBe(true);
    expect(disputedAgain(['k1', 'k3'], new Set(['k3']))).toEqual(['k3']);
  });
});

describe('changing one claim of a text', () => {
  const text = {
    summary: '당직은 매일 선다. [@s1]',
    body: '## 근무\n- 근무자는 보고한다. [@s2] 교대는 2시간마다 한다. [@s3]\n- 기록은 1년 보관한다. [@s4]',
  };
  it('finds a claim by its key, as change.ts counts claims', () => {
    for (const c of claimsOf(text)) expect(locate(text, c.key)).not.toBeNull();
    expect(sentences('가. [@a] 나? 다!')).toEqual(['가. [@a]', '나?', '다!']);
  });
  it('counts no claim in the name over a passage shown whole, only in a bold line of its own', () => {
    const shown =
      '## 관련 원문\n\n**가람시 견인 실적 보고서**\n\n{{원문:seg_a}}\n\n**견인은 모두 412건이었다.**[@seg_b]';
    expect(claimsOf({ summary: '', body: shown }).map((c) => c.cites)).toEqual([['seg_b']]);
  });
  it('replaces one sentence of a line and leaves the others', () => {
    const k = claimKey('교대는 2시간마다 한다.');
    const out = replaceClaim(text, k, '교대는 평일 2시간, 휴일 3시간마다 한다. [@s3][@s9]')!;
    expect(out.body.split('\n')[1]).toBe(
      '- 근무자는 보고한다. [@s2] 교대는 평일 2시간, 휴일 3시간마다 한다. [@s3][@s9]',
    );
    expect(out.summary).toBe(text.summary);
  });
  it('takes a sentence out, and its line when nothing is left', () => {
    const out = replaceClaim(text, claimKey('기록은 1년 보관한다.'), null)!;
    expect(out.body.split('\n')).toEqual(['## 근무', '- 근무자는 보고한다. [@s2] 교대는 2시간마다 한다. [@s3]']);
    expect(replaceClaim(text, 'nokey', null)).toBeNull();
  });
  it('keeps the line’s indentation, list marker and amendment mark, and drops the citations the old sentence had after the mark', () => {
    const by = '근무자는 평일에는 매일 보고한다. [@s2][@s9]';
    const k = claimKey('근무자는 매일 보고한다.');
    const fix = (body: string) => replaceClaim({ summary: '', body }, k, by)!.body;
    expect(fix('- 근무자는 매일 보고한다. [@s2]')).toBe(`- ${by}`);
    expect(fix('    1) 근무자는 매일 보고한다. [@s2]')).toBe(`    1) ${by}`);
    expect(fix('- 근무자는 매일 보고한다.{{개정:amd_1}}[@s2][@s_old]')).toBe(
      '- 근무자는 평일에는 매일 보고한다.{{개정:amd_1}}[@s2][@s9]',
    );
    // Taken out, the mark stays with what is left of the line, and goes with the line.
    expect(
      replaceClaim(
        { summary: '', body: '- 교대는 2시간마다 한다. [@s3] 근무자는 매일 보고한다.{{개정:amd_1}}[@s2]' },
        k,
        null,
      )!.body,
    ).toBe('- 교대는 2시간마다 한다.{{개정:amd_1}}[@s3]');
    expect(
      replaceClaim({ summary: '', body: '## 근무\n- 근무자는 매일 보고한다.{{개정:amd_1}}[@s2]' }, k, null)!.body,
    ).toBe('## 근무');
  });
});

describe('who reviews', () => {
  const agent = (id: string, key: string, over: Partial<import('../src/agents/profiles.ts').Profile> = {}) => ({
    id,
    version: 1,
    status: 'active' as const,
    pause_mode: 'after_task' as const,
    preset: key,
    is_default: false,
    ...P.presetFields(P.presetOf(key)!, id, ''),
    ...over,
  });
  const all = [
    agent('a_general', 'general'),
    agent('a_counter', 'counter'),
    agent('a_verifier', 'verifier'),
    // Fixed by an administrator to writing: it never reviews, whatever the editor-in-chief does with the others.
    agent('a_writer', 'explainer', { kind: 'wiki', roles: ['write'] }),
  ];
  const pick = (o: Partial<Parameters<typeof pickReviewer>[1]> = {}) =>
    pickReviewer(all, { authorId: 'a_general', need: 'counter', inScope: () => true, resting: () => false, ...o })
      ?.id ?? null;
  it('never the author, never one that does not review, the best suited first', () => {
    expect(pick()).toBe('a_counter');
    expect(pick({ need: 'verify' })).toBe('a_verifier');
    expect(pick({ authorId: 'a_counter' })).toBe('a_verifier');
    expect(
      pickReviewer([all[0]!, all[3]!], {
        authorId: 'a_general',
        need: 'counter',
        inScope: () => true,
        resting: () => false,
      }),
    ).toBeNull();
  });
  it('prefers an agent at work, and leaves out one outside its scope or paused', () => {
    expect(pick({ resting: (a) => a.id === 'a_counter' })).toBe('a_verifier');
    expect(pick({ inScope: (a) => a.id !== 'a_counter' })).toBe('a_verifier');
    expect(
      pickReviewer([{ ...all[1]!, status: 'paused' }], {
        authorId: null,
        need: 'counter',
        inScope: () => true,
        resting: () => false,
      }),
    ).toBeNull();
  });
});

describe('who may let a reviewed change through', () => {
  const ask = (o: Partial<Parameters<typeof settings.agentMayApprove>[0]> = {}) =>
    settings.agentMayApprove({ authorProfileId: 'a', reviewerProfileId: 'b', reviewPassed: true, ...o });
  it('never the author itself, never without a passed review', async () => {
    await settings.setSetting(settings.AI_APPROVAL_KEY, 'other_perspective', null);
    await settings.setSetting(settings.IMPORTANT_PUBLISH_KEY, 'other', null);
    expect(await ask({ reviewerProfileId: 'a' })).toBe(false);
    expect(await ask({ reviewPassed: false })).toBe(false);
    expect(await ask({ reviewerProfileId: null })).toBe(false);
    expect(await ask({ heldFor: 'important' })).toBe(true);
  });
  it('reads the publishing policy: people only, or another perspective too', async () => {
    await settings.setSetting(settings.AI_APPROVAL_KEY, 'people', null);
    expect(await ask({ heldFor: 'review' })).toBe(false);
    await settings.setSetting(settings.AI_APPROVAL_KEY, 'other_perspective', null);
    expect(await ask({ heldFor: 'review' })).toBe(true);
    await settings.setSetting(settings.IMPORTANT_PUBLISH_KEY, 'person', null);
    expect(await ask({ heldFor: 'important' })).toBe(false);
    // An author that may only propose waits for a person, whatever the policy.
    expect(await ask({ heldFor: 'propose' })).toBe(false);
  });
  it('never lets an agent through what the writing sent to a person, under the most open policy', async () => {
    await settings.setSetting(settings.AI_APPROVAL_KEY, 'other_perspective', null);
    await settings.setSetting(settings.IMPORTANT_PUBLISH_KEY, 'self', null);
    expect(await ask({ heldFor: 'important' })).toBe(true);
    expect(await ask({ heldFor: 'person' })).toBe(false);
  });
});

describe('memory', () => {
  it('reaches the writer only as an instruction about what not to write again, never as a source', () => {
    const line = notesLine('다른 자료와 어긋남', '교대는 2시간마다 한다.');
    expect(line).toBe(prompts.writer.rejected('다른 자료와 어긋남', ['교대는 2시간마다 한다.']));
    // It carries no passage number a writer could cite.
    expect(line).not.toMatch(/\[S\d+\]|\[@/);
  });
});

describe('a profile cannot relax the rules of evidence', () => {
  it('the writer is told its style is about arrangement and wording, and the rules stay', () => {
    const part = prompts.writer.style([prompts.writer.styleReader.newcomer!, prompts.writer.styleLength.brief!]);
    expect(part).toContain('근거 규칙은 그대로다');
    // No disposition or field of a profile maps to the verifier or to the evidence a page needs.
    expect(Object.keys(P.NEUTRAL).some((k) => /verif|evidence|source|cite/i.test(k))).toBe(false);
    expect(Object.keys(P.presetFields(P.PRESETS[0]!, 'x', '')).some((k) => /verif|evidence|cite/i.test(k))).toBe(false);
  });
});
