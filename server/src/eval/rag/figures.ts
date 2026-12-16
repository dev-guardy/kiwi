/**
 * The figures of a comparison as pictures: what a report's tables say, drawn for a README. Pure: a
 * run's summary in, SVG text out. `cli eval rag figures` writes them beside a report.
 *
 * Every figure is the same kind of statement, so every figure has the same form: KiWi in the one
 * colour, every other way of retrieving in grey. Which grey bar is which is said by its label, never
 * by a colour of its own: eleven hues would say eleven things, and the figure has one thing to say.
 * A figure is a still picture (a README runs no script), so nothing in it waits for a pointer: the
 * values that matter are written on it, and the table it was drawn from stands beside it in the text.
 *
 * Each comes for a light and a dark page. The colours are fixed here and were checked against both
 * surfaces for readers with and without colour vision deficiency (the accent and the grey are told
 * apart by lightness as well as hue).
 */
import { bestOther, CROWDS, type Run } from './report.ts';
import { type Arm, isOther, KINDS, type Kind } from './types.ts';

export type Mode = 'light' | 'dark';
export type Lang = 'en' | 'ko';

interface Theme {
  /** The page the picture stands on: what separates a dot from a line under it. */
  surface: string;
  ink: string;
  ink2: string;
  grid: string;
  axis: string;
  accent: string;
  grey: string;
}

const THEMES: Record<Mode, Theme> = {
  light: {
    surface: '#ffffff',
    ink: '#191919',
    ink2: '#666666',
    grid: '#e7e7e7',
    axis: '#c2c2c2',
    accent: '#257de0',
    grey: '#8c8c8c',
  },
  dark: {
    surface: '#0d1117',
    ink: '#efefef',
    ink2: '#9c9c9c',
    grid: '#303030',
    axis: '#474747',
    accent: '#338ced',
    grey: '#7a7a7a',
  },
};

const WORDS = {
  en: {
    arms: {
      wiki: 'KiWi',
      'wiki-sources': 'KiWi, source passages only',
      'wiki-agent': 'KiWi, searched by the assistant',
      'rag-agent': 'Hybrid RAG, searched by the assistant',
      'rag-dense': 'Naive RAG (dense top-k)',
      'rag-hybrid': 'Hybrid search + reranker',
      'rag-planned': 'Hybrid + query decomposition',
      'rag-selfquery': 'Self-query (metadata filter)',
      'rag-semantic': 'Semantic chunking',
      'rag-parent': 'Parent-document (small-to-big)',
      'rag-window': 'Sentence window',
      'rag-contextual': 'Contextual retrieval',
      'rag-hyde': 'HyDE',
      'rag-fusion': 'Multi-query (RAG-Fusion)',
      'rag-raptor': 'RAPTOR',
      gold: 'The right context handed over',
    } as Record<string, string>,
    kinds: {
      fact: 'One fact',
      plain: 'Asked in everyday words',
      table: 'A value in a table',
      multi: 'Two places in one document',
      cross: 'Two documents',
      summary: 'What a whole document says',
      survey: 'What several documents say',
      change: 'What an amendment changed',
      current: 'What is in force now',
      none: 'Not in the documents',
    } as Record<Kind, string>,
    right: 'Questions answered right',
    byKind: 'Questions answered right, by kind of question',
    ceiling: (v: string) => `right context handed over: ${v}`,
    bestOther: 'Best of the other ways on that kind',
    size: (documents: number, chunks: number) =>
      `${documents.toLocaleString('en')} documents · ${chunks.toLocaleString('en')} chunks`,
    lookAlike: 'Documents that look like an answer to the question',
    questions: (n: number) => `${n.toLocaleString('en')} questions`,
  },
  ko: {
    arms: {
      wiki: 'KiWi',
      'wiki-sources': 'KiWi (원문 구간만)',
      'wiki-agent': 'KiWi (어시스턴트가 직접 검색)',
      'rag-agent': '하이브리드 RAG (어시스턴트가 직접 검색)',
      'rag-dense': '단순 RAG (임베딩 상위 k)',
      'rag-hybrid': '하이브리드 검색 + 리랭커',
      'rag-planned': '하이브리드 + 질의 분해',
      'rag-selfquery': '셀프 쿼리 (메타데이터 필터)',
      'rag-semantic': '시맨틱 청킹',
      'rag-parent': '부모 문서 검색 (small-to-big)',
      'rag-window': '문장 창 검색',
      'rag-contextual': '컨텍스추얼 리트리벌',
      'rag-hyde': 'HyDE',
      'rag-fusion': '다중 질의 (RAG-Fusion)',
      'rag-raptor': 'RAPTOR',
      gold: '정답 문맥을 그대로 준 경우',
    } as Record<string, string>,
    kinds: {
      fact: '사실 하나',
      plain: '일상어로 물은 질문',
      table: '표의 값',
      multi: '한 문서의 두 곳',
      cross: '두 문서',
      summary: '문서 전체가 말하는 것',
      survey: '여러 문서가 말하는 것',
      change: '개정으로 바뀐 것',
      current: '지금 유효한 내용',
      none: '문서에 없는 질문',
    } as Record<Kind, string>,
    right: '맞게 답한 질문',
    byKind: '질문 유형별로 맞게 답한 질문',
    ceiling: (v: string) => `정답 문맥을 그대로 준 경우: ${v}`,
    bestOther: '다른 방식 가운데 그 유형의 최고',
    size: (documents: number, chunks: number) =>
      `문서 ${documents.toLocaleString('en')}건 · 청크 ${chunks.toLocaleString('en')}개`,
    lookAlike: '질문의 답처럼 보이는 문서 수',
    questions: (n: number) => `질문 ${n.toLocaleString('en')}개`,
  },
} as const;

