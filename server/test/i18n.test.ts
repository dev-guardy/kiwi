import { describe, expect, it } from 'vitest';
import { NEUTRAL, type Profile } from '../src/agents/profiles.ts';
import { type OfficeRaw, viewOf } from '../src/agents/view.ts';
import type { Viewer } from '../src/auth/acl.ts';
import { localeOf, translator } from '../src/i18n/index.ts';

describe('localeOf', () => {
  it('prefers an explicit language', () => {
    expect(localeOf('ko-KR,ko;q=0.9', 'en')).toBe('en');
    expect(localeOf(undefined, 'ko-KR')).toBe('ko');
  });

  it('reads Accept-Language by weight, then by order', () => {
    expect(localeOf('fr-FR,ko;q=0.8,en;q=0.9')).toBe('en');
    expect(localeOf('ko-KR,ko;q=0.9,en-US;q=0.8')).toBe('ko');
    expect(localeOf('en;q=0,ko;q=0.1')).toBe('ko');
  });

  it('falls back to the deployment default for a language it does not have', () => {
    const fallback = localeOf(undefined);
    expect(localeOf('fr,de;q=0.5')).toBe(fallback);
    expect(localeOf('', 'xx')).toBe(fallback);
  });
});

describe('translator', () => {
  it('picks the singular only where the language has one', () => {
    expect(translator('en').n('office.fact.pictures', 1)).toBe('1 picture');
    expect(translator('en').n('office.fact.pictures', 1200)).toBe('1,200 pictures');
    expect(translator('ko').n('office.fact.pictures', 1)).toBe('그림 1장');
    expect(translator('en').n('office.fact.revision', 1)).toBe('revision 1');
  });

  it('puts the particle a Korean name takes after the mark that closes it', () => {
    const t = translator('ko');
    expect(t('admin.agent.taken', { name: '가람' })).toMatch(/^‘가람’은 이미/);
    expect(t('admin.agent.taken', { name: '누리' })).toMatch(/^‘누리’는 이미/);
    expect(t('admin.agent.off', { name: '누리' })).toMatch(/^누리는 지금/);
  });
});

