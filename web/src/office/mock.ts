/**
 * A pretend office, for building and looking at the page without a server: `?mock=1`, and by itself
 * in development while the server has no `/api/agents` yet. It speaks exactly the contract in
 * `types.ts`, so nothing else knows the difference. Titles here are made up.
 *
 *   ?mock=1&n=16        how many runners
 *   &e=12               how many agents (six by default: working, looking for topics, paused, off hours, failed)
 *   &admin=1            show what an administrator may do
 *   &paused=1           all AI work paused
 *   &fail=1             make changing the number of runners fail
 *
 * The agents carry the names of the examples an administrator starts from (agents/presets), and
 * the runners are numbered, never named: the room's people are agents, runners are capacity.
 */
import { tNow } from '../i18n';
import type { Key } from '../i18n/locales/en';
import {
  type AgentState,
  type AgentView,
  type Duty,
  type EditorView,
  type FeedItem,
  type FeedVerb,
  type OfficeSnapshot,
  STATE_SAID,
  type Subject,
  type TaskView,
} from './types';

const DOCS = [
  '보안업무 시행 지침',
  '재택근무 운영 규정',
  '차량 운용 지침',
  '비품 관리 규정',
  '직원 교육 계획',
  '정보체계 운영 매뉴얼',
  '시설 안전점검 결과',
  '예산 집행 지침',
  '출장 여비 기준',
  '문서 관리 규정',
];
const ARTICLES = [
  '재택근무',
  '보안 점검 절차',
  '차량 배차',
  '비품 대장',
  '교육 평가',
  '정보보호',
  '안전점검 주기',
  '예산 편성',
  '여비 정산',
  '문서 보존 기간',
];
const KINDS: Array<{ kind: string; label: Key }> = [
  { kind: 'ingest', label: 'mock.kind.ingest' },
  { kind: 'write', label: 'mock.kind.write' },
  { kind: 'amend', label: 'mock.kind.amend' },
  { kind: 'verify', label: 'mock.kind.verify' },
];

/** The examples agents start from, and how each stands when the pretend office opens. */
const PRESETS: Array<{
  key: string;
  roles: string[];
  leans: Array<[string, string]>;
  stands: 'works' | 'round' | 'paused' | 'hours' | 'failed';
}> = [
  { key: 'general', roles: ['write', 'discover', 'review'], leans: [], stands: 'works' },
  {
    key: 'explorer',
    roles: ['discover', 'write'],
    leans: [
      ['explore', 'high'],
      ['unfamiliar', 'high'],
    ],
    stands: 'round',
  },
  {
    key: 'verifier',
    roles: ['review'],
    leans: [
      ['assertive', 'cautious'],
      ['counter', 'high'],
    ],
    stands: 'works',
  },
  {
    key: 'synthesiser',
    roles: ['write'],
    leans: [
      ['length', 'detailed'],
      ['extend', 'extend'],
    ],
    stands: 'paused',
  },
  {
    key: 'organiser',
    roles: ['organise'],
    leans: [
      ['merge', 'merge'],
      ['focus', 'consolidate'],
    ],
    stands: 'hours',
  },
  { key: 'updater', roles: ['write'], leans: [['focus', 'recent']], stands: 'failed' },
];

interface Phase {
  state: AgentState;
  secs: number;
  label: string;
  subject: Subject | null;
  restricted: boolean;
  total: number;
  verb: FeedVerb | null;
  text: string;
  /** The agent it works with in this phase (a doubt raised on another's post, talked over at another's desk). */
  partner?: string | null;
}

interface Sim {
  view: AgentView;
  /** The agent the runner works as in this job; null for the wiki's own work and at rest. */
  editor: MockEditor | null;
  task: TaskView | null;
  phases: Phase[];
  at: number;
  t: number;
  offline: boolean;
  closed: boolean;
}