/** An arm by the name a reader knows it by. Another system is called what its file was named. */
export const armName = (arm: Arm, lang: Lang): string =>
  WORDS[lang].arms[arm] ??
  (arm.startsWith('ext:')
    ? arm
        .slice(4)
        .replace(/^lightrag$/i, 'LightRAG')
        .replace(/^graphrag$/i, 'GraphRAG')
    : arm);

const FONT = `system-ui, -apple-system, 'Segoe UI', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif`;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const n1 = (x: number) => Number(x.toFixed(1));

/** About how wide a text is drawn, in pixels: a letter of Hangul or Han is as wide as it is tall, the rest a little over half. */
export const widthOf = (text: string, size: number): number =>
  [...text].reduce((w, ch) => w + (/[ᄀ-ᇿ㄰-㆏가-힣一-鿿]/.test(ch) ? 1 : /[A-Z0-9%+]/.test(ch) ? 0.64 : 0.54), 0) * size;

interface TextOptions {
  size?: number;
  weight?: number;
  fill: string;
  anchor?: 'start' | 'middle' | 'end';
  numbers?: boolean;
  /** The page's colour around the letters, for a figure that may stand on a line: the line stops short of it. */
  over?: string;
}
const text = (x: number, y: number, s: string, o: TextOptions) => {
  const style = [o.numbers ? 'font-variant-numeric: tabular-nums' : '', o.over ? 'paint-order: stroke' : '']
    .filter(Boolean)
    .join('; ');
  return `<text x="${n1(x)}" y="${n1(y)}" font-size="${o.size ?? 12}"${o.weight ? ` font-weight="${o.weight}"` : ''} fill="${o.fill}"${o.anchor && o.anchor !== 'start' ? ` text-anchor="${o.anchor}"` : ''}${o.over ? ` stroke="${o.over}" stroke-width="5" stroke-linejoin="round"` : ''}${style ? ` style="${style}"` : ''}>${esc(s)}</text>`;
};
const line = (x1: number, y1: number, x2: number, y2: number, stroke: string, width = 1) =>
  `<line x1="${n1(x1)}" y1="${n1(y1)}" x2="${n1(x2)}" y2="${n1(y2)}" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round"/>`;
/** A dot with a ring of the page's colour, so that it stays apart from a line it stands on. */
const dot = (x: number, y: number, fill: string, t: Theme) =>
  `<circle cx="${n1(x)}" cy="${n1(y)}" r="5" fill="${fill}" stroke="${t.surface}" stroke-width="2"/>`;

function frame(width: number, height: number, title: string, desc: string, body: string[]): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" font-family="${FONT}">`,
    `<title>${esc(title)}</title>`,
    `<desc>${esc(desc)}</desc>`,
    ...body,
    `</svg>`,
    '',
  ].join('\n');
}

const WIDTH = 760;
const HEAD = 58;

