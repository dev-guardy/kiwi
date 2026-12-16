/**
 * What an agent's profile changes, and what it cannot.
 *
 * Every disposition maps to parameters that code reads (agents/params.ts); the middle choice of
 * each maps to none, so an agent of middle choices works exactly as the install did before. No
 * profile reaches the rules of evidence: the verifier is asked the same thing whoever wrote the
 * page, and discovery keeps what a new page needs to stand. No database, no model.
 */
import { describe, expect, it, vi } from 'vitest';

const model = vi.hoisted(() => ({ asked: [] as Array<{ system: string; user: string }> }));
vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  return {
    ...real,
    chatJson: vi.fn(async (o: { system: string; user: string }, schema: { parse: (x: unknown) => unknown }) => {
      model.asked.push({ system: o.system, user: o.user });
      return schema.parse({ issues: [] });
    }),
    // The verifier (compile/write/verify.ts, verify): every line it is shown passes, quoting its passage.
    chat: vi.fn(async (o: { system: string; user: string }) => {
      model.asked.push({ system: o.system, user: o.user });
      const shown = [...o.user.slice(o.user.lastIndexOf('[글]')).matchAll(/^L(\d+)/gm)].map((m) => Number(m[1]));
      return {
        text: JSON.stringify({
          lines: shown.map((line) => ({
            line,
            verdict: 'ok',
            kind: 'fact',
            quotes: [{ s: 1, quote: '보고는 매일 한다' }],
          })),
        }),
        truncated: false,
      };
    }),
  };
});

const {
  ALL_STARTS,
  claimPlan,
  discoveryChoice,
  leaningNumbers,
  organiseParams,
  reviewFit,
  reviewParams,
  styleKey,
  writerStyle,
} = await import('../src/agents/params.ts');
const P = await import('../src/agents/profiles.ts');
const { overDaily } = await import('../src/agents/current.ts');
const { restingWhy } = await import('../src/agents/dispatch.ts');
const { START_ORDER } = await import('../src/compile/discover.ts');
const { DEFAULT_PARAMS, cleanParams } = await import('../src/compile/discovery-params.ts');
const { SHARED_PASSAGES_MIN, SHARED_PASSAGES_SHARE } = await import('../src/compile/resolve.ts');
const { BAND } = await import('../src/tasks/schedule.ts');
const { atSeat } = await import('../src/agents/activity.ts');
const { verify } = await import('../src/compile/write/verify.ts');

const fields = (key: string) => P.presetFields(P.presetOf(key)!, key, '');
const agent = (
  over: Partial<import('../src/agents/profiles.ts').Profile> = {},
): import('../src/agents/profiles.ts').Profile => ({
  id: 'edp_x',
  version: 1,
  status: 'active',
  pause_mode: 'after_task',
  preset: null,
  is_default: false,
  ...fields('general'),
  ...over,
});

/** Every profile of a wiki editor the choices allow: 3^9 of them (the blog's and the community's leanings in the middle). */
function* everyDisposition(): Generator<import('../src/agents/profiles.ts').Dispositions> {
  const keys = [...P.KIND_TRAITS.wiki];
  const at = keys.map(() => 0);
  for (;;) {
    yield { ...P.NEUTRAL, ...Object.fromEntries(keys.map((k, i) => [k, P.DISPOSITION_CHOICES[k][at[i]!]])) } as never;
    let i = 0;
    while (i < keys.length && ++at[i]! === 3) at[i++] = 0;
    if (i === keys.length) return;
  }
}

describe('the middle choices', () => {
  it('give no parameters at all, so every code path runs as before agents had profiles', () => {
    const plan = claimPlan(agent(), BAND);
    expect(plan.windows).toEqual([]);
    expect(plan.concurrent).toBe(0);
    expect(discoveryChoice(P.NEUTRAL)).toEqual({ params: {}, starts: undefined });
    expect(writerStyle(agent())).toBeNull();
    expect(styleKey(null)).toBeNull();
    // The organiser's middle is the merge rule of compile/resolve.ts.
    expect(organiseParams(P.NEUTRAL)).toMatchObject({
      nameNear: 0.35,
      sharedMin: SHARED_PASSAGES_MIN,
      sharedShare: SHARED_PASSAGES_SHARE,
    });
  });
});

