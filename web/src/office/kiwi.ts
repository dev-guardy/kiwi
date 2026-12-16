/**
 * The kiwis of the office and the room they work in, drawn in code (nothing is loaded from a
 * file). A kiwi is 48×48 pixels with its feet at (24, 44), in four frames. What it is doing
 * shows in two ways: its role (the hat and the tool: what kind of work) and its action (at the
 * desk, at rest, waiting, stuck). Who it is shows in its colour and the mark on its wing, kept by
 * the agent's id, so the same agent is the same bird whatever it does.
 *
 * The drawing is the project's mascot kit (docs/brand/README.md), the same shapes pixel for pixel.
 */

export const ROLES = ['reader', 'writer', 'verifier', 'indexer', 'search', 'updater'] as const;
export type Role = (typeof ROLES)[number];
export type Dir = 'down' | 'left' | 'right' | 'up';
/** Frames a second, by action. */
export const SPEEDS = {
  idle: 2,
  walk: 8,
  work: 5,
  carry: 7,
  done: 4,
  think: 3,
  coffee: 2,
  nap: 2,
  read: 2,
  blocked: 3,
  wait: 2,
  stretch: 3,
} as const;
export type Action = keyof typeof SPEEDS;
/** Twelve body colours; with four wing marks, 48 birds tell apart before any repeats. */
export const PALETTE = [
  '#26b5a3',
  '#f25245',
  '#f6b632',
  '#ac83f4',
  '#4c92ec',
  '#81bd4c',
  '#ef88b0',
  '#e88738',
  '#66cbea',
  '#a69883',
  '#b4b8e0',
  '#d7dc47',
] as const;

export interface Bird {
  role: Role;
  color: string;
  /** 0 plain, 1 a cross, 2 bars, 3 a ring. */
  mark: number;
  action: Action;
  dir: Dir;
}

/* ───────── the pen ───────── */

let c: HTMLCanvasElement;
let g: CanvasRenderingContext2D;

function start(w: number, h: number): HTMLCanvasElement {
  c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  g = c.getContext('2d')!;
  g.imageSmoothingEnabled = false;
  return c;
}

const INK = '#191521';
const BODY = '#35303f';
const SHADE = '#514956';
const WHITE = '#fff7df';
const FOOT = '#fa8431';
const AMBER = '#ffca52';
const RED = '#ef412e';
const PAPER = '#fff1ca';
const TEAL = '#65e3d4';

