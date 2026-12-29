// Learns where Korean writes a space (src/segment/spacing.ts) from texts that are nobody's: statutes, administrative rules
// and rulings (Copyright Act, article 7), as https://github.com/legalize-kr keeps them.
// Usage: tsx scripts/train-spacing.ts <folder of .md or .txt files> [out], out being src/segment/spacing.txt by default.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clues, SHARE } from '../src/segment/spacing.ts';

/** Clues seen less often than this are not learned; weights smaller than this are not kept. */
const SEEN = 40;
const LEAST = 0.3;
/** Of the places between two letters, as many are looked at. */
const TAKEN = 0.45;
const TURNS = 4;

const [folder, out = join(import.meta.dirname, '../src/segment/spacing.txt')] = process.argv.slice(2);
if (!folder) throw new Error('usage: tsx scripts/train-spacing.ts <folder> [out]');

let seed = 11;
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Lines of running text: no front matter, heading, table or mark-up, and written with spaces (old rulings are not). */
const running = (text: string) =>
  text
    .replace(/^---[\s\S]*?\n---\n/, '')
    .split('\n')
    .filter((l) => !/^\s*(?:\||#|<|!\[)/.test(l))
    .map((l) =>
      l
        .replace(/<[^>]*>|&[a-z]+;|\*\*/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((l) => l.length > 25 && l.length < 3000 && (l.match(/[가-힣] [가-힣]/g)?.length ?? 0) > l.length / 14);

const ids = new Map<string, number>();
const seen: number[] = [];
const places: number[][] = [];
const spaced: number[] = [];
for (const file of readdirSync(folder).sort()) {
  for (const line of running(readFileSync(join(folder, file), 'utf8'))) {
    for (let i = 1; i < line.length; i++) {
      if (line[i - 1] === ' ') continue;
      const space = line[i] === ' ';
      const j = space ? i + 1 : i;
      if (!/[가-힣]/.test(line[i - 1]!) || !/[가-힣]/.test(line[j] ?? '') || random() > TAKEN) continue;
      places.push(
        clues(line.slice(0, i), line.slice(j)).map((clue) => {
          const id = ids.get(clue) ?? seen.length;
          if (id === seen.length) {
            ids.set(clue, id);
            seen.push(0);
          }
          seen[id]!++;
          return id;
        }),
      );
      spaced.push(space ? 1 : 0);
    }
  }
}
const share = spaced.reduce((a, b) => a + b, 0) / spaced.length;
console.log(`${places.length} places, ${(share * 100).toFixed(1)}% spaces (SHARE is ${SHARE}), ${seen.length} clues`);

// Logistic regression, one place at a time, with steps that shrink for the clues met most (AdaGrad).
const weight = new Float64Array(seen.length);
const met = new Float64Array(seen.length).fill(1e-6);
let bias = 0;
let metBias = 1e-6;
for (let turn = 0; turn < TURNS; turn++) {
  let loss = 0;
  for (let k = 0; k < places.length; k++) {
    const n = Math.floor(random() * places.length);
    const own = places[n]!.filter((id) => seen[id]! >= SEEN);
    const p = 1 / (1 + Math.exp(-own.reduce((sum, id) => sum + weight[id]!, bias)));
    const off = p - spaced[n]!;
    loss -= Math.log(Math.max(1e-9, spaced[n] ? p : 1 - p));
    metBias += off * off;
    bias -= (0.1 / Math.sqrt(metBias)) * off;
    for (const id of own) {
      const step = off + 2e-6 * weight[id]!;
      met[id]! += step * step;
      weight[id]! -= (0.15 / Math.sqrt(met[id]!)) * step;
    }
  }
  console.log(`turn ${turn + 1}: loss ${(loss / places.length).toFixed(4)}`);
}

const rows = new Map<string, string[]>();
for (const [clue, id] of ids) {
  if (seen[id]! < SEEN || Math.abs(weight[id]!) < LEAST) continue;
  const row = `${clue[0]}\t${Math.round(weight[id]! * 10)}`;
  const keys = rows.get(row);
  if (keys) keys.push(clue.slice(1));
  else rows.set(row, [clue.slice(1)]);
}
const kept = [...rows.values()].reduce((n, keys) => n + keys.length, 0);
const text = [
  '# Where Korean writes a space: weights learned by scripts/train-spacing.ts, read by spacing.ts. A kind of clue, its weight in tenths, and the letters.',
  `bias\t${Math.round(bias * 10)}`,
  ...[...rows].sort(([a], [b]) => (a < b ? -1 : 1)).map(([row, keys]) => `${row}\t${keys.sort().join('\t')}`),
  '',
].join('\n');
writeFileSync(out, text);
console.log(`${kept} weights, ${Buffer.byteLength(text)} bytes, to ${out}`);
