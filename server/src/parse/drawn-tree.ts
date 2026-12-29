/**
 * A chart drawn of boxes and lines, as the tree it stands for.
 *
 * Who is under whom is said by the lines alone: read box after box, a chart of an organisation is a list of names in
 * which every team seems to belong to the one written before it. A line is glued to its boxes, or only ends at them, or
 * meets other lines on its way (a bar with a stub to each box under it). Pure.
 */

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Drawn<T> {
  id: T;
  box: Box;
}
export interface Link<T> {
  /** The boxes its ends are glued to, where they are. */
  from?: T;
  to?: T;
  ends: [Point, Point];
  /** Straight between its ends: another line may meet it on the way. */
  straight: boolean;
}
export type Point = readonly [x: number, y: number];
export interface Branch<T> {
  id: T;
  depth: number;
}

/** How near an end must come to a box or a line to touch it, as a share of the page's height. */
const NEAR = 0.012;
/** Fewer boxes than this under lines are a remark with an arrow, not a chart. */
const LEAST = 4;

/** The trees of a page, each in the order it is read: a box, then what lies under it. Nothing where the lines make no tree. */
export function drawnTrees<T>(
  boxes: ReadonlyArray<Drawn<T>>,
  links: ReadonlyArray<Link<T>>,
  pageHeight: number,
): Array<Array<Branch<T>>> {
  const near = NEAR * pageHeight;
  const at = new Map(boxes.map((b) => [b.id, b]));
  const parent = new Map<T, T>();
  for (const net of nets(boxes, links, near)) {
    const joined = [...net].map((id) => at.get(id)!);
    if (joined.length < 2) continue;
    const top = head(joined, near);
    if (!top) return [];
    for (const b of joined) {
      if (b === top) continue;
      const had = parent.get(b.id);
      // Under two boxes at once: a flow, or a matrix.
      if (had !== undefined && had !== top.id) return [];
      parent.set(b.id, top.id);
    }
  }
  const kids = new Map<T, Array<Drawn<T>>>();
  for (const [id, up] of parent) kids.set(up, [...(kids.get(up) ?? []), at.get(id)!]);
  const roots = [...kids.keys()].filter((id) => !parent.has(id)).map((id) => at.get(id)!);
  const out: Array<Array<Branch<T>>> = [];
  for (const root of inOrder(roots)) {
    const tree: Array<Branch<T>> = [];
    const walk = (b: Drawn<T>, depth: number) => {
      tree.push({ id: b.id, depth });
      for (const k of inOrder(kids.get(b.id) ?? [])) walk(k, depth + 1);
    };
    walk(root, 0);
    if (tree.length >= LEAST && tree.some((b) => (kids.get(b.id)?.length ?? 0) > 1)) out.push(tree);
  }
  return out;
}

/** The boxes each run of lines that touch one another joins. */
function nets<T>(boxes: ReadonlyArray<Drawn<T>>, links: ReadonlyArray<Link<T>>, near: number): Array<Set<T>> {
  const group = links.map((_, i) => i);
  const find = (i: number): number => (group[i] === i ? i : find(group[i]!));
  const has = new Set(boxes.map((b) => b.id));
  const ends = links.map((l) =>
    [l.from, l.to].map((id, k) => (id !== undefined && has.has(id) ? id : boxAt(l.ends[k]!, boxes, near))),
  );
  for (const [i, l] of links.entries())
    for (const [k, m] of links.entries()) {
      if (k === i || find(i) === find(k)) continue;
      const meets = l.ends.some(
        (p, e) =>
          ends[i]![e] === undefined &&
          (m.straight ? toSegment(p, m.ends) <= near : m.ends.some((q) => apart(p, q) <= near)),
      );
      if (meets) group[find(i)] = find(k);
    }
  const out = new Map<number, Set<T>>();
  ends.forEach((two, i) => {
    const net = out.get(find(i)) ?? new Set<T>();
    for (const id of two) if (id !== undefined) net.add(id);
    out.set(find(i), net);
  });
  return [...out.values()];
}

const apart = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function toSegment(p: Point, [a, b]: readonly [Point, Point]): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const long = dx * dx + dy * dy;
  const t = long ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / long)) : 0;
  return apart(p, [a[0] + t * dx, a[1] + t * dy]);
}
function boxAt<T>(p: Point, boxes: ReadonlyArray<Drawn<T>>, near: number): T | undefined {
  let best: { id: T; far: number } | undefined;
  for (const { id, box } of boxes) {
    const dx = Math.max(box.x - p[0], 0, p[0] - (box.x + box.w));
    const dy = Math.max(box.y - p[1], 0, p[1] - (box.y + box.h));
    const far = Math.hypot(dx, dy);
    if (far <= near && (!best || far < best.far)) best = { id, far };
  }
  return best?.id;
}

/** The box the others hang from: the one above them all, or before them all where the chart goes sideways. */
function head<T>(joined: ReadonlyArray<Drawn<T>>, near: number): Drawn<T> | undefined {
  const above = joined.filter((b) => joined.every((o) => o === b || b.box.y + b.box.h <= o.box.y + near));
  if (above.length === 1) return above[0];
  const before = joined.filter((b) => joined.every((o) => o === b || b.box.x + b.box.w <= o.box.x + near));
  if (before.length === 1) return before[0];
  // Down the side of its own box: under it by its middle, whatever overlaps.
  const top = [...joined].sort((a, b) => a.box.y - b.box.y);
  return top[1] && top[1].box.y > top[0]!.box.y + top[0]!.box.h / 2 ? top[0] : undefined;
}

/** Side by side from the left, one under another from the top. */
const inOrder = <T>(list: ReadonlyArray<Drawn<T>>): Array<Drawn<T>> => {
  const spread = (of: (b: Box) => number) =>
    Math.max(...list.map((b) => of(b.box))) - Math.min(...list.map((b) => of(b.box)));
  const across = list.length > 1 && spread((b) => b.x) >= spread((b) => b.y);
  return [...list].sort((a, b) =>
    across ? a.box.x - b.box.x || a.box.y - b.box.y : a.box.y - b.box.y || a.box.x - b.box.x,
  );
};