/** A rectangle, on whole pixels. */
function r(x: number, y: number, w: number, h: number, z: string = INK): void {
  g.fillStyle = z;
  g.fillRect(Math.round(x), Math.round(y), w, h);
}
/** A filled ellipse, row by row. */
function e(x: number, y: number, rx: number, ry: number, z: string = INK): void {
  for (let i = -ry; i <= ry; i++) {
    const j = Math.round(rx * Math.sqrt(1 - (i * i) / (ry + 0.2) ** 2));
    r(x - j, y + i, 2 * j + 1, 1, z);
  }
}
/** A line of square dots `t` wide. */
function l(x: number, y: number, u: number, v: number, z: string = INK, t = 1): void {
  const n = Math.max(Math.abs(u - x), Math.abs(v - y), 1);
  for (let i = 0; i <= n; i++) r(x + ((u - x) * i) / n, y + ((v - y) * i) / n, t, t, z);
}
/** A box with an ink edge. */
function box(x: number, y: number, w: number, h: number, z: string): void {
  r(x, y, w, h);
  r(x + 1, y + 1, w - 2, h - 2, z);
}
function page(x: number, y: number): void {
  box(x, y, 11, 12, PAPER);
  for (let i = 0; i < 3; i++) r(x + 2, y + 3 * i + 2, i === 2 ? 4 : 7, 1, '#b98e72');
}
function check(x: number, y: number): void {
  l(x, y, x + 2, y + 2, '#168752', 2);
  l(x + 2, y + 2, x + 6, y - 2, '#168752', 2);
}
/** A colour towards black (v < 0) or white (v > 0). */
function mix(color: string, v: number): string {
  return `#${(color.slice(1).match(/../g) ?? [])
    .map((h) =>
      Math.round(Number.parseInt(h, 16) * (1 - Math.abs(v)) + Math.max(0, v) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}
function badge(x: number, y: number, n: number, z: string): void {
  if (n === 1) {
    r(x - 2, y, 5, 1, z);
    r(x, y - 2, 1, 5, z);
  }
  if (n === 2) {
    r(x - 2, y - 2, 1, 5, z);
    r(x + 1, y - 2, 1, 5, z);
  }
  if (n === 3) {
    e(x, y, 2, 2, z);
    r(x, y, 1, 1);
  }
}
function cup(x: number, y: number): void {
  box(x + 8, y + 1, 5, 6, WHITE);
  box(x, y, 10, 9, WHITE);
  r(x + 2, y + 1, 6, 2, '#763d30');
  r(x + 2, y + 5, 6, 2, RED);
}

/* ───────── a bird ───────── */

/** One frame (0..3) of a bird, on a canvas of its own. */
export function drawBird({ role, color, mark, action, dir }: Bird, frame: number): HTMLCanvasElement {
  start(48, 48);
  const j = ROLES.indexOf(role);
  const f = frame % 4;
  const C = color;
  const D = mix(C, -0.36);
  const L = mix(C, 0.46);
  const side = dir === 'left' || dir === 'right';
  const back = dir === 'up';
  const nap = action === 'nap';
  const walk = action === 'walk' || action === 'carry';
  const work = action === 'work';
  const t = f % 2;
  const rise = action === 'done' ? [0, -3, -4, -1][f]! : walk ? -t : work ? t : f === 2 ? 1 : 0;
  if (dir === 'left') {
    g.translate(48, 0);
    g.scale(-1, 1);
  }
  for (const i of [-1, 1]) {
    const step = walk ? [0, 1, 0, -1][f]! * i : 0;
    const x = 21 + 6 * i + step * 2;
    const y = 42 - (step > 0 ? 3 : 0) + (action === 'done' ? rise : 0);
    box(x - 4, y - 3, 9, 5, FOOT);
    r(x - 2, y - 2, 4, 1, AMBER);
    r(x, y, 1, 2);
  }
  g.translate(0, rise);

  const x = side ? 26 : 22;
  e(20, 29, 17, 12);
  e(20, 28, 16, 11, BODY);
  e(18, 26, 13, 10, SHADE);
  e(20, 30, 14, 9, BODY);
  e(x, 21, 14, 13);
  e(x, 21, 13, 12, BODY);
  e(x - 1, 18, 11, 9, SHADE);
  e(x + 1, 22, 12, 9, BODY);
  e(20, 30, 14, 4);
  e(20, 30, 13, 3, D);
  e(20, 29, 13, 2, C);
  r(11, 28, 6, 1, L);
  if (j === 1 || j === 4) {
    box(8, 30, 6, 9, D);
    r(9, 31, 4, 5, C);
    r(10, 37, 1, 2, L);
  }
  if (j === 5) box(14, 31, 16, 9, D);
  if (j === 0) {
    l(11, 27, 19, 37, '#df9053', 2);
    box(4, 30, 11, 9, '#b65f32');
    r(5, 31, 9, 3, '#ed9954');
    r(8, 34, 3, 2, AMBER);
  }
  if (j === 1) {
    e(x - 2, 11, 14, 6);
    e(x - 2, 11, 13, 5, D);
    e(x - 3, 10, 12, 4, C);
    r(x - 6, 3, 4, 3);
    r(x - 5, 3, 2, 3, C);
    l(x - 10, 9, x - 6, 7, L);
  }
  if (j === 0 || j === 4) {
    e(x, 12, 12, 7);
    e(x, 12, 11, 6, C);
    r(x - 11, 12, 23, 3, D);
    if (j === 4) {
      box(x - 2, 3, 5, 3, D);
      for (let i = -8; i <= 8; i += 5) r(x + i, 8, 2, 5, D);
      r(x - 10, 10, 21, 1, D);
    } else if (!back) {
      box(x - 4, 7, 9, 6, WHITE);
      l(x - 3, 8, x, 10, D);
      l(x, 10, x + 3, 8, D);
    }
    if (!back) {
      e(x + (side ? 5 : 1), 15, 11, 2);
      e(x + (side ? 5 : 1), 15, 10, 1, C);
    }
  }
  if (j === 5) {
    r(x - 12, 12, 25, 4);
    r(x - 11, 12, 23, 3, C);
    r(x - 10, 13, 21, 1, WHITE);
    if (!back) {
      e(x + (side ? 5 : 1), 16, 11, 2);
      e(x + (side ? 5 : 1), 16, 10, 1, C);
    }
  }
  if (j === 3) {
    for (let i = 0; i < 3; i++) {
      const z = i === 1 ? C : INK;
      l(x - 13 + i, 19, x - 8 + i, 9, z);
      r(x - 8, 7 + i, 17, 1, z);
      l(x + 13 - i, 19, x + 8 - i, 9, z);
    }
    for (const q of [-1, 1]) {
      e(x + q * 13, 22, 4, 6);
      e(x + q * 13, 22, 3, 5, D);
      e(x + q * 13, 21, 2, 3, C);
      r(x + q * 13, 20, 1, 3, WHITE);
    }
  }
  if (j === 2) {
    for (const i of [-1, 1]) e(22 + i * 3, 31, 3, 2, C);
    r(21, 30, 3, 3, D);
    r(x - 10, 15, 21, 2, C);
  }
  if (!back) {
    for (const h of side ? [x + 5] : [x - 5, x + 6]) {
      e(h, 23, 6, 6);
      if (j === 2) e(h, 23, 6, 6, C);
      if (nap || (f === 3 && (action === 'idle' || action === 'coffee' || action === 'stretch'))) {
        e(h, 23, 5, 5, BODY);
        l(h - 3, 23, h, 25, WHITE);
        l(h, 25, h + 3, 23, WHITE);
      } else {
        e(h, 23, 5, 5, WHITE);
        const p = h + (side ? 2 : 1) + (action === 'think' ? t - 1 : 0);
        const y = action === 'think' ? 21 : 25;
        e(p, y, 2, 3);
        r(p - 1, y - 1, 1, 1, WHITE);
      }
    }
  }
  if (back && j === 2) r(12, 21, 20, 2, C);
  const ay = action === 'stretch' ? [31, 23, 18, 24][f]! : 34 - (work ? t * 2 : 0);
  for (const i of [-1, 1]) {
    if (side && i === 1) continue;
    const px = 21 + 12 * i;
    e(px, ay, 4, 4);
    e(px, ay - 1, 3, 3, SHADE);
    r(px - 2, ay - 2, 4, 1, '#675969');
  }
  if (mark) {
    e(9, ay, 3, 3, C);
    badge(9, ay, mark, INK);
  }
  if (action === 'carry') page(side ? 16 : 17, 30);
  if (work && !back) {
    if (j === 0 || j === 2) {
      page(18, 31);
      if (j === 2 && f > 0) check(20, 38);
      else r(19, 33 + f * 2, 8, 1, C);
    }
    if (j === 1) {
      box(12, 40, 24, 4, '#9087a0');
      box(16, 32, 19, 10, '#b6b2c6');
      r(17, 33, 17, 1, WHITE);
      e(25, 37, 2, 1, WHITE);
      r(12, 38 - t, 4, 2, SHADE);
    }
    if (j === 3)
      for (let i = 0; i < 3; i++) {
        box(15 + i, 39 - i * 4 - (i === 2 ? t : 0), 16, 5, PALETTE[4 - i * 2]!);
        r(19 + i, 40 - i * 4 - (i === 2 ? t : 0), 10, 2, PAPER);
      }
    if (j === 4) {
      l(24, 40, 30 + t, 34, INK, 3);
      e(33 + t, 33, 6, 6);
      e(33 + t, 33, 5, 5, AMBER);
      e(33 + t, 33, 4, 4, '#94bcdf');
      l(30 + t, 33, 33 + t, 30, WHITE, 2);
    }
    if (j === 5) {
      box(15, 38, 20, 6, PAPER);
      box(22, 35 - 3 * t, 10, 5, RED);
      e(26, 33 - 3 * t, 3, 3);
      e(26, 33 - 3 * t, 2, 2, RED);
      if (t) r(23, 40, 6, 2, RED);
    }
  }
  if (action === 'coffee') {
    cup(25, 34 - t * 2);
    l(32, 32 - f, 31, 30 - f, WHITE);
    r(32, 29 - f, 1, 1, WHITE);
  }
  if (action === 'read') {
    for (const i of [12, 23]) {
      box(i, 32, 12, 11, C);
      r(i + 1, 33, 10, 8, PAPER);
      for (let n = 0; n < 3; n++) r(i + 3, 34 + 2 * n, 6, 1, '#bc9776');
    }
    r(23, 33, 1, 10, D);
    r(26 + f, 38, 3, 1, RED);
  }
  // The beak: a fountain pen, its nib drawing the red line.
  if (!back) {
    const p = side ? 34 : 23;
    const u = side ? 45 : 29;
    const v = (side ? 34 : 36) + (work ? t : 0);
    l(p - 1, 26, u - 3, v - 2, INK, 4);
    l(p, 27, u - 1, v, '#897784');
    r(p + 1, 28, 1, 1, WHITE);
    l(u - 2, v - 2, u, v, RED, 2);
  }
  g.resetTransform();
  if (nap) {
    const img = c;
    start(48, 48);
    g.drawImage(img, 0, 14, 48, 32);
    for (let i = 0; i < 2; i++) {
      const y = 12 - f * 2 + i * 6;
      const x = 12 - i * 8;
      r(x, y, 6, 1);
      l(x + 5, y, x, y + 5);
      r(x, y + 5, 6, 1);
    }
  }
  // A thought over the head: done, thinking, stuck, waiting.
  if (action === 'done' || action === 'think' || action === 'blocked' || action === 'wait') {
    const y = 2 + t;
    box(1, y, 13, 12, WHITE);
    r(8, y + 12, 3, 2);
    if (action === 'done') check(3, y + 6);
    if (action === 'think') for (let i = 0; i <= Math.min(f, 2); i++) r(3 + i * 3, y + 5, 2, 2, D);
    if (action === 'blocked') {
      r(6, y + 2, 3, 5, RED);
      r(6, y + 8, 3, 2, RED);
    }
    if (action === 'wait') {
      e(7, y + 5, 4, 4);
      e(7, y + 5, 3, 3, WHITE);
      r(7, y + 3, 1, 3);
      l(7, y + 5, 7 + [2, 0, -2, 0][f]!, y + 5 + [0, 2, 0, -2][f]!, D);
    }
  }
  return c;
}

/* ───────── the room ───────── */

const OAK = '#be774d';
const RIM = '#774636';
const HONEY = '#e9ab6f';
const IVORY = '#ffedd0';
const PINE = '#22595a';
const MINT = '#75c4a0';

/** A board with a lit top edge and a shaded bottom one. */
function panel(x: number, y: number, w: number, h: number, z: string): void {
  box(x, y, w, h, z);
  r(x + 1, y + 1, w - 2, 2, mix(z, 0.35));
  r(x + 1, y + h - 3, w - 2, 2, mix(z, -0.24));
}

type PropName =
  | 'daybed'
  | 'banquette'
  | 'ottoman'
  | 'tea'
  | 'record'
  | 'readingLamp'
  | 'pouf'
  | 'runner'
  | 'planks'
  | 'fern'
  | 'library'
  | 'window'
  | 'desk'
  | 'chair'
  | 'sofa'
  | 'rug'
  | 'lamp'
  | 'notes'
  | 'stack'
  | 'coffee'
  | 'clock'
  | 'notice'
  | 'mailbox'
  | 'letter'
  | 'alert'
  | 'shadow';

const PROPS: Record<PropName, [w: number, h: number, draw: () => void]> = {
  planks: [
    64,
    48,
    () => {
      r(0, 0, 64, 48, '#dda477');
      for (let i = 0; i < 4; i++) {
        const y = i * 12;
        r(0, y, 64, 1, '#bb7e59');
        r(0, y + 1, 64, 1, '#edb989');
        r(9 + i * 17, y, 1, 12, '#bb7e59');
        for (let q = 0; q < 4; q++) r((q * 17 + i * 7) % 59, y + 3 + q * 2, 5, 1, q % 2 ? '#eab182' : '#d3996c');
      }
    },
  ],
  fern: [
    35,
    46,
    () => {
      panel(9, 29, 18, 16, '#c05c3f');
      panel(7, 28, 22, 6, '#df764d');
      for (const [x, y] of [
        [6, 16],
        [25, 11],
        [15, 7],
        [9, 23],
        [27, 23],
        [17, 19],
      ] as const) {
        l(16, 29, x, y, PINE, 2);
        e(x, y, 6, 7, PINE);
        e(x, y - 1, 5, 5, '#499568');
        l(x - 3, y, x, y - 4, '#93c86c', 2);
      }
    },
  ],
  library: [
    90,
    58,
    () => {
      panel(0, 0, 90, 58, OAK);
      for (let i = 0; i < 3; i++) {
        const y = 5 + i * 17;
        r(4, y, 82, 14, RIM);
        for (let j = 0; j < 13; j++) {
          const h = 8 + ((i * 7 + j * 3) % 6);
          const x = 6 + 6 * j;
          box(x, y + 14 - h, 6, h, [IVORY, RED, MINT, PINE, AMBER, '#b994a6'][(i * 3 + j * 5) % 6]!);
          r(x + 1, y + 10, 4, 1, IVORY);
        }
        r(3, y + 14, 84, 2, HONEY);
      }
    },
  ],
  window: [
    98,
    59,
    () => {
      panel(0, 0, 98, 59, IVORY);
      r(4, 4, 90, 50, '#90cddd');
      e(71, 17, 9, 9, '#fff1bd');
      for (let i = 0; i < 3; i++) {
        r(8 + i * 26, 16 + i * 5, 16, 3, WHITE);
        r(13 + i * 26, 14 + i * 5, 6, 3, WHITE);
      }
      for (let i = 0; i < 17; i++) {
        const y = 26 + ((i * 13) % 15);
        r(4 + i * 5, y, 6, 54 - y, '#64989f');
        r(5 + i * 5, y + 2, 2, 3, IVORY);
      }
      for (let i = 0; i < 9; i++) e(11 + i * 9, 47, 7, 4 + (i % 4), i % 2 ? PINE : MINT);
      r(47, 4, 4, 50, IVORY);
      r(4, 24, 90, 3, IVORY);
      panel(0, 53, 98, 6, HONEY);
    },
  ],
  desk: [
    80,
    32,
    () => {
      for (const x of [4, 64]) panel(x, 15, 12, 17, OAK);
      panel(0, 0, 80, 25, OAK);
      panel(0, 0, 80, 19, HONEY);
      r(4, 12, 72, 1, '#d89461');
      r(8, 21, 26, 1, RIM);
      r(46, 21, 26, 1, RIM);
      r(17, 20, 8, 2, AMBER);
      r(55, 20, 8, 2, AMBER);
    },
  ],
  chair: [
    42,
    40,
    () => {
      panel(2, 4, 38, 34, PINE);
      panel(0, 0, 42, 22, '#4d9990');
      panel(1, 27, 40, 11, MINT);
    },
  ],
  sofa: [
    78,
    46,
    () => {
      for (const x of [6, 64]) box(x, 36, 7, 10, RIM);
      panel(2, 0, 74, 42, PINE);
      panel(5, 3, 68, 25, '#5eb49d');
      panel(6, 26, 66, 12, MINT);
      for (const x of [0, 66]) panel(x, 19, 12, 23, '#439485');
      panel(12, 10, 14, 16, AMBER);
    },
  ],
  rug: [
    98,
    78,
    () => {
      panel(0, 0, 98, 78, '#a4493c');
      r(3, 3, 92, 72, '#e9ab76');
      r(5, 5, 88, 68, '#ce6550');
      for (let i = 8; i < 92; i += 10)
        for (const j of [10, 67]) {
          e(i, j, 2, 2, IVORY);
          r(i, j, 1, 1, RIM);
        }
    },
  ],
  lamp: [
    18,
    25,
    () => {
      box(5, 22, 12, 3, AMBER);
      l(13, 21, 10, 8, INK, 2);
      e(8, 7, 7, 6, INK);
      e(8, 6, 6, 5, AMBER);
      r(1, 10, 15, 2, WHITE);
    },
  ],
  notes: [
    15,
    15,
    () => {
      page(3, 3);
      page(0, 0);
    },
  ],
  stack: [
    22,
    15,
    () => {
      for (let i = 0; i < 3; i++) {
        box(i, 10 - i * 5, 19, 5, [PINE, RED, AMBER][i]!);
        r(i + 5, 11 - i * 5, 13, 3, IVORY);
      }
    },
  ],
  coffee: [
    46,
    45,
    () => {
      panel(0, 22, 46, 23, HONEY);
      panel(3, 26, 40, 16, OAK);
      panel(5, 0, 23, 24, BODY);
      panel(7, 2, 19, 7, IVORY);
      r(10, 5, 5, 2, RED);
      cup(10, 13);
      cup(30, 15);
    },
  ],
  clock: [
    32,
    32,
    () => {
      e(16, 16, 15, 15);
      e(16, 16, 13, 13, WHITE);
      for (const i of [5, 25]) {
        r(i, 15, 2, 2);
        r(15, i, 2, 2);
      }
      r(15, 8, 2, 9);
      l(16, 16, 22, 19, INK, 2);
      r(15, 15, 3, 3, RED);
    },
  ],
  notice: [
    67,
    44,
    () => {
      panel(0, 0, 67, 44, RIM);
      r(4, 4, 59, 36, OAK);
      for (let i = 0; i < 6; i++) {
        const x = 7 + (i % 3) * 18;
        const y = 6 + Math.floor(i / 3) * 16;
        page(x, y);
        r(x + 4, y, 2, 2, RED);
        if (i % 2) check(x + 3, y + 7);
      }
    },
  ],
  shadow: [40, 10, () => e(20, 5, 19, 4, '#311c3444')],
  // Where new material comes in (office/studio.ts): a letterbox on the wall, its flag up when there is post.
  mailbox: [
    18,
    26,
    () => {
      panel(1, 4, 16, 14, RED);
      r(4, 8, 10, 2, INK);
      r(8, 18, 2, 8, RIM);
      r(14, 0, 2, 9, INK);
      r(15, 0, 3, 4, AMBER);
    },
  ],
  // A letter sticking out of the letterbox while new material is read in.
  letter: [
    10,
    7,
    () => {
      box(0, 0, 10, 7, WHITE);
      l(1, 1, 5, 4, mix(WHITE, -0.3));
      l(5, 4, 9, 1, mix(WHITE, -0.3));
    },
  ],
  // Over the head of a kiwi raising a doubt: a red mark in a white bubble.
  alert: [
    12,
    16,
    () => {
      e(6, 6, 5, 6, WHITE);
      r(5, 12, 2, 2, WHITE);
      r(5, 2, 2, 6, RED);
      r(5, 9, 2, 2, RED);
    },
  ],
  daybed: [
    103,
    52,
    () => {
      panel(1, 10, 101, 41, RIM);
      panel(3, 4, 97, 38, '#b56b45');
      panel(7, 9, 89, 29, IVORY);
      panel(9, 15, 22, 17, WHITE);
      panel(70, 13, 22, 17, WHITE);
      panel(6, 33, 91, 14, '#6595b4');
      for (let i = 10; i < 94; i += 8) r(i, 36, 3, 7, '#98c4ca');
    },
  ],
  banquette: [
    104,
    51,
    () => {
      panel(3, 6, 98, 43, PINE);
      panel(6, 0, 92, 30, '#58a48c');
      for (const i of [12, 53]) {
        panel(i, 26, 39, 15, MINT);
        r(i + 7, 11, 2, 2, PINE);
        r(i + 25, 11, 2, 2, PINE);
      }
      panel(1, 19, 12, 27, '#46977b');
      panel(91, 19, 12, 27, '#46977b');
      panel(10, 11, 16, 17, AMBER);
      panel(76, 12, 16, 16, '#e07f57');
    },
  ],
  ottoman: [
    82,
    43,
    () => {
      e(41, 23, 39, 19);
      e(41, 22, 38, 18, '#914039');
      e(41, 18, 38, 17, '#e37651');
      e(41, 16, 34, 14, '#f39c63');
      l(12, 12, 20, 8, IVORY, 2);
      r(21, 7, 7, 2, IVORY);
    },
  ],
  tea: [
    46,
    44,
    () => {
      for (const x of [5, 35]) e(x, 40, 3, 3);
      panel(3, 15, 40, 23, OAK);
      panel(0, 12, 46, 7, HONEY);
      r(6, 23, 34, 10, RIM);
      for (const x of [8, 19, 30]) box(x, 25, 8, 8, MINT);
      cup(26, 4);
      panel(6, 1, 14, 12, '#eb7857');
      r(8, 0, 10, 2);
      r(10, 4, 3, 6, IVORY);
    },
  ],
  record: [
    48,
    45,
    () => {
      panel(0, 14, 48, 31, OAK);
      panel(3, 20, 42, 21, RIM);
      for (let i = 5; i < 42; i += 5) box(i, 23, 5, 16, [IVORY, TEAL, RED][i % 3]!);
      panel(1, 0, 46, 20, '#d97750');
      e(20, 9, 12, 8);
      e(20, 9, 4, 3, AMBER);
      l(40, 4, 30, 12, WHITE, 2);
    },
  ],
  readingLamp: [
    27,
    54,
    () => {
      box(4, 49, 20, 5, RIM);
      box(12, 14, 4, 36, HONEY);
      e(14, 18, 9, 6, AMBER);
      for (let i = 0; i < 16; i++) r(6 - (i >> 2), 2 + i, 16 + 2 * (i >> 2), 1);
      for (let i = 0; i < 14; i++) r(7 - (i >> 2), 3 + i, 14 + 2 * (i >> 2), 1, '#fdbe54');
      r(5, 14, 18, 2, WHITE);
    },
  ],
  pouf: [
    82,
    47,
    () => {
      for (let i = 0; i < 3; i++) {
        const y = 25 - i * 5;
        e(41, y, 37, 16);
        e(41, y, 36, 15, ['#463c60', '#655b86', '#9288b6'][i]!);
      }
      e(41, 13, 31, 9, '#b6adcb');
      r(14, 12, 9, 2, IVORY);
    },
  ],
  runner: [
    234,
    69,
    () => {
      panel(0, 0, 234, 69, '#8b493b');
      r(3, 3, 228, 63, '#ffcf93');
      r(5, 5, 224, 59, '#b95440');
      for (let x = 10; x < 230; x += 10)
        for (const y of [9, 59]) {
          e(x, y, 2, 2, '#f7b374');
          r(x, y, 1, 1, WHITE);
        }
    },
  ],
};

let drawn: Map<PropName, HTMLCanvasElement> | null = null;
function prop(name: PropName): HTMLCanvasElement {
  drawn ??= new Map();
  let p = drawn.get(name);
  if (!p) {
    const [w, h, draw] = PROPS[name];
    const own = start(w, h);
    draw();
    p = own;
    drawn.set(name, p);
  }
  return p;
}

/** A rug of any size, in the runner's weave: a dark edge, a light border, dots along both long sides. */
function rug(x: number, y: number, w: number, h: number): void {
  panel(x, y, w, h, '#8b493b');
  r(x + 3, y + 3, w - 6, h - 6, '#ffcf93');
  r(x + 5, y + 5, w - 10, h - 10, '#b95440');
  for (let i = x + 10; i < x + w - 4; i += 10)
    for (const j of [y + 9, y + h - 10]) {
      e(i, j, 2, 2, '#f7b374');
      r(i, j, 1, 1, WHITE);
    }
}

/** A seamless repeat of two desks and a lounge. Only visible bays are painted. */
const WALL = 74;
const DESK = 80;
const EDGE = 16;
export const BAY = 2 * (EDGE + DESK);
export const ROOM_HEIGHT = WALL + 210;

/** What each pair's lounge holds: its seats (where the kiwis sit, from the pair's left edge) and what stands beside them. */
const LOUNGES: ReadonlyArray<{
  pieces: ReadonlyArray<[PropName, number]>;
  seats: [number, number];
  beside: ReadonlyArray<[PropName, number, number]>;
}> = [
  {
    pieces: [['banquette', 80]],
    seats: [56, 104],
    beside: [
      ['readingLamp', 0, 10],
      ['fern', 134, 18],
    ],
  },
  {
    pieces: [
      ['pouf', 38],
      ['ottoman', 122],
    ],
    seats: [38, 122],
    beside: [],
  },
  {
    pieces: [['daybed', 80]],
    seats: [56, 104],
    beside: [
      ['fern', -6, 18],
      ['readingLamp', 133, 10],
    ],
  },
  {
    pieces: [
      ['ottoman', 38],
      ['pouf', 122],
    ],
    seats: [38, 122],
    beside: [],
  },
];

export function seatOf(slot: number): { dx: number; dy: number; lx: number; ly: number } {
  const q = slot >> 1;
  const side = slot & 1;
  const x = EDGE + q * BAY;
  const top = WALL;
  const seats = LOUNGES[q % LOUNGES.length]!.seats;
  return { dx: x + DESK / 2 + side * DESK, dy: top + 116, lx: x + (side ? seats[1] : seats[0]), ly: top + 24 };
}

const WALLS: ReadonlyArray<ReadonlyArray<[PropName, number, number]>> = [
  [
    ['library', 12, 11],
    ['fern', 122, 34],
  ],
  [
    ['window', 12, 5],
    ['coffee', 132, 29],
  ],
  [
    ['notice', 21, 10],
    ['clock', 119, 7],
  ],
  [
    ['window', 10, 5],
    ['record', 124, 29],
  ],
];
// Spare space beside a short row of desks becomes a reading nook at either end.
type End = 'left' | 'right';
const bays = new Map<number | End, HTMLCanvasElement>();
export function drawBay(index: number | End): HTMLCanvasElement {
  const q = typeof index === 'number' ? index % WALLS.length : index;
  const cached = bays.get(q);
  if (cached) return cached;
  const pieces = new Map((Object.keys(PROPS) as PropName[]).map((n) => [n, prop(n)] as const));
  const w = BAY;
  const h = ROOM_HEIGHT;
  const floor = start(w, h);
  const put = (n: PropName, x: number, y: number) => g.drawImage(pieces.get(n)!, x, y);
  for (let x = 0; x < w; x += 64) for (let y = 0; y < h; y += 48) put('planks', x, y);
  // The wall, its wainscot, the skirting.
  r(0, 0, w, WALL, '#ffe5bd');
  r(0, 43, w, 31, '#285653');
  r(0, 42, w, 3, '#b36e47');
  r(0, WALL - 5, w, 5, RIM);
  if (typeof q !== 'number') {
    const left = q === 'left';
    put(left ? 'window' : 'library', left ? 70 : 24, left ? 5 : 11);
    put(left ? 'notice' : 'clock', left ? 6 : 136, 12);
    rug(8, WALL + 12, w - 16, 84);
    put(left ? 'tea' : 'readingLamp', left ? 120 : 24, WALL + 34);
    put(left ? 'pouf' : 'daybed', left ? 20 : 63, WALL + 26);
    put('fern', left ? 145 : 18, WALL + 169);
    put('library', left ? 48 : 56, WALL + 143);
    put('stack', left ? 86 : 83, WALL + 131);
    bays.set(q, floor);
    return floor;
  }
  for (const [n, x, y] of WALLS[q]!) put(n, x, y);
  const x = EDGE;
  const top = WALL;
  const lounge = LOUNGES[q % LOUNGES.length]!;
  rug(x - 8, top + 12, 2 * DESK + 16, 84);
  for (const [n, cx] of lounge.pieces) put(n, x + cx - Math.floor(pieces.get(n)!.width / 2), top + 27);
  for (const [n, bx, by] of lounge.beside) put(n, x + bx, top + by);
  for (const side of [0, 1]) {
    const dx = x + DESK / 2 + side * DESK;
    const dy = top + 116;
    put('chair', dx - 21, dy + 5);
    put('desk', dx - DESK / 2, dy + 41);
    put('lamp', dx - 36, dy + 23);
    put((q + side) % 2 ? 'stack' : 'notes', dx + 14, dy + 41);
  }
  bays.set(q, floor);
  return floor;
}

/** A shadow under a bird on its way, from the props. */
export const shadowProp = (): HTMLCanvasElement => prop('shadow');
/** The letterbox, a letter in it, and the mark over a doubting kiwi (office/studio.ts draws them over the floor). */
export const mailboxProp = (): HTMLCanvasElement => prop('mailbox');
export const letterProp = (): HTMLCanvasElement => prop('letter');
export const alertProp = (): HTMLCanvasElement => prop('alert');

/** Where the letterbox hangs, on the wall of the first bay beside its bookshelf (floor pixels). */
export const MAILBOX = { x: 104, y: 22 };

/**
 * Where a kiwi stands to take a book from a shelf: in front of the bookshelf of its own stretch of the room (one stands
 * on the wall of every fourth bay), its feet on the floor under the wall.
 */
export function shelfOf(slot: number): { x: number; top: number } {
  const q = slot >> 1;
  const shelfBay = q - (q % WALLS.length);
  return { x: shelfBay * BAY + 12 + 45 + ((slot & 1) * 2 - 1) * 14, top: WALL - 6 };
}