describe('choosing work', () => {
  it('prefers, by disposition, the work each example profile is for', () => {
    const windows = (key: string) => claimPlan(agent(fields(key)), BAND).windows.map((w) => w.name);
    expect(windows('general')).toEqual([]);
    expect(windows('counter')).toEqual(['review']);
    expect(windows('explorer')).toEqual(['fresh', 'discover']);
    // Every example may now be given any work (the editor-in-chief narrows it): consolidation prefers organising too.
    expect(windows('synthesiser')).toEqual(['upkeep', 'organise']);
    expect(windows('organiser')).toEqual(['upkeep', 'organise']);
    expect(windows('updater')).toEqual(['fresh']);
  });

  it('never puts a preference at or ahead of what a person ordered or a page wrong until rewritten', () => {
    for (const d of everyDisposition()) {
      for (const w of claimPlan(agent({ dispositions: d, roles: [...P.ROLES] }), BAND).windows) {
        expect(w.from).toBeGreaterThan(BAND.correct);
        expect(w.to).toBeGreaterThanOrEqual(w.from);
      }
    }
  });

  it('takes only the kinds of work its roles allow', () => {
    // An agent an administrator fixed to its roles; an example is given all of them. Reviewing takes doubting what
    // new material bears on (a turn in a challenge, knowledge/debate.ts) with it.
    expect(claimPlan(agent({ ...fields('verifier'), kind: 'wiki', roles: ['review', 'reply'] }), BAND).kinds).toEqual([
      'review',
      'challenge',
      'reply',
    ]);
    expect(claimPlan(agent(fields('explorer')), BAND).kinds.sort()).toEqual([...P.EDITORIAL_KINDS].sort());
  });

  it('rests while paused, out of hours, or over its own daily limits', () => {
    const noon = new Date(2026, 11, 8, 12, 0);
    expect(restingWhy(agent(), noon, undefined)).toBeNull();
    expect(restingWhy(agent({ status: 'paused' }), noon, undefined)).toBe('paused');
    expect(restingWhy(agent({ hours: { from: '22:00', to: '06:00', days: [] } }), noon, undefined)).toBe('hours');
    const limited = agent({ limits: { ...P.DEFAULT_LIMITS, tokensPerDay: 1000, callsPerDay: 10 } });
    expect(restingWhy(limited, noon, { tokens: 999, calls: 9 })).toBeNull();
    expect(restingWhy(limited, noon, { tokens: 1000, calls: 1 })).toBe('tokens');
    expect(overDaily(limited, { tokens: 1, calls: 10 })).toBe('calls');
    expect(overDaily(agent(), { tokens: 10 ** 9, calls: 10 ** 6 })).toBeNull();
  });
});

describe('looking for topics', () => {
  it('lists the start points of discovery in its own order', () => {
    expect(ALL_STARTS).toEqual(START_ORDER);
    expect(discoveryChoice({ ...P.NEUTRAL, counter: 'low' }).starts).toEqual(
      START_ORDER.filter((s) => s !== 'conflict'),
    );
  });

  it('looks wider or closer by disposition', () => {
    expect(discoveryChoice({ ...P.NEUTRAL, explore: 'high' }).params).toEqual({ breadth: 2, closeness: 0.68 });
    expect(discoveryChoice({ ...P.NEUTRAL, unfamiliar: 'low' })).toEqual({
      params: { unfamiliar: 0 },
      starts: START_ORDER.filter((s) => !['under_used', 'isolated', 'sample'].includes(s)),
    });
    expect(discoveryChoice({ ...P.NEUTRAL, assertive: 'cautious' }).params).toEqual({ assertiveness: 0.75 });
    expect(discoveryChoice({ ...P.NEUTRAL, focus: 'consolidate' }).starts).not.toContain('new_material');
  });

  it('cannot lower what a new page needs to stand, under any disposition', () => {
    const allowed = new Set(['breadth', 'closeness', 'unfamiliar', 'assertiveness', 'extendOverlap']);
    for (const d of everyDisposition()) {
      const { params, starts } = discoveryChoice(d);
      for (const k of Object.keys(params)) expect(allowed.has(k)).toBe(true);
      const used = cleanParams({ ...DEFAULT_PARAMS, ...params });
      expect(used.minSources).toBe(DEFAULT_PARAMS.minSources);
      expect(used).toEqual(cleanParams(used));
      // Some start point is always left to look from.
      expect(starts === undefined || starts.length > 0).toBe(true);
    }
  });
});