describe('the office in a viewer’s language', () => {
  const guard = {
    subject_type: 'document' as const,
    subject_id: 'doc_1',
    subject_title: '당직근무 규정',
    required_audiences: ['aud_staff'],
    level: 0,
  };
  const raw: OfficeRaw = {
    agents: [
      {
        ...guard,
        id: 'agt_1',
        seat: 1,
        name: 'Agent 1',
        look: { skin: 0, hair: 0, hairColor: 0, top: 0, extra: 0 },
        enabled: true,
        live: true,
        state: 'reading',
        progress_done: null,
        progress_total: null,
        since: new Date(0),
        done_today: 0,
        ordered: false,
        orders_waiting: 0,
      },
    ],
    feed: [
      {
        ...guard,
        id: '2',
        at: new Date(0),
        agent_id: 'agt_1',
        agent_name: 'Agent 1',
        verb: 'read',
        facts: [
          ['segments', 12],
          ['pictures', 1],
        ],
      },
      {
        ...guard,
        subject_type: null,
        subject_id: null,
        subject_title: null,
        id: '1',
        at: new Date(0),
        agent_id: 'agt_1',
        agent_name: 'Agent 1',
        verb: 'patrolled',
        facts: [['clear']],
      },
    ],
    queue: [{ kind: 'write', waiting: 3, running: 1 }],
    at: new Date(0),
  };
  const viewer = (audiences: string[]): Viewer =>
    ({ userId: 'usr_1', isAdmin: false, guest: false, clearance: 0, audiences }) as unknown as Viewer;

  it('names the subject to those who may read it', () => {
    const en = viewOf(raw, viewer(['aud_staff']), 'en');
    expect(en.agents[0]!.label).toBe('Reading “당직근무 규정”');
    expect(en.feed[0]!.text).toBe('Read “당직근무 규정” · 12 passages · 1 picture');
    expect(en.feed[1]!.text).toBe('Finished a patrol · nothing to report');
    expect(en.queue!.by_kind[0]!.label).toBe('Writing');
    const ko = viewOf(raw, viewer(['aud_staff']), 'ko');
    expect(ko.agents[0]!.label).toBe('‘당직근무 규정’ 읽는 중');
    expect(ko.feed[0]!.text).toBe('‘당직근무 규정’ 읽음 · 근거 구간 12개 · 그림 1장');
  });

  it('calls a runner never named by its seat in the reader’s language, and one given a name by that name', () => {
    expect(viewOf(raw, viewer(['aud_staff']), 'en').agents[0]!.name).toBe('Runner 1');
    expect(viewOf(raw, viewer(['aud_staff']), 'ko').agents[0]!.name).toBe('실행기 1');
    expect(viewOf(raw, viewer(['aud_staff']), 'en').feed[0]!.agent_name).toBe('Runner 1');
    const named = {
      ...raw,
      agents: [{ ...raw.agents[0]!, name: 'Desk' }],
      feed: raw.feed.map((e) => ({ ...e, agent_name: 'Desk' })),
    };
    expect(viewOf(named, viewer(['aud_staff']), 'ko').agents[0]!.name).toBe('Desk');
    expect(viewOf(named, viewer(['aud_staff']), 'ko').feed[0]!.agent_name).toBe('Desk');
  });

  it('never puts the title in what others are told', () => {
    for (const locale of ['en', 'ko'] as const) {
      const seen = viewOf(raw, viewer([]), locale);
      expect(JSON.stringify(seen)).not.toContain('당직근무');
      expect(seen.agents[0]!.restricted).toBe(true);
    }
    expect(viewOf(raw, viewer([]), 'en').agents[0]!.label).toBe('Reading a restricted source');
    // What came of restricted work is not told either.
    expect(viewOf(raw, viewer([]), 'en').feed[0]!.text).toBe('Read a restricted source');
  });

  it('tells nobody outside a space that there is work in it, an administrator who reads everything included', () => {
    const inside = { ...raw, agents: [{ ...raw.agents[0]!, required_audiences: ['spa_1'] }] };
    inside.feed = raw.feed.map((e) => ({ ...e, required_audiences: ['spa_1'] }));
    for (const who of [viewer(['aud_staff']), { ...viewer([]), isAdmin: true, readsAll: true } as Viewer]) {
      const seen = viewOf(inside, who, 'en');
      expect(seen.agents[0]).toMatchObject({ label: 'Reading', subject: null, restricted: false, task: null });
      expect(seen.feed.map((e) => e.text)).toEqual(['Finished a patrol · nothing to report']);
    }
  });

  it('does not tell a guest that restricted work exists, nor how much work there is', () => {
    const guest = { ...viewer([]), userId: null, guest: true } as unknown as Viewer;
    const seen = viewOf(raw, guest, 'en');
    expect(JSON.stringify(seen)).not.toMatch(/당직근무|"restricted":true|restricted (document|source)/);
    expect(seen.agents[0]).toMatchObject({
      state: 'reading',
      label: 'Reading',
      restricted: false,
      subject: null,
      progress: null,
      done_today: null,
      orders_waiting: null,
    });
    expect(seen.feed.map((f) => f.text)).toEqual(['Finished a patrol · nothing to report']);
    expect(seen.queue).toBeNull();
    // A guest who may read the subject is told it as anyone else is.
    const open = viewOf(raw, { ...guest, audiences: ['aud_staff'] } as unknown as Viewer, 'en');
    expect(open.agents[0]!.label).toBe('Reading “당직근무 규정”');
    expect(open.feed).toHaveLength(2);
  });
});

