/**
 * A continuous room of paired desks. The scroll track spans the team, but the canvas
 * only covers the viewport. This keeps the pixel budget independent of team size.
 * Positions and hit testing use the same world coordinates. An agent walks to work
 * when the server gives it work, and back to the lounge when idle.
 */
import { HABITS, type Mood } from './cast';
import {
  type Action,
  alertProp,
  BAY,
  type Bird,
  drawBay,
  drawBird,
  letterProp,
  MAILBOX,
  mailboxProp,
  ROOM_HEIGHT,
  type Role,
  SPEEDS,
  seatOf,
  shadowProp,
  shelfOf,
} from './kiwi';
import type { AgentState, Look, RoomState } from './types';

export interface RoomPerson {
  id: string;
  /** 1..n, stable: the agent's place in the office. */
  seat: number;
  name: string;
  look: Look;
  state: RoomState;
  mood: Mood;
  queued: boolean;
  /** The agent it works with now (a doubt raised on another's post, talked over at another's desk). */
  partner?: string | null;
}

export interface RoomScene {
  people: RoomPerson[];
}

/** Where a kiwi belongs and what it does there, from what the server says of the agent. */
type Status = 'working' | 'blocked' | 'queued' | 'rest' | 'nap';
const statusOf = (p: RoomPerson): Status =>
  p.mood === 'working' || p.mood === 'stopping'
    ? 'working'
    : p.mood === 'failed'
      ? 'blocked'
      : p.queued
        ? 'queued'
        : p.mood === 'noRunner' || p.mood === 'paused'
          ? 'nap'
          : 'rest';
const inLounge = (s: Status) => s === 'queued' || s === 'rest' || s === 'nap';

/** The kind of work, as the kiwi's hat and tool; at rest it wears its own. */
const ROLE_OF: Partial<Record<AgentState, Role>> = {
  reading: 'reader',
  looking: 'reader',
  linking: 'indexer',
  indexing: 'indexer',
  filing: 'indexer',
  planning: 'search',
  researching: 'search',
  writing: 'writer',
  amending: 'updater',
  publishing: 'updater',
  verifying: 'verifier',
  patrolling: 'verifier',
  blogging: 'writer',
  asking: 'search',
  answering: 'writer',
  replying: 'verifier',
  comparing: 'reader',
  challenging: 'verifier',
  debating: 'verifier',
  settling: 'writer',
  revisiting: 'reader',
};

/** How fast a kiwi walks, in floor pixels per millisecond. */
const PACE = 0.07;
interface Kiwi {
  person: RoomPerson;
  /** Zero-based index in seat order. */
  slot: number;
  status: Status;
  /** Where it is between its desk (0) and its seat (1), and where it is going. */
  pos: number;
  goal: number;
  phase: number;
  /** Away from its desk on the way of its work: to the bookshelf, to another's desk. */
  errand: Errand | null;
}

/**
 * A trip away from the desk that the work itself makes (the knowledge loop, server: knowledge/):
 *   shelf   reading new material against what is known: at the bookshelf, an old book in hand;
 *   visit   raising a doubt about another's post, or talking it over: at the other's desk;
 *   return  a doubt settled: the book put back on the shelf on the way home.
 * Out (t 0 to 1), there for `hold` (for ever while the work lasts), and back.
 */
interface Errand {
  kind: 'shelf' | 'visit' | 'return';
  to: { x: number; top: number };
  t: number;
  going: boolean;
  hold: number;
  /** What it does once there. */
  action: Action;
  /** Who it went to (a visit). */
  partner?: string;
}

/** How long a kiwi stands at the shelf putting a book back. */
const RETURN_HOLD_MS = 1800;
/** How far beside another's chair a visiting kiwi stands, in floor pixels. */
const VISIT_SIDE = 30;

interface Spot {
  kiwi: Kiwi;
  x: number;
  top: number;
}