describe('writing and reviewing', () => {
  it('changes how a page is written only in reader level, length and wording', () => {
    const s = writerStyle(agent(fields('explainer')));
    expect(s).toEqual({ reader: 'newcomer', length: 'detailed', note: '' });
    expect(Object.keys(writerStyle(agent({ style_note: 'Short sentences.' }))!).sort()).toEqual([
      'length',
      'note',
      'reader',
    ]);
    // A different style is a different input: the page is not taken for unchanged.
    expect(styleKey(s)).not.toBe(styleKey({ ...s!, length: 'brief' }));
    // The middle choices write as the install always wrote, whatever kind of agent.
    expect(writerStyle(agent({}))).toBeNull();
  });

  it('takes only the work of its kind, whatever roles are asked for', () => {
    // Fixed by an administrator to one kind: only that kind's roles. Given its work by the editor-in-chief: any.
    const base = { ...fields('general'), kind: 'wiki' as const, roles: [...P.KIND_ROLES.wiki] };
    expect(P.cleanFields({ kind: 'blog' }, base)).toMatchObject({ kind: 'blog', roles: ['post', 'reply'] });
    expect(P.cleanFields({ kind: 'community', roles: ['community', 'write'] }, base).roles).toEqual(['community']);
    expect(() => P.cleanFields({ roles: ['post'] }, base)).toThrow(P.ProfileInvalid);
    expect(P.cleanFields({ kind: 'any' }, base)).toMatchObject({ kind: 'any' });
    expect(fields('blog_practical')).toMatchObject({ kind: 'any', roles: [...P.ROLES] });
    // Every example is of a kind, and takes only roles of that kind.
    for (const p of P.PRESETS)
      expect(
        p.roles.every((r) => P.KIND_ROLES[p.kind].includes(r)),
        p.key,
      ).toBe(true);
    expect(P.kindOfRole('post')).toBe('blog');
    expect(P.kindOfRole('community')).toBe('community');
    expect(P.kindOfRole('review')).toBe('wiki');
  });

  it('searches harder for counter-evidence and suits counter reviews better as `counter` rises', () => {
    expect(reviewParams({ ...P.NEUTRAL, counter: 'low' }).searchesPerClaim).toBe(0);
    expect(reviewParams({ ...P.NEUTRAL, counter: 'high' })).toMatchObject({ searchesPerClaim: 2, searchedClaims: 12 });
    expect(reviewParams({ ...P.NEUTRAL, assertive: 'cautious' }).holdOnMinor).toBe(true);
    expect(reviewFit(fields('counter').dispositions).counter).toBeGreaterThan(
      reviewFit(fields('verifier').dispositions).counter,
    );
    expect(reviewFit(fields('verifier').dispositions).verify).toBeGreaterThan(reviewFit(P.NEUTRAL).verify);
  });

  it('asks the verifier exactly the same thing whoever wrote the page', async () => {
    const ev = [
      {
        id: 'seg_a',
        document_id: 'doc_a',
        label: '제1조',
        path: [],
        text: '보고는 매일 한다.',
        shown: '보고는 매일 한다.',
        tokens: 8,
        role: 'current' as const,
      },
    ];
    const docs = new Map([
      [
        'doc_a',
        {
          id: 'doc_a',
          title: '규정',
          audience_id: 'aud_all',
          level: 0,
          rule_no: null,
          issuer: null,
          issued: null,
          revision_kind: null,
        },
      ],
    ]);
    const lines = ['보고는 매일 한다. [@seg_a]'];
    const ask = (profile: { id: string; version: number } | null) =>
      atSeat(
        'agt_01',
        'task_1',
        () => verify(lines, '보고는 매일 한다. [@seg_a]', ev, docs, new Set(), 'task_1'),
        profile,
      );
    model.asked = [];
    await ask(null);
    await ask({ id: 'edp_explainer', version: 3 });
    await ask({ id: 'edp_counter', version: 1 });
    expect(model.asked).toHaveLength(3);
    expect(new Set(model.asked.map((a) => JSON.stringify(a))).size).toBe(1);
  });
});

describe('the numbers a leaning sets, as people read them', () => {
  it('are the ones the work uses, the wiki’s own where a middle choice sets none', () => {
    expect(leaningNumbers(P.NEUTRAL, DEFAULT_PARAMS)).toEqual({
      explore: { breadth: 1, closeness: 0.72 },
      unfamiliar: { picks: 1 },
      assertive: { confidence: 0.6, holdOnMinor: false },
      counter: { searchesPerClaim: 1, searchedClaims: 6, conflictStarts: true },
      extend: { overlap: 0.75 },
      merge: { nameNear: 0.35, sharedShare: 0.5 },
    });
    // A wiki that asks for more confidence: the middle shows it, a choice of the profile's own does not.
    const wiki = cleanParams({ assertiveness: 0.55, extendOverlap: 0.6 });
    expect(leaningNumbers(P.NEUTRAL, wiki)).toMatchObject({
      assertive: { confidence: 0.55 },
      extend: { overlap: 0.6 },
    });
    expect(leaningNumbers({ ...P.NEUTRAL, assertive: 'cautious', extend: 'extend' }, wiki)).toMatchObject({
      assertive: { confidence: 0.75, holdOnMinor: true },
      extend: { overlap: 0.5 },
    });
    expect(leaningNumbers(fields('explorer').dispositions, DEFAULT_PARAMS)).toMatchObject({
      explore: { breadth: 2, closeness: 0.68 },
      unfamiliar: { picks: 3 },
      counter: { searchesPerClaim: 0, conflictStarts: false },
      extend: { overlap: 1 },
    });
    expect(leaningNumbers(fields('organiser').dispositions, DEFAULT_PARAMS).merge).toEqual({
      nameNear: 0.3,
      sharedShare: 0.34,
    });
  });

  it('agree with the parameters of every profile the choices allow', () => {
    for (const d of everyDisposition()) {
      const n = leaningNumbers(d, DEFAULT_PARAMS);
      const looking = cleanParams({ ...DEFAULT_PARAMS, ...discoveryChoice(d).params });
      expect([n.explore.breadth, n.unfamiliar.picks, n.assertive.confidence, n.extend.overlap]).toEqual([
        looking.breadth,
        looking.unfamiliar,
        looking.assertiveness,
        looking.extendOverlap,
      ]);
      expect(n.counter.searchesPerClaim).toBe(reviewParams(d).searchesPerClaim);
      expect(n.merge.nameNear).toBe(organiseParams(d).nameNear);
    }
  });
});