describe('the agents in the office', () => {
  const look = { skin: 0, hair: 0, hairColor: 0, top: 0, extra: 0 };
  const closed = {
    subject_type: 'article' as const,
    subject_id: 'art_1',
    subject_title: '당직근무',
    required_audiences: ['aud_staff'],
    level: 0,
  };
  const none = { subject_type: null, subject_id: null, subject_title: null, required_audiences: [], level: 0 };
  const seat = {
    ...closed,
    seat: 1,
    look,
    enabled: true,
    live: true,
    progress_done: 2,
    progress_total: 5,
    since: new Date(0),
    done_today: 4,
    ordered: false,
    orders_waiting: 0,
  };
  const profile = (id: string, name: string, over: Partial<Profile> = {}) => ({
    id,
    version: 1,
    name,
    icon: 'pen',
    intro: '',
    is_default: id === 'edp_general',
    kind: 'wiki' as Profile['kind'],
    roles: ['write'] as Profile['roles'],
    dispositions: { ...NEUTRAL },
    status: 'active' as const,
    pause_mode: 'after_task' as const,
    ...over,
  });
  const raw: OfficeRaw = {
    agents: [
      {
        ...seat,
        id: 'agt_01',
        name: 'Agent 1',
        state: 'writing',
        profile_id: 'edp_general',
        task_kind: 'write',
        task_started: new Date(1000),
        chosen: { by: 'preference', window: 'fresh' },
      },
      {
        ...seat,
        ...none,
        id: 'agt_02',
        seat: 2,
        name: 'Agent 2',
        state: 'indexing',
        profile_id: null,
        task_kind: 'index_document',
        task_started: new Date(1000),
        chosen: null,
      },
    ],
    feed: [
      {
        ...closed,
        id: '3',
        at: new Date(0),
        agent_id: 'agt_01',
        agent_name: 'Agent 1',
        profile_id: 'edp_general',
        editor_name: '일반 편집',
        verb: 'failed',
        facts: null,
      },
      {
        ...closed,
        id: '2',
        at: new Date(0),
        agent_id: 'agt_01',
        agent_name: 'Agent 1',
        profile_id: 'edp_general',
        editor_name: '일반 편집',
        verb: 'wrote',
        facts: [
          ['evidence', 3],
          ['revision', 2],
        ],
      },
      {
        ...none,
        id: '1',
        at: new Date(0),
        agent_id: 'agt_02',
        agent_name: 'Agent 2',
        profile_id: null,
        editor_name: null,
        verb: 'patrolled',
        facts: [['clear']],
      },
    ],
    queue: [{ kind: 'write', waiting: 3, running: 1 }],
    editors: [
      { profile: profile('edp_general', '일반 편집'), resting: null },
      {
        profile: profile('edp_counter', '반론 검토', {
          roles: ['review'],
          dispositions: { ...NEUTRAL, counter: 'high', assertive: 'cautious' },
        }),
        resting: 'tokens',
      },
      { profile: profile('edp_night', '야간 정리', { status: 'paused', pause_mode: 'now' }), resting: 'paused' },
    ],
    rounds: [{ profile_id: 'edp_counter', kind: 'discover', started_at: new Date(2000), chosen: { by: 'queue' } }],
    at: new Date(0),
  };
  const member = (audiences: string[]): Viewer =>
    ({ userId: 'usr_1', isAdmin: false, guest: false, clearance: 0, audiences }) as unknown as Viewer;
  const guest = { ...member([]), userId: null, guest: true } as unknown as Viewer;

  it('names the agent each runner works as, and each feed line', () => {
    const seen = viewOf(raw, member(['aud_staff']), 'en');
    expect(seen.agents.map((a) => a.editor_id)).toEqual(['edp_general', null]);
    expect(seen.agents[0]!.task).toEqual({
      kind: 'write',
      started_at: new Date(1000).toISOString(),
      why: 'preference',
      window: 'fresh',
    });
    expect(seen.editors.map((e) => [e.id, e.seats, e.resting, e.status])).toEqual([
      ['edp_general', ['agt_01'], null, 'active'],
      ['edp_counter', [], 'tokens', 'active'],
      ['edp_night', [], 'paused', 'paused'],
    ]);
    // A round of looking for topics says nothing at its seat; it is still the agent's work now.
    expect(seen.editors[1]!.rounds).toEqual([
      { kind: 'discover', started_at: new Date(2000).toISOString(), why: 'queue', window: null },
    ]);
    expect(seen.editors[1]!.leans).toEqual([
      ['assertive', 'cautious'],
      ['counter', 'high'],
    ]);
    expect(seen.feed.map((f) => [f.editor_name, f.revision])).toEqual([
      ['일반 편집', null],
      ['일반 편집', 2],
      [null, null],
    ]);
  });

  it('tells a member who may not read the page that it is restricted, and no more', () => {
    const seen = viewOf(raw, member([]), 'en');
    expect(JSON.stringify(seen)).not.toContain('당직근무');
    expect(seen.agents[0]).toMatchObject({
      editor_id: 'edp_general',
      restricted: true,
      task: { kind: 'write', why: 'preference' },
    });
    expect(seen.feed[1]).toMatchObject({ text: 'Rewrote a restricted page', revision: null, restricted: true });
    expect(seen.editors[1]!.resting).toBe('tokens');
  });

  it('tells a guest neither of restricted work nor of limits that count it', () => {
    const seen = viewOf(raw, guest, 'en');
    expect(JSON.stringify(seen)).not.toMatch(/당직근무|"restricted":true|restricted (page|source)/);
    // The runner is at work as the agent; what on, and why, is not said.
    expect(seen.agents[0]).toMatchObject({ editor_id: 'edp_general', label: 'Writing', task: null, progress: null });
    expect(seen.editors.map((e) => e.resting)).toEqual([null, null, 'paused']);
    expect(seen.editors[1]!.rounds).toHaveLength(1);
    // How each leans, in the numbers the work uses: the same for everyone who watches.
    expect(seen.editors[1]!.numbers).toMatchObject({
      assertive: { confidence: 0.75, holdOnMinor: true },
      counter: { searchesPerClaim: 2, searchedClaims: 12 },
    });
    expect(seen.editors[1]!.numbers).toEqual(viewOf(raw, member(['aud_staff']), 'en').editors[1]!.numbers);
    // The failure and the revision were about the restricted page: left out.
    expect(seen.feed.map((f) => f.verb)).toEqual(['patrolled']);
  });

  it('says that every agent rests while the wiki is paused', () => {
    const paused = viewOf(
      { ...raw, pause: { paused: true, at: new Date(0).toISOString(), by: 'usr_9', by_name: 'Kim', reason: 'budget' } },
      member([]),
      'en',
    );
    expect(paused.editors.map((e) => e.resting)).toEqual(['install_paused', 'install_paused', 'install_paused']);
  });
});