function heading(title: string, subtitle: string, t: Theme): string[] {
  return [
    text(0, 20, title, { size: 15, weight: 600, fill: t.ink }),
    text(0, 40, subtitle, { size: 12, fill: t.ink2 }),
  ];
}

/** The ticks of a percentage axis from `from` to `to`: every 25 over the whole range, every 10 over part of it. */
const ticksOf = (from: number, to: number): number[] => {
  const step = to - from > 60 ? 25 : 10;
  const out: number[] = [];
  for (let v = Math.ceil(from / step) * step; v <= to; v += step) out.push(v);
  return out;
};

/**
 * Right answers by way of retrieving: one bar for each, the longest first, KiWi's in the accent. What the
 * same model makes of exactly the right context is a line across them: the most any search could reach.
 */
export function overallFigure(run: Run, mode: Mode, lang: Lang): string {
  const t = THEMES[mode];
  const w = WORDS[lang];
  const s = run.summary;
  const arms = run.arms
    .filter((a) => a !== 'gold' && s.arms[a])
    .sort((a, b) => s.arms[b]!.right.mean - s.arms[a]!.right.mean || run.arms.indexOf(a) - run.arms.indexOf(b));
  const labels = arms.map((a) => armName(a, lang));
  const left = Math.ceil(Math.max(...labels.map((l) => widthOf(l, 12.5)))) + 14;
  const right = WIDTH - 52;
  const row = 28;
  const top = HEAD + 22;
  const bottom = top + arms.length * row;
  const x = (v: number) => left + (right - left) * v;
  const body = heading(
    w.right,
    `${w.questions(s.arms[arms[0]!]!.n)} · ${w.size(run.corpus.documents, run.settings.chunks)}`,
    t,
  );
  for (const v of ticksOf(0, 100)) {
    body.push(line(x(v / 100), top - 4, x(v / 100), bottom, v === 0 ? t.axis : t.grid));
    body.push(text(x(v / 100), bottom + 16, `${v}%`, { size: 11, fill: t.ink2, anchor: 'middle', numbers: true }));
  }
  const gold = s.arms.gold;
  if (gold) {
    // Named on the side of the line that has room for the words.
    const at = x(gold.right.mean);
    const before = gold.right.mean > 0.6;
    body.push(line(at, top - 12, at, bottom, t.ink2));
    body.push(
      text(at + (before ? -5 : 5), top - 8, w.ceiling(pct(gold.right.mean)), {
        size: 11,
        fill: t.ink2,
        anchor: before ? 'end' : 'start',
      }),
    );
  }
  arms.forEach((a, i) => {
    const v = s.arms[a]!.right.mean;
    const y = top + i * row + (row - 14) / 2;
    const width = Math.max(4, x(v) - left);
    const mine = a === 'wiki';
    // Square at the baseline, rounded at the end that says how much.
    body.push(
      `<path d="M${n1(left)},${n1(y)} h${n1(width - 4)} a4,4 0 0 1 4,4 v6 a4,4 0 0 1 -4,4 h-${n1(width - 4)} z" fill="${mine ? t.accent : t.grey}"/>`,
    );
    body.push(
      text(left - 10, y + 11, labels[i]!, { size: 12.5, fill: t.ink, anchor: 'end', ...(mine ? { weight: 600 } : {}) }),
    );
    body.push(
      text(x(v) + 6, y + 11, pct(v), {
        size: 12,
        fill: t.ink,
        numbers: true,
        over: t.surface,
        ...(mine ? { weight: 600 } : {}),
      }),
    );
  });
  const desc =
    arms.map((a, i) => `${labels[i]} ${pct(s.arms[a]!.right.mean)}`).join('; ') +
    (gold ? `; ${w.ceiling(pct(gold.right.mean))}` : '');
  return frame(WIDTH, bottom + 28, w.right, desc, body);
}

/**
 * Group by group, KiWi beside whichever other way did best on that group: two dots on a line for each. The
 * harder comparison: no one other way is the best on every group. The groups are the questions' own where they
 * have any (a benchmark's question types, its domains), and otherwise the comparison's ten kinds.
 */