describe('a profile as an administrator sends it', () => {
  const base = fields('general');

  it('keeps what is valid, takes the rest from the version before, and ignores keys it does not know', () => {
    const out = P.cleanFields(
      { name: '  Reviewer  ', dispositions: { counter: 'high', verify: 'off' }, minSources: 0, evidence: 'none' },
      base,
    );
    expect(out.name).toBe('Reviewer');
    expect(out.dispositions).toEqual({ ...P.NEUTRAL, counter: 'high' });
    expect(Object.keys(out).sort()).toEqual(Object.keys(base).sort());
  });

  it('refuses what makes no sense, naming the field', () => {
    const why = (raw: unknown) => {
      try {
        P.cleanFields(raw, base);
        return null;
      } catch (e) {
        return `${(e as InstanceType<typeof P.ProfileInvalid>).field}:${(e as InstanceType<typeof P.ProfileInvalid>).why}`;
      }
    };
    expect(why({ name: '' })).toBe('name:required');
    expect(why({ name: 'x'.repeat(P.MAX.name + 1) })).toBe('name:tooLong');
    expect(why({ dispositions: { explore: 'extreme' } })).toBe('dispositions.explore:choice');
    expect(why({ roles: [] })).toBe('roles:roles');
    expect(why({ roles: ['publish'] })).toBe('roles:choice');
    expect(why({ limits: { reviewRounds: 9 } })).toBe('limits.reviewRounds:range');
    expect(why({ limits: { tokensPerDay: -1 } })).toBe('limits.tokensPerDay:range');
    expect(why({ hours: { from: '25:00', to: '06:00' } })).toBe('hours:format');
    expect(why({ scope: { languages: ['korean language'] } })).toBe('scope.languages:format');
    expect(why({ tools: { publish: 'always' } })).toBe('tools.publish:choice');
  });

  it('accepts every example as it is worded in every language, so an agent made from one can be saved again', async () => {
    const { presetWords } = await import('../src/agents/store.ts');
    for (const locale of ['en', 'ko'] as const)
      for (const preset of P.PRESETS) {
        const w = presetWords(preset.key, locale);
        const made = P.presetFields(preset, w.name, w.intro);
        expect(
          P.cleanFields(
            {
              name: made.name,
              intro: made.intro,
              roles: made.roles,
              dispositions: made.dispositions,
              tools: made.tools,
            },
            made,
          ),
          `${locale} ${preset.key}`,
        ).toEqual(made);
      }
  });

  it('reads back what it exports, and nothing else', () => {
    const p = agent({ ...fields('counter'), name: 'Counter', limits: { ...P.DEFAULT_LIMITS, reviewRounds: 3 } });
    const file = JSON.parse(JSON.stringify(P.exportFile(p)));
    const back = P.importFile(file, base);
    expect(back.preset).toBeNull();
    expect(back.fields).toEqual(P.fieldsOf(p));
    expect(() => P.importFile({ ...file, format: 'other/1' }, base)).toThrow(P.ProfileInvalid);
  });

  it('works in its hours, overnight shifts and days included', () => {
    const at = (d: number, h: number, m = 0) => new Date(2026, 11, 6 + d, h, m); // 2026-12-06 is a Sunday
    const day = { from: '09:00', to: '18:00', days: [1, 2, 3, 4, 5] };
    expect(P.withinHours(day, at(1, 9))).toBe(true);
    expect(P.withinHours(day, at(1, 18))).toBe(false);
    expect(P.withinHours(day, at(0, 12))).toBe(false);
    const night = { from: '22:00', to: '06:00', days: [5] };
    expect(P.withinHours(night, at(5, 23))).toBe(true);
    // Saturday 03:00 belongs to Friday's shift.
    expect(P.withinHours(night, at(6, 3))).toBe(true);
    expect(P.withinHours(night, at(6, 23))).toBe(false);
    expect(P.withinHours(null, at(3, 3))).toBe(true);
  });
});