export interface StudioOptions {
  onSelect(id: string | null): void;
  /**
   * A glimpse of the room (the first page): the floor fills the height it is given, smaller than the
   * office page would draw it, and the view keeps the kiwis at work in the middle; nobody pans it.
   */
  compact?: boolean;
}

/** The smallest the floor is drawn, CSS pixels per floor pixel: on the office page, and in a glimpse. */
const MIN_SCALE = 0.88;
const MIN_SCALE_COMPACT = 0.5;

export class KiwiStudio {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly world: HTMLCanvasElement;
  private readonly wctx: CanvasRenderingContext2D;
  private readonly opts: StudioOptions;
  private readonly viewport: HTMLElement;
  private readonly track: HTMLElement;
  private offset = 0;
  private bays = 0;
  private width = 0;
  private height = 0;
  private kiwis: Kiwi[] = [];
  private spots: Spot[] = [];
  /** Four frames per appearance, drawn once. */
  private readonly frames = new Map<string, HTMLCanvasElement[]>();
  /** CSS pixels per floor pixel, and canvas pixels per floor pixel. */
  private scale = 0;
  private density = 1;
  private size = '';
  private dark = false;
  private still = false;
  private frozen = false;
  private selected: string | null = null;
  private hover: string | null = null;
  private seen = true;
  private raf = 0;
  private last = 0;
  private clock = 0;
  private shown = '';
  private dirty = true;
  private readonly watch: IntersectionObserver | null;