export function kindsFigure(run: Run, mode: Mode, lang: Lang): string {
  const t = THEMES[mode];
  const w = WORDS[lang];
  const s = run.summary;
  const groups: Array<[string, Record<string, { n: number; mean: number }>]> = s.by_tag
    ? Object.entries(s.by_tag)
    : KINDS.flatMap((k) =>
        s.by_kind[k] ? [[w.kinds[k], s.by_kind[k]!] as [string, Record<string, { n: number; mean: number }>]] : [],
      );
  const rows = groups.flatMap(([name, per]) => {
    const best = bestOther(per as never, run.arms);
    return per.wiki?.n && best ? [{ name, wiki: per.wiki.mean, other: best.mean, arm: best.arm, n: per.wiki.n }] : [];
  });
  const labels = rows.map((r) => r.name);
  const left = Math.ceil(Math.max(...labels.map((l) => widthOf(l, 12.5)))) + 14;
  const right = WIDTH - 60;
  const row = 30;
  const top = HEAD + 26;
  const bottom = top + rows.length * row;
  const x = (v: number) => left + (right - left) * v;
  // Groups of a benchmark's own may overlap (a question has a domain and a kind of content): the questions are counted once.
  const body = heading(w.byKind, w.questions(s.arms.wiki?.n ?? rows.reduce((n, r) => n + r.n, 0)), t);
  // The two series named once, above the plot, by a dot of each.
  const key = [
    { name: armName('wiki', lang), fill: t.accent },
    { name: w.bestOther, fill: t.grey },
  ];
  let kx = left;
  for (const k of key) {
    body.push(dot(kx + 5, top - 14, k.fill, t), text(kx + 15, top - 10, k.name, { size: 11.5, fill: t.ink2 }));
    kx += 15 + widthOf(k.name, 11.5) + 22;
  }
  for (const v of ticksOf(0, 100)) {
    body.push(line(x(v / 100), top, x(v / 100), bottom, v === 0 ? t.axis : t.grid));
    body.push(text(x(v / 100), bottom + 16, `${v}%`, { size: 11, fill: t.ink2, anchor: 'middle', numbers: true }));
  }
  rows.forEach((r, i) => {
    const y = top + i * row + row / 2;
    body.push(text(left - 10, y + 4, labels[i]!, { size: 12.5, fill: t.ink, anchor: 'end' }));
    body.push(line(x(r.other), y, x(r.wiki), y, t.grey, 2));
    body.push(dot(x(r.other), y, t.grey, t), dot(x(r.wiki), y, t.accent, t));
    // KiWi's figure on the side away from the other dot.
    const after = r.wiki >= r.other;
    body.push(
      text(x(r.wiki) + (after ? 10 : -10), y + 4, pct(r.wiki), {
        size: 12,
        weight: 600,
        fill: t.ink,
        anchor: after ? 'start' : 'end',
        numbers: true,
        over: t.surface,
      }),
    );
  });
  const desc = rows
    .map((r, i) => `${labels[i]}: ${armName('wiki', lang)} ${pct(r.wiki)}, ${armName(r.arm, lang)} ${pct(r.other)}`)
    .join('; ');
  return frame(WIDTH, bottom + 28, w.byKind, desc, body);
}

interface Series {
  arm: Arm;
  values: Array<number | undefined>;
}