interface MockEditor {
  id: string;
  name: string;
  intro: string;
  roles: string[];
  leans: Array<[string, string]>;
  stands: (typeof PRESETS)[number]['stands'];
}

export interface MockOffice {
  get(): OfficeSnapshot;
  subscribe(fn: (s: OfficeSnapshot) => void): () => void;
  setCount(n: number): Promise<{ enabled: number }>;
}

export interface MockOptions {
  count?: number;
  editors?: number;
  paused?: boolean;
  admin?: boolean;
  max?: number;
  fail?: boolean;
}

/** Read the mock's settings from the address bar. */
export function mockOptionsFromUrl(search: string, admin: boolean): MockOptions {
  const p = new URLSearchParams(search);
  const n = Number(p.get('n'));
  const e = Number(p.get('e'));
  return {
    count: Number.isFinite(n) && n > 0 ? n : undefined,
    editors: Number.isFinite(e) && e > 0 ? Math.min(40, e) : undefined,
    admin: p.has('admin') ? p.get('admin') === '1' : admin,
    paused: p.get('paused') === '1',
    fail: p.get('fail') === '1',
  };
}

export function createMockOffice(options: MockOptions = {}): MockOffice {
  // Worded in the interface language at the moment a sentence is made, as the server words its own.
  const t = (key: Key, vars?: Record<string, string | number>) => tNow()(key, vars);
  const max = options.max ?? 32;
  let seed = 20261207;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const pick = <V>(list: V[]): V => list[Math.floor(rnd() * list.length)]!;
  const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();

  const doc = (): Subject => {
    const i = int(0, DOCS.length - 1);
    return { type: 'document', id: `doc_mock_${i}`, title: DOCS[i]!, href: `/d/doc_mock_${i}` };
  };
  const article = (): Subject => {
    const i = int(0, ARTICLES.length - 1);
    return { type: 'article', id: `art_mock_${i}`, title: ARTICLES[i]!, href: `/a/art_mock_${i}` };
  };

  const phase = (
    state: AgentState,
    secs: number,
    label: string,
    subject: Subject | null,
    closed: boolean,
    total = 0,
    verb: FeedVerb | null = null,
    text = '',
  ): Phase =>
    closed && subject
      ? {
          state,
          secs,
          label: t(CLOSED_LABEL[state] ?? 'mock.closed.label'),
          subject: null,
          restricted: true,
          total,
          verb,
          text: verb ? t(CLOSED_TEXT[verb] ?? 'mock.closed.text') : '',
        }
      : { state, secs, label, subject, restricted: false, total, verb, text };

  const jobs: Record<string, (closed: boolean) => Phase[]> = {
    ingest(closed) {
      const d = doc();
      const pages = int(12, 48);
      const figs = int(2, 9);
      const out = [
        phase(
          'reading',
          int(9, 15),
          t('mock.reading', { title: d.title }),
          d,
          closed,
          pages,
          'read',
          t('mock.read', { title: d.title, n: pages }),
        ),
      ];
      if (rnd() < 0.6)
        out.push(
          phase(
            'looking',
            int(6, 9),
            t('mock.looking', { title: d.title, n: figs }),
            d,
            closed,
            figs,
            'looked',
            t('mock.looked', { title: d.title, n: figs }),
          ),
        );
      out.push(
        phase(
          'indexing',
          int(4, 6),
          t('mock.indexing', { title: d.title }),
          d,
          closed,
          0,
          'indexed',
          t('mock.indexed', { title: d.title }),
        ),
      );
      return out;
    },
    write(closed) {
      const a = article();
      const sections = int(4, 8);
      return [
        phase(
          'planning',
          int(5, 8),
          t('mock.planning', { title: a.title }),
          a,
          closed,
          0,
          'planned',
          t('mock.planned', { title: a.title }),
        ),
        phase('researching', int(5, 8), t('mock.researching', { title: a.title }), a, closed),
        phase(
          'writing',
          int(11, 17),
          t('mock.writing', { title: a.title }),
          a,
          closed,
          sections,
          'wrote',
          t('mock.wrote', { title: a.title }),
        ),
        phase(
          'verifying',
          int(5, 8),
          t('mock.verifying', { title: a.title }),
          a,
          closed,
          int(12, 40),
          'verified',
          t('mock.verified', { title: a.title }),
        ),
        phase('publishing', int(3, 4), t('mock.publishing', { title: a.title }), a, closed),
      ];
    },
    amend(closed) {
      const d = doc();
      const a = article();
      const lines = int(2, 9);
      return [
        phase(
          'linking',
          int(6, 9),
          t('mock.linking', { title: d.title }),
          d,
          closed,
          0,
          'linked',
          t('mock.linked', { title: d.title, n: lines }),
        ),
        phase(
          'amending',
          int(8, 12),
          t('mock.amending', { title: a.title }),
          a,
          closed,
          lines,
          'amended',
          t('mock.amended', { title: a.title, n: lines }),
        ),
        phase(
          'verifying',
          int(5, 7),
          t('mock.verifying', { title: a.title }),
          a,
          closed,
          int(6, 20),
          'verified',
          t('mock.verifiedAmended', { title: a.title }),
        ),
        phase('publishing', int(3, 4), t('mock.publishing', { title: a.title }), a, closed),
      ];
    },
    // New material read against what is known, a doubt raised at the writer's desk, and settled (server: knowledge/).
    challenge(closed) {
      const d = doc();
      const a = article();
      const n = int(12, 48);
      const writer = pick(editors.filter((e) => e.stands === 'works')).id;
      return [
        phase(
          'comparing',
          int(10, 14),
          t('mock.comparing', { title: d.title }),
          d,
          closed,
          n,
          'reconsidered',
          t('mock.reconsidered', { title: d.title, n }),
        ),
        {
          ...phase(
            'challenging',
            int(9, 12),
            t('mock.challenging', { title: a.title }),
            a,
            closed,
            0,
            'challenged',
            t('mock.challenged', { title: a.title }),
          ),
          partner: writer,
        },
        phase(
          'settling',
          int(7, 10),
          t('mock.settling', { title: a.title }),
          a,
          closed,
          0,
          'settled',
          t('mock.settled', { title: a.title }),
        ),
      ];
    },
    // A second voice in a doubt raised by another, at that one's desk.
    debate(closed) {
      const a = article();
      const raiser = pick(editors.filter((e) => e.stands === 'works')).id;
      return [
        {
          ...phase(
            'debating',
            int(10, 14),
            t('mock.debating', { title: a.title }),
            a,
            closed,
            0,
            'debated',
            t('mock.debated', { title: a.title }),
          ),
          partner: raiser,
        },
      ];
    },
    patrol() {
      const n = int(8, 30);
      return [
        phase('patrolling', int(12, 18), t('mock.patrolling'), null, false, n, 'patrolled', t('mock.patrolled', { n })),
      ];
    },
    rest() {
      return [phase('idle', int(8, 20), t(STATE_SAID.idle), null, false)];
    },
  };

  const queue = KINDS.map((k, i) => ({ ...k, waiting: [14, 6, 3, 2][i]! }));
  const feed: FeedItem[] = [];
  let feedSeq = 0;
  const say = (s: Sim, p: Phase, msAgo = 0) => {
    if (!p.verb) return;
    const ed = s.editor;
    const page = p.subject?.type === 'article' && !p.restricted && (p.verb === 'wrote' || p.verb === 'amended');
    feed.unshift({
      id: `fd_${++feedSeq}`,
      at: iso(msAgo),
      agent_id: s.view.id,
      agent_name: s.view.name,
      editor_id: ed?.id ?? null,
      editor_name: ed?.name ?? null,
      verb: p.verb,
      text: p.text,
      subject: p.subject,
      restricted: p.restricted,
      revision: page ? int(2, 9) : null,
    });
    if (feed.length > 40) feed.length = 40;
  };

  // The agents: the examples in order, then again with a number, as a copy is named.
  const editors: MockEditor[] = Array.from({ length: options.editors ?? PRESETS.length }, (_, i) => {
    const pr = PRESETS[i % PRESETS.length]!;
    const round = Math.floor(i / PRESETS.length);
    const name = t(`mock.editor.${pr.key}` as Key);
    return {
      id: `edp_mock_${i}`,
      name: round ? `${name} ${round + 1}` : name,
      intro: t(`mock.editor.${pr.key}.intro` as Key),
      roles: pr.roles,
      leans: pr.leans,
      stands: round ? 'works' : pr.stands,
    };
  });
  const openedAt = iso(int(3, 9) * 60_000);
  let turn = 0;
  /** Who takes the next job of this kind: the agents that may, in turn. */
  const takerFor = (kind: string): MockEditor | null => {
    const role =
      kind === 'amend'
        ? ['write', 'review']
        : kind === 'challenge' || kind === 'debate'
          ? ['review', 'write']
          : ['write'];
    const may = editors.filter((e) => e.stands === 'works' && e.roles.some((r) => role.includes(r)));
    return may.length && !options.paused ? may[turn++ % may.length]! : null;
  };

  /** Editorial work is done as an agent; reading files and the patrol are the wiki's own. */
  const assign = (s: Sim, kind: string): string => {
    s.editor = null;
    s.task = null;
    if (kind !== 'write' && kind !== 'amend' && kind !== 'challenge' && kind !== 'debate')
      return options.paused ? 'rest' : kind;
    const ed = takerFor(kind);
    if (!ed) return 'rest';
    s.editor = ed;
    s.task = {
      kind: 'write',
      started_at: iso(),
      why: rnd() < 0.2 ? 'order' : ed.leans.some(([d]) => d === 'focus') ? 'preference' : 'queue',
      window: ed.leans.some(([d, c]) => d === 'focus' && c === 'recent') ? 'fresh' : null,
    };
    if (s.task.why === 'preference' && !s.task.window) s.task.why = 'queue';
    return kind;
  };

  const nextJob = (s: Sim): void => {
    const waiting = queue.reduce((a, q) => a + q.waiting, 0);
    let kind = 'rest';
    const r = rnd();
    if (waiting > 0 && r < 0.78) {
      const q = pick(queue.filter((k) => k.waiting > 0));
      q.waiting--;
      kind = q.kind === 'verify' ? 'amend' : q.kind;
    } else if (r < 0.86) kind = 'patrol';
    else if (r < 0.94) kind = 'challenge';
    else kind = 'debate';
    kind = assign(s, kind);
    s.phases = jobs[kind]!(s.closed || rnd() < 0.05);
    s.at = 0;
    s.t = 0;
  };

  const show = (s: Sim): void => {
    const v = s.view;
    if (s.offline) {
      v.state = 'offline';
      v.label = t(STATE_SAID.offline);
      v.subject = null;
      v.restricted = false;
      v.progress = null;
      v.editor_id = null;
      v.task = null;
      return;
    }
    const p = s.phases[s.at]!;
    if (v.state !== p.state || v.label !== p.label) v.since = iso(s.t * 1000);
    const busy = p.state !== 'idle';
    v.editor_id = busy ? (s.editor?.id ?? null) : null;
    v.task = busy && s.task ? { ...s.task, started_at: s.task.started_at } : null;
    v.state = p.state;
    v.label = p.label;
    v.subject = p.subject;
    // Whom it works with, never itself.
    v.partner = busy && p.partner && p.partner !== s.editor?.id ? p.partner : null;
    v.restricted = p.restricted;
    v.progress =
      p.total > 0 && p.state !== 'patrolling'
        ? { done: Math.min(p.total, Math.floor((p.total * s.t) / p.secs)), total: p.total }
        : null;
  };

  // The first look should show a bit of everything.
  const OPENING: Array<[string, AgentState]> = [
    ['write', 'writing'],
    ['challenge', 'comparing'],
    ['challenge', 'challenging'],
    ['debate', 'debating'],
    ['ingest', 'reading'],
    ['rest', 'idle'],
    ['write', 'researching'],
    ['amend', 'amending'],
    ['ingest', 'looking'],
    ['amend', 'linking'],
    ['ingest', 'indexing'],
    ['patrol', 'patrolling'],
    ['write', 'publishing'],
    ['rest', 'idle'],
    ['ingest', 'reading'],
    ['write', 'verifying'],
  ];

  const sims: Sim[] = [];
  const add = (opening: boolean): void => {
    const seat = sims.length + 1;
    const view: AgentView = {
      id: `agt_${String(seat).padStart(2, '0')}`,
      seat,
      name: t('office.card.seat', { n: seat }),
      state: 'idle',
      label: '',
      subject: null,
      restricted: false,
      progress: null,
      since: iso(),
      done_today: int(0, 24),
    };
    const s: Sim = { view, editor: null, task: null, phases: [], at: 0, t: 0, offline: false, closed: seat === 3 };
    if (opening) {
      const [wanted, state0] = OPENING[(seat - 1) % OPENING.length]!;
      const kind = assign(s, wanted);
      const state = kind === wanted ? state0 : 'idle';
      let tries = 0;
      do s.phases = jobs[kind]!(s.closed);
      while (!s.phases.some((p) => p.state === state) && ++tries < 20);
      s.at = Math.max(
        0,
        s.phases.findIndex((p) => p.state === state),
      );
      s.t = s.phases[s.at]!.secs * (0.15 + rnd() * 0.5);
      for (let i = 0; i < s.at; i++) say(s, s.phases[i]!, int(20, 600) * 1000);
    } else nextJob(s);
    sims.push(s);
    show(s);
  };

  const first = Math.max(1, Math.min(max, options.count ?? 6));
  for (let i = 0; i < first; i++) add(true);
  // In a big office one seat has nobody behind it.
  if (first >= 8) {
    sims[5]!.offline = true;
    show(sims[5]!);
  }
  // The agent that failed last did so a little while ago, and has done nothing since.
  for (const ed of editors.filter((e) => e.stands === 'failed')) {
    const a = article();
    feed.push({
      id: `fd_${++feedSeq}`,
      at: iso(int(4, 12) * 60_000),
      agent_id: sims[0]!.view.id,
      agent_name: sims[0]!.view.name,
      editor_id: ed.id,
      editor_name: ed.name,
      verb: 'failed',
      text: t('mock.failed', { title: a.title }),
      subject: a,
      restricted: false,
      revision: null,
    });
  }
  feed.sort((a, b) => (a.at < b.at ? 1 : -1));
  const pausedAt = iso(int(10, 40) * 60_000);

  // What each agent did lately, by kind of work, and what its temperament reaches for: any agent does any work.
  const WORK: Duty[] = ['write', 'review', 'discover', 'organise', 'post', 'visit'];
  const lately = new Map(
    editors.map((e) => [
      e.id,
      Object.fromEntries(WORK.filter(() => int(0, 2) > 0).map((d) => [d, int(1, 14)])) as Partial<Record<Duty, number>>,
    ]),
  );
  const leansTo = (e: MockEditor): Duty[] => {
    const own = e.roles.filter((r): r is Duty => (WORK as string[]).includes(r));
    return (own.length ? own : WORK).slice(0, 2);
  };

  const editorViews = (): EditorView[] =>
    editors.map((e, i) => ({
      id: e.id,
      name: e.name,
      icon: 'pen',
      intro: e.intro,
      is_default: i === 0,
      roles: e.roles,
      leans: e.leans,
      status: e.stands === 'paused' ? 'paused' : 'active',
      pause_mode: 'after_task',
      resting: options.paused
        ? 'install_paused'
        : e.stands === 'paused'
          ? 'paused'
          : e.stands === 'hours'
            ? 'hours'
            : null,
      seats: sims.filter((s) => s.view.editor_id === e.id).map((s) => s.view.id),
      rounds:
        e.stands === 'round' && !options.paused
          ? [{ kind: 'discover', started_at: openedAt, why: 'preference', window: 'discover' }]
          : [],
      leans_to: leansTo(e),
      lately: lately.get(e.id) ?? null,
    }));

  const snapshot = (): OfficeSnapshot => ({
    agents: sims.map((s) => ({ ...s.view, progress: s.view.progress ? { ...s.view.progress } : null })),
    editors: editorViews(),
    paused: options.paused ? { at: pausedAt, by_name: null, reason: t('mock.paused.reason') } : null,
    capacity: { enabled: sims.length, max },
    queue: {
      waiting: queue.reduce((a, q) => a + q.waiting, 0),
      running: sims.filter((s) => s.view.state !== 'idle' && s.view.state !== 'offline').length,
      by_kind: queue.filter((q) => q.waiting > 0).map((q) => ({ ...q, label: t(q.label) })),
    },
    feed: feed.slice(),
    can_manage: !!options.admin,
    at: iso(),
  });

  const listeners = new Set<(s: OfficeSnapshot) => void>();
  let timer = 0;
  const emit = () => {
    const s = snapshot();
    for (const fn of listeners) fn(s);
  };
  const tick = () => {
    const dt = 0.5;
    for (const s of sims) {
      if (s.offline) continue;
      s.t += dt;
      const p = s.phases[s.at]!;
      if (s.t >= p.secs) {
        say(s, p);
        if (p.verb && p.state !== 'idle' && s.view.done_today !== null) s.view.done_today++;
        s.at++;
        s.t = 0;
        if (s.at >= s.phases.length) nextJob(s);
      }
      show(s);
    }
    if (rnd() < 0.12) pick(queue).waiting += int(1, 3);
    emit();
  };

  return {
    get: snapshot,
    subscribe(fn) {
      listeners.add(fn);
      if (!timer) timer = window.setInterval(tick, 500);
      return () => {
        listeners.delete(fn);
        if (listeners.size === 0) {
          window.clearInterval(timer);
          timer = 0;
        }
      };
    },
    setCount(n) {
      return new Promise((resolve, reject) => {
        window.setTimeout(() => {
          if (options.fail) {
            reject(new Error('mock failure'));
            return;
          }
          const want = Math.max(1, Math.min(max, Math.floor(n)));
          while (sims.length < want) add(false);
          sims.length = want;
          emit();
          resolve({ enabled: want });
        }, 250);
      });
    },
  };
}

const CLOSED_LABEL: Partial<Record<AgentState, Key>> = {
  reading: 'mock.closed.label.reading',
  looking: 'mock.closed.label.looking',
  linking: 'mock.closed.label.linking',
  planning: 'mock.closed.label.planning',
  researching: 'mock.closed.label.researching',
  writing: 'mock.closed.label.writing',
  amending: 'mock.closed.label.amending',
  verifying: 'mock.closed.label.verifying',
  publishing: 'mock.closed.label.publishing',
  indexing: 'mock.closed.label.indexing',
};

const CLOSED_TEXT: Partial<Record<FeedVerb, Key>> = {
  read: 'mock.closed.text.read',
  looked: 'mock.closed.text.looked',
  linked: 'mock.closed.text.linked',
  planned: 'mock.closed.text.planned',
  wrote: 'mock.closed.text.wrote',
  amended: 'mock.closed.text.amended',
  verified: 'mock.closed.text.verified',
  indexed: 'mock.closed.text.indexed',
};