  constructor(canvas: HTMLCanvasElement, opts: StudioOptions) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.world = document.createElement('canvas');
    this.track = canvas.parentElement!;
    this.viewport = this.track.parentElement!;
    this.viewport.addEventListener('scroll', this.onScroll, { passive: true });
    this.wctx = this.world.getContext('2d')!;
    this.opts = opts;
    canvas.addEventListener('click', this.onClick);
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerleave', this.onLeave);
    this.watch =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(([entry]) => {
            this.seen = !!entry?.isIntersecting;
            this.loop();
          });
    this.watch?.observe(canvas);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.watch?.disconnect();
    this.viewport.removeEventListener('scroll', this.onScroll);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.canvas.removeEventListener('click', this.onClick);
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerleave', this.onLeave);
  }

  /** Night: the floor a shade darker, so it does not glare out of a dark page. */
  setTheme(dark: boolean): void {
    this.dark = dark;
    this.redraw();
  }

  /** Less motion asked for: everyone is where they belong at once, and stands still. */
  setStill(still: boolean): void {
    this.still = still;
    if (still) for (const k of this.kiwis) this.arrive(k);
    this.redraw();
  }

  /** The link to the server is lost: the last known floor, standing still where it was (the page greys it). */
  setFrozen(frozen: boolean): void {
    this.frozen = frozen;
    this.redraw();
  }

  setSelected(id: string | null): void {
    this.selected = id;
    if (id) this.reveal(id);
    this.redraw();
  }

  private reveal(id: string): void {
    const k = this.kiwis.find((item) => item.person.id === id);
    if (!k) return;
    const x = this.pose(k).x * this.scale;
    const view = this.viewport;
    if (x - view.scrollLeft < 40 || x - view.scrollLeft > view.clientWidth - 40) {
      view.scrollTo({ left: x - view.clientWidth / 2, behavior: this.still ? 'instant' : 'smooth' });
    }
  }

  private readonly onScroll = () => {
    this.onLeave();
    this.redraw();
  };

  resize(cssWidth: number, cssHeight: number): void {
    if (!cssWidth || !cssHeight) return;
    this.width = cssWidth;
    this.height = cssHeight;
    const dpr = window.devicePixelRatio || 1;
    const bays = Math.max(2, Math.ceil(this.kiwis.length / 2));
    // A glimpse is exactly as tall as its place on the page, so nothing under it moves as it is drawn.
    const natural = this.opts.compact
      ? cssHeight / ROOM_HEIGHT
      : Math.min(cssWidth / (BAY * bays), cssHeight / ROOM_HEIGHT);
    const scale = Math.max(this.opts.compact ? MIN_SCALE_COMPACT : MIN_SCALE, Math.min(2, natural));
    const density = Math.min(4, Math.ceil(scale * dpr));
    // At most one additional bay at each end when the team fits with space to spare.
    const deskWidth = BAY * bays;
    const worldWidth = Math.min(deskWidth + 2 * BAY, Math.ceil(cssWidth / scale));
    const size = [cssWidth, worldWidth, scale, density, bays].join('|');
    if (size === this.size) return;
    const center =
      this.scale && this.viewport.scrollLeft > 0
        ? (this.viewport.scrollLeft + this.viewport.clientWidth / 2) / this.scale
        : 0;
    this.size = size;
    this.bays = bays;
    this.scale = scale;
    this.density = density;
    this.world.width = worldWidth;
    this.world.height = ROOM_HEIGHT;
    this.canvas.width = worldWidth * density;
    this.canvas.height = ROOM_HEIGHT * density;
    const visibleWidth = Math.min(worldWidth * scale, cssWidth);
    this.track.style.width = `${Math.max(deskWidth * scale, visibleWidth)}px`;
    this.canvas.style.width = `${visibleWidth}px`;
    this.canvas.style.height = `${ROOM_HEIGHT * scale}px`;
    this.canvas.style.imageRendering = density === scale * dpr ? 'pixelated' : 'auto';
    this.viewport.scrollLeft = Math.max(0, center * scale - cssWidth / 2);
    if (this.selected) this.reveal(this.selected);
    if (this.opts.compact) this.centreOnWork(true);
    this.redraw();
  }

  setScene(scene: RoomScene): void {
    const count = this.kiwis.length;
    const busy = this.workingKey();
    this.place(scene.people);
    if (count !== this.kiwis.length) this.resize(this.width, this.height);
    else if (this.opts.compact && busy !== this.workingKey()) this.centreOnWork(false);
    this.redraw();
  }

  /** Who is at a desk, as one string: a glimpse turns to the work only when that changes. */
  private workingKey(): string {
    return this.kiwis
      .filter((k) => k.status === 'working')
      .map((k) => k.slot)
      .join(',');
  }

  /**
   * A glimpse narrower than the room looks at the desks where work is going on (the middle of them),
   * or at the middle of the room when nobody works. `now`: at once, as when it is first drawn.
   */
  private centreOnWork(now: boolean): void {
    const view = this.viewport;
    if (!this.scale || view.scrollWidth <= view.clientWidth + 1) return;
    const busy = this.kiwis.filter((k) => k.status === 'working');
    const xs = busy.length ? busy.map((k) => seatOf(k.slot).dx) : [(this.bays * BAY) / 2];
    const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
    view.scrollTo({
      left: mid * this.scale - view.clientWidth / 2,
      behavior: now || this.still ? 'instant' : 'smooth',
    });
  }

  private place(people: RoomPerson[]): void {
    const sorted = [...people].sort((a, b) => a.seat - b.seat);
    const before = new Map(this.kiwis.map((k) => [k.person.id, k]));
    this.kiwis = sorted.map((person, i) => {
      const slot = i;
      const status = statusOf(person);
      const goal = inLounge(status) ? 1 : 0;
      const old = before.get(person.id);
      const kiwi: Kiwi = old ?? { person, slot, status, pos: goal, goal, phase: (i * 0.71) % 4, errand: null };
      kiwi.person = person;
      kiwi.slot = slot;
      kiwi.status = status;
      kiwi.goal = goal;
      return kiwi;
    });
    // Errands follow the work: where each kiwi's partner sits is known once everyone is placed.
    const slotOf = new Map(this.kiwis.map((k) => [k.person.id, k.slot]));
    for (const k of this.kiwis) {
      const was = before.get(k.person.id)?.person.state;
      this.errandFor(k, was, slotOf);
      if (this.still) this.arrive(k);
    }
    if (!this.kiwis.some((k) => k.person.id === this.hover)) this.hover = null;
  }

  /** The trip its work makes now, started, kept, or ended (it walks back). */
  private errandFor(k: Kiwi, was: string | undefined, slotOf: Map<string, number>): void {
    const state = k.person.state;
    const working = k.status === 'working';
    const partner = k.person.partner ? slotOf.get(k.person.partner) : undefined;
    let want: Omit<Errand, 't' | 'going'> | null = null;
    if (working && state === 'comparing') want = { kind: 'shelf', to: shelfOf(k.slot), hold: Infinity, action: 'read' };
    else if (
      working &&
      (state === 'challenging' || state === 'debating') &&
      partner !== undefined &&
      partner !== k.slot
    ) {
      const s = seatOf(partner);
      // The one raising a doubt stands at the writer's right; the one who joins the talk, at the left.
      const side = state === 'challenging' ? VISIT_SIDE : -VISIT_SIDE;
      want = {
        kind: 'visit',
        to: { x: s.dx + side, top: s.dy + 4 },
        hold: Infinity,
        action: state === 'challenging' ? 'think' : 'work',
        partner: k.person.partner ?? undefined,
      };
    }
    // A doubt settled: the book goes back to the shelf on the way home.
    else if (was === 'settling' && state !== 'settling' && !k.errand)
      want = { kind: 'return', to: shelfOf(k.slot), hold: RETURN_HOLD_MS, action: 'carry' };
    const e = k.errand;
    if (want && (!e || e.kind !== want.kind || e.partner !== want.partner || !e.going)) {
      k.errand = { ...want, t: e && e.kind === want.kind ? e.t : 0, going: true };
      return;
    }
    // The work that made the trip is over: back to the desk (or on to the lounge).
    if (!want && e && e.hold === Infinity) e.going = false;
  }

  private arrive(k: Kiwi): void {
    k.pos = k.goal;
    // Less motion: no trips, everyone where they belong.
    if (this.still) k.errand = null;
  }

  private visibleKiwis(): Kiwi[] {
    const first = Math.max(0, Math.floor(this.offset / BAY) * 2);
    const last = Math.ceil((this.offset + this.world.width) / BAY) * 2;
    return this.kiwis.slice(first, last);
  }

  /* ───────── time ───────── */

  private redraw(): void {
    this.dirty = true;
    this.loop();
  }

  private readonly onVisibility = () => this.loop();

  private loop(): void {
    if (this.raf) return;
    const visible = this.seen && document.visibilityState !== 'hidden';
    if (!visible && !this.dirty) return;
    this.last = 0;
    this.raf = requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number) => {
    this.raf = 0;
    const ms = this.last ? Math.min(100, now - this.last) : 0;
    this.last = now;
    const moving = !this.still && !this.frozen;
    if (moving) {
      this.clock += ms;
      this.walk(ms);
    }
    const span = this.bays * BAY - this.world.width;
    this.offset =
      span < 0 ? Math.round(span / 2) : Math.max(0, Math.min(span, Math.round(this.viewport.scrollLeft / this.scale)));
    const here = this.visibleKiwis();
    const beat =
      moving && (this.mailIn() || here.some((k) => k.person.state === 'challenging'))
        ? Math.floor(this.clock / 140) % 8
        : 0;
    const poses = `${beat};${here
      .map((k) => `${Math.round(k.pos * 512)}:${Math.round((k.errand?.t ?? -1) * 512)}:${this.frameOf(k, moving)}`)
      .join(',')}`;
    if (this.dirty || poses !== this.shown) {
      this.paint(moving, here);
      this.shown = poses;
      this.dirty = false;
    }
    if (moving && (here.length > 0 || this.mailIn()) && this.seen && document.visibilityState !== 'hidden') {
      this.raf = requestAnimationFrame(this.tick);
    }
  };

  /** Everyone on the floor goes on towards where they belong; each has a way of its own. */
  private walk(ms: number): void {
    for (const k of this.kiwis) {
      const e = k.errand;
      if (e) {
        // Out and back on its errand first; its desk or seat waits.
        const step = (ms * PACE) / this.errandLength(k, e);
        if (e.going && e.t < 1) e.t = Math.min(1, e.t + step);
        else if (e.going) {
          e.hold -= ms;
          if (e.hold <= 0) e.going = false;
        } else {
          e.t = Math.max(0, e.t - step);
          if (e.t === 0) k.errand = null;
        }
        continue;
      }
      if (k.pos === k.goal) continue;
      const step = (ms * PACE) / this.length(k);
      k.pos += Math.sign(k.goal - k.pos) * Math.min(step, Math.abs(k.goal - k.pos));
    }
  }

  /** Where a kiwi leaves from on an errand: where it stands on its usual way. */
  private home(k: Kiwi): { x: number; top: number } {
    const s = seatOf(k.slot);
    const back = s.dy - s.ly;
    const along = s.lx - s.dx;
    const d = k.pos * this.length(k);
    const onBack = d <= back;
    return {
      x: Math.round(onBack ? s.dx : s.dx + Math.sign(along) * (d - back)),
      top: Math.round(onBack ? s.dy - d : s.ly),
    };
  }

  /** An errand's way: up or down to the row it goes to, then along it. */
  private errandLength(k: Kiwi, e: Errand): number {
    const h = this.home(k);
    return Math.max(1, Math.abs(e.to.top - h.top) + Math.abs(e.to.x - h.x));
  }

  /** The length of a kiwi's way: back from the desk, then along to the seat. */
  private length(k: Kiwi): number {
    const s = seatOf(k.slot);
    return Math.max(1, s.dy - s.ly + Math.abs(s.lx - s.dx));
  }

  /** Where a kiwi stands and how, on its way or in its place. */
  private pose(k: Kiwi): { x: number; top: number; action: Action; dir: Bird['dir'] } {
    const e = k.errand;
    if (e) {
      const h = this.home(k);
      const rise = e.to.top - h.top;
      const run = e.to.x - h.x;
      const total = Math.max(1, Math.abs(rise) + Math.abs(run));
      const d = e.t * total;
      const firstLeg = Math.abs(rise);
      const x = Math.round(d <= firstLeg ? h.x : h.x + Math.sign(run) * (d - firstLeg));
      const top = Math.round(d <= firstLeg ? h.top + Math.sign(rise) * d : e.to.top);
      if (e.t === 1 && e.going) {
        // There: at the shelf it faces the books; at a desk, the one it came to.
        const dir: Bird['dir'] = e.kind === 'visit' ? (e.to.x > seatOf(k.slot).dx ? 'left' : 'right') : 'up';
        return { x, top, action: e.action, dir };
      }
      const out = e.going;
      const onRise = d <= firstLeg;
      const dir: Bird['dir'] = onRise ? (rise < 0 === out ? 'up' : 'down') : run > 0 === out ? 'right' : 'left';
      // Back from the shelf with nothing; to it, or home from a talk, with its papers.
      return {
        x,
        top,
        action: e.kind === 'return' && !out ? 'walk' : out && e.kind === 'shelf' ? 'walk' : 'carry',
        dir,
      };
    }
    const s = seatOf(k.slot);
    const back = s.dy - s.ly;
    const along = s.lx - s.dx;
    const d = k.pos * this.length(k);
    const onBack = d <= back;
    const x = Math.round(onBack ? s.dx : s.dx + Math.sign(along) * (d - back));
    const top = Math.round(onBack ? s.dy - d : s.ly);
    if (k.pos !== k.goal) {
      const toSeat = k.goal === 1;
      const sideways: Bird['dir'] = along > 0 === toSeat ? 'right' : 'left';
      const dir: Bird['dir'] = onBack ? (toSeat ? 'up' : 'down') : sideways;
      return { x, top, action: toSeat ? 'walk' : 'carry', dir };
    }
    const action: Action =
      k.status === 'working'
        ? 'work'
        : k.status === 'blocked'
          ? 'blocked'
          : k.status === 'queued'
            ? 'wait'
            : k.status === 'nap'
              ? 'nap'
              : HABITS[k.slot % HABITS.length]!;
    return { x, top, action, dir: 'down' };
  }

  /** New material coming in: someone reads a file in, or reads it against what is known. */
  private mailIn(): boolean {
    return this.kiwis.some(
      (k) => k.status === 'working' && (k.person.state === 'reading' || k.person.state === 'comparing'),
    );
  }

  private frameOf(k: Kiwi, moving: boolean): number {
    if (!moving) return 0;
    const { action } = this.pose(k);
    return Math.floor((this.clock * SPEEDS[action]) / 1000 + k.phase) % 4;
  }

  /* ───────── drawing ───────── */

  private birdOf(k: Kiwi, action: Action, dir: Bird['dir']): Bird {
    const role =
      k.status === 'working' ? (ROLE_OF[k.person.state as AgentState] ?? k.person.look.role) : k.person.look.role;
    return { role, color: k.person.look.color, mark: k.person.look.mark, action, dir };
  }

  private framesOf(b: Bird): HTMLCanvasElement[] {
    const key = `${b.role}|${b.color}|${b.mark}|${b.action}|${b.dir}`;
    let f = this.frames.get(key);
    if (!f) {
      f = [0, 1, 2, 3].map((i) => drawBird(b, i));
      // A day of moods and walks makes a few hundred; past that, start again rather than grow.
      if (this.frames.size > 600) this.frames.clear();
      this.frames.set(key, f);
    }
    return f;
  }

  private paint(moving: boolean, here: Kiwi[]): void {
    const w = this.wctx;
    w.imageSmoothingEnabled = false;
    w.globalAlpha = 1;
    w.setTransform(1, 0, 0, 1, -this.offset, 0);
    for (let q = Math.floor(this.offset / BAY); q * BAY < this.offset + this.world.width; q++)
      w.drawImage(drawBay(q < 0 ? 'left' : q >= this.bays ? 'right' : q), q * BAY, 0);
    // The letterbox on the first bay's wall: while new material comes in, a letter in it, its flag up, and it shakes.
    if (MAILBOX.x + 18 > this.offset && MAILBOX.x < this.offset + this.world.width) {
      const mail = this.mailIn();
      const shake = mail && moving ? [0, 1, 0, -1][Math.floor(this.clock / 140) % 4]! : 0;
      w.drawImage(mailboxProp(), MAILBOX.x + shake, MAILBOX.y);
      if (mail) w.drawImage(letterProp(), MAILBOX.x + 4 + shake, MAILBOX.y + 1);
    }
    const spots: Spot[] = [];
    for (const k of here) {
      const { dx, dy } = seatOf(k.slot);
      // At its desk: the lamp lit, and the light under the desk green, or red when it is stuck.
      if (!k.goal && k.pos === 0) {
        w.fillStyle = '#fff29960';
        w.fillRect(dx - 33, dy + 36, 13, 7);
        w.fillStyle = k.status === 'blocked' ? '#d53626' : '#23755c';
        w.fillRect(dx - 4, dy + 61, 8, 3);
      }
      const { x, top } = this.pose(k);
      spots.push({ kiwi: k, x, top });
    }
    spots.sort((a, b) => a.top - b.top);
    for (const s of spots) {
      const { action, dir } = this.pose(s.kiwi);
      const e = s.kiwi.errand;
      if (s.kiwi.pos !== s.kiwi.goal || (e && (e.t < 1 || !e.going))) w.drawImage(shadowProp(), s.x - 20, s.top + 38);
      w.drawImage(this.framesOf(this.birdOf(s.kiwi, action, dir))[this.frameOf(s.kiwi, moving)]!, s.x - 24, s.top);
      // Raising a doubt: a red mark over its head, blinking while it is raised.
      if (s.kiwi.status === 'working' && s.kiwi.person.state === 'challenging') {
        const on = !moving || Math.floor(this.clock / 420) % 2 === 0;
        if (on)
          w.drawImage(
            alertProp(),
            s.x - 6,
            s.top - 14 + (moving ? [0, -1, -2, -1][Math.floor(this.clock / 210) % 4]! : 0),
          );
      }
    }
    this.spots = spots;

    const c = this.ctx;
    const scale = this.density;
    c.save();
    c.imageSmoothingEnabled = false;
    c.drawImage(this.world, 0, 0, this.canvas.width, this.canvas.height);
    if (this.dark) {
      c.fillStyle = 'rgba(16, 17, 24, 0.24)';
      c.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }
    // The name of the kiwi chosen or under the pointer, over its head; the chosen one's with the brand's line.
    const named = spots.filter((s) => s.kiwi.person.id === this.selected || s.kiwi.person.id === this.hover);
    if (named.length) {
      // Canvas pixels per CSS pixel: the label is 12 CSS pixels high whatever the floor's scale.
      const css = this.density / this.scale;
      const font = getComputedStyle(this.canvas).fontFamily || 'sans-serif';
      c.font = `600 ${12 * css}px ${font}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      for (const s of named) {
        const name = fitText(c, s.kiwi.person.name, 150 * css);
        const bw = c.measureText(name).width + 14 * css;
        const bh = 20 * css;
        const cx = Math.min(
          Math.max((s.x - this.offset) * scale, bw / 2 + 2 * css),
          this.canvas.width - bw / 2 - 2 * css,
        );
        const top = Math.max(2 * css, s.top * scale - bh + 2 * scale);
        c.fillStyle = 'rgba(25, 35, 31, 0.9)';
        roundRect(c, cx - bw / 2, top, bw, bh, 6 * css);
        c.fill();
        c.fillStyle = '#fbfbf8';
        c.fillText(name, cx, top + bh / 2 + 0.5 * css);
        if (s.kiwi.person.id === this.selected) {
          c.fillStyle = '#ff420f';
          c.fillRect(cx - bw / 2 + 6 * css, top + bh - 3 * css, bw - 12 * css, 2 * css);
        }
      }
    }
    c.restore();
  }

  /* ───────── pointing ───────── */

  /** The kiwi under a point of the canvas, the front one first. */
  private at(e: MouseEvent): Spot | undefined {
    const box = this.canvas.getBoundingClientRect();
    if (!box.width) return undefined;
    const x = ((e.clientX - box.left) * this.world.width) / box.width + this.offset;
    const y = ((e.clientY - box.top) * this.world.height) / box.height;
    return [...this.spots].reverse().find((s) => Math.abs(x - s.x) < 22 && y >= s.top + 2 && y <= s.top + 48);
  }

  private readonly onClick = (e: MouseEvent) => {
    const id = this.at(e)?.kiwi.person.id;
    this.opts.onSelect(id && id !== this.selected ? id : null);
  };

  private readonly onMove = (e: PointerEvent) => {
    if (e.buttons) return;
    const id = this.at(e)?.kiwi.person.id ?? null;
    this.canvas.style.cursor = id ? 'pointer' : '';
    if (id !== this.hover) {
      this.hover = id;
      this.redraw();
    }
  };

  private readonly onLeave = () => {
    this.canvas.style.cursor = '';
    if (this.hover !== null) {
      this.hover = null;
      this.redraw();
    }
  };
}

/** A name cut to a width, with an ellipsis. */
function fitText(c: CanvasRenderingContext2D, text: string, width: number): string {
  if (c.measureText(text).width <= width) return text;
  const chars = [...text];
  while (chars.length > 1 && c.measureText(`${chars.join('')}…`).width > width) chars.pop();
  return `${chars.join('')}…`;
}

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}