/** Lines over a few ordered places: KiWi's in the accent, every other way's in grey; KiWi and the best of the others at the last place are named at their ends. */
function linesFigure(o: {
  title: string;
  subtitle: string;
  places: string[];
  under: string;
  series: Series[];
  mode: Mode;
  lang: Lang;
}): string {
  const t = THEMES[o.mode];
  const all = o.series.flatMap((s) => s.values.filter((v): v is number => v !== undefined));
  const low = Math.max(0, Math.floor((Math.min(...all) * 100 - 4) / 10) * 10);
  const high = 100;
  const last = o.places.length - 1;
  const named = [
    ...o.series.filter((s) => s.arm === 'wiki'),
    ...o.series
      .filter((s) => s.arm !== 'wiki' && s.values[last] !== undefined)
      .sort((a, b) => b.values[last]! - a.values[last]!)
      .slice(0, 1),
  ];
  const left = 44;
  const right = WIDTH - Math.ceil(Math.max(...named.map((s) => widthOf(`${armName(s.arm, o.lang)}  00.0%`, 12)))) - 22;
  const top = HEAD + 10;
  const bottom = top + 250;
  // The places stand in from the ends by half the widest of their names, so that no name runs off the picture.
  const inset = Math.max(30, Math.ceil(Math.max(...o.places.map((p) => widthOf(p, 11.5))) / 2) - left + 4);
  const x = (i: number) => (last === 0 ? (left + right) / 2 : left + inset + ((right - left - 2 * inset) * i) / last);
  const y = (v: number) => bottom - ((bottom - top) * (v * 100 - low)) / (high - low);
  const body = heading(o.title, o.subtitle, t);
  for (const v of ticksOf(low, high)) {
    body.push(line(left, y(v / 100), right, y(v / 100), v === low ? t.axis : t.grid));
    body.push(text(left - 8, y(v / 100) + 4, `${v}%`, { size: 11, fill: t.ink2, anchor: 'end', numbers: true }));
  }
  for (const [i, p] of o.places.entries())
    body.push(text(x(i), bottom + 18, p, { size: 11.5, fill: t.ink2, anchor: 'middle', numbers: true }));
  body.push(text((left + right) / 2, bottom + 38, o.under, { size: 11.5, fill: t.ink2, anchor: 'middle' }));
  // The others first, KiWi over them.
  for (const s of [...o.series].sort((a, b) => Number(a.arm === 'wiki') - Number(b.arm === 'wiki'))) {
    const mine = s.arm === 'wiki';
    const pts = s.values.flatMap((v, i) => (v === undefined ? [] : [[x(i), y(v)] as const]));
    if (pts.length > 1)
      body.push(
        `<polyline points="${pts.map(([px, py]) => `${n1(px)},${n1(py)}`).join(' ')}" fill="none" stroke="${mine ? t.accent : t.grey}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"${mine ? '' : ' opacity="0.55"'}/>`,
      );
    if (mine || named.includes(s)) for (const [px, py] of pts) body.push(dot(px, py, mine ? t.accent : t.grey, t));
  }
  // The names at the ends, kept a line apart where the ends stand closer than that.
  const ends = named.map((s) => ({ s, at: y(s.values[last]!) })).sort((a, b) => a.at - b.at);
  for (let i = 1; i < ends.length; i++) if (ends[i]!.at - ends[i - 1]!.at < 15) ends[i]!.at = ends[i - 1]!.at + 15;
  for (const e of ends) {
    const mine = e.s.arm === 'wiki';
    body.push(
      text(x(last) + 12, e.at + 4, `${armName(e.s.arm, o.lang)}  ${pct(e.s.values[last]!)}`, {
        size: 12,
        fill: t.ink,
        ...(mine ? { weight: 600 } : {}),
        numbers: true,
      }),
    );
  }
  const desc = o.series
    .map(
      (s) =>
        `${armName(s.arm, o.lang)}: ${s.values.map((v, i) => `${o.places[i]} ${v === undefined ? '–' : pct(v)}`).join(', ')}`,
    )
    .join('; ');
  return frame(WIDTH, bottom + 50, o.title, desc, body);
}

/** Right answers by how many documents look like an answer to the question: what an index grows by. */
export function crowdFigure(run: Run, mode: Mode, lang: Lang): string | undefined {
  const by = run.summary.by_crowd;
  if (!by) return undefined;
  const w = WORDS[lang];
  const places = CROWDS.filter((c) => by[c]);
  const series = run.arms
    .filter((a) => a === 'wiki' || isOther(a))
    .map((arm) => ({ arm, values: places.map((c) => (by[c]![arm]?.n ? by[c]![arm]!.mean : undefined)) }));
  const counts = places.map((c) => Math.max(...Object.values(by[c]!).map((e) => e.n)));
  return linesFigure({
    title: w.right,
    subtitle: places.map((c, i) => `${c}: ${w.questions(counts[i]!)}`).join(' · '),
    places: [...places],
    under: w.lookAlike,
    series,
    mode,
    lang,
  });
}

/** The same questions over indexes of growing size: each run is one place, in the order given. */
export function scaleFigure(runs: Run[], mode: Mode, lang: Lang): string {
  const w = WORDS[lang];
  const arms = runs[0]!.arms.filter((a) => (a === 'wiki' || isOther(a)) && runs.every((r) => r.summary.arms[a]));
  const places = runs.map((r) => w.size(r.corpus.documents, r.settings.chunks));
  const series = arms.map((arm) => ({ arm, values: runs.map((r) => r.summary.arms[arm]!.right.mean) }));
  return linesFigure({
    title: w.right,
    subtitle: w.questions(runs[0]!.summary.arms[arms[0]!]!.n),
    places,
    under: '',
    series,
    mode,
    lang,
  });
}
