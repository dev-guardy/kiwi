/**
 * Places where a browser breaks a Korean line and nobody writing by hand would; no setting of CSS stops it (line-break
 * and word-break were tried, 2026-12-16 and 2026-12-28).
 *
 * - Before a middle dot (인사·복무, 영구·준영구·30년): the next line then starts with the dot. A word is kept whole with the
 *   dot after it, so a line may break after a dot and never before one. A wave between words (사원~부장) likewise.
 * - Between a closing mark and the particle that belongs to it: "20%" and, on the next line, "면"; "(특별승진)" and "은";
 *   "「가람법」" and "에". `word-break: keep-all` keeps letters together and takes these marks for the end of a word.
 * - Inside a measure or a model's name: "30" and "㎞", "80g/" and "㎡", "KF-" and "16".
 *
 * Each is kept on one line. The text stays as it was written, with nothing invisible in it: what is copied from the
 * page still finds itself in a search. The server writes the same into the pages it sends (server api/typeset.ts,
 * keepTogether).
 */
/** Marks a word may end with and a particle follow. Straight quotes are not among them: a browser keeps those. */
const CLOSING = '%‰％°℃℉′″)）\\]」』〉》】〕”’…㎀-㏟';
/**
 * A word and the middle dot after it (인사·, 30년·), or after a space ("보안 ·"): the space before a dot is no place to
 * break either. Then a closing mark with the letters right after it, a figure and its unit, a letter with its number, a
 * word's last letter and the wave after it.
 */
export const UNIT = new RegExp(
  `[^\\s·・ㆍ]+ ?[·・ㆍ]|\\d?[${CLOSING}]+[가-힣]+|\\d ?[A-Za-zµμ㎀-㏟]{1,4}/[A-Za-z㎀-㏟]{1,4}|\\d[㎀-㏟]|[A-Za-z]-\\d|[가-힣][~∼～](?=[가-힣])`,
  'g',
);
/** Whether a text can hold any of them; most have none, and are left as they are. */
export const HAS_UNIT = new RegExp(`[·・ㆍ~∼～${CLOSING}]|-\\d|\\d ?[A-Za-zµμ]{1,4}/`);

/** Whether words end in one of the marks. */
const ENDS_CLOSED = new RegExp(`[${CLOSING}]$`);

/** The same (typeset.tsx, keepTogether) over the text of HTML the server built (a result's snippet), never in its tags. */
export const keepTogetherHtml = (html: string): string =>
  html.replace(
    /(^|>)([^<]+)/g,
    (_m, lead: string, text: string) => lead + text.replace(UNIT, (unit) => `<span class="nb">${unit}</span>`),
  );

/** A node of the HTML tree react-markdown builds (hast), as far as this step reads it. */
export interface Hast {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Hast[];
}

/** Bold words or a link ending in a closing mark ("**20%**면"), short enough to be kept on one line with what follows. */
const SHORT = 16;
const wordsOf = (node: Hast): string => node.value ?? (node.children ?? []).map(wordsOf).join('');

/** The same as a step of react-markdown (rehypePlugins), over every text of the tree but code's. */
export function rehypeKeepTogether() {
  /** The particle after bold words or a link, taken onto their line. */
  const withParticle = (nodes: Hast[]): Hast[] => {
    const out: Hast[] = [];
    for (const node of nodes) {
      const before = out.at(-1);
      const particle = node.type === 'text' ? /^[가-힣]+/.exec(node.value ?? '')?.[0] : undefined;
      const words = before?.tagName === 'strong' || before?.tagName === 'a' ? wordsOf(before) : '';
      if (!before || !particle || !words || words.length > SHORT || !ENDS_CLOSED.test(words)) {
        out.push(node);
        continue;
      }
      out[out.length - 1] = {
        type: 'element',
        tagName: 'span',
        properties: { className: ['nb'] },
        children: [before, { type: 'text', value: particle }],
      };
      const rest = node.value!.slice(particle.length);
      if (rest) out.push({ type: 'text', value: rest });
    }
    return out;
  };
  const walk = (node: Hast) => {
    if (!node.children || node.tagName === 'code' || node.tagName === 'pre') return;
    const next: Hast[] = [];
    // What withParticle put together is done: walked again, its own children would be put together again, for ever.
    const kept = new Set(node.children);
    for (const child of withParticle(node.children)) {
      if (child.type === 'element' && !kept.has(child)) {
        next.push(child);
        continue;
      }
      // The dot between two links ("A · B") stays with the first: the space before it is one a line does not break at.
      if (child.type === 'text' && next.at(-1)?.type === 'element')
        child.value = child.value?.replace(/^ (?=[·・ㆍ])/, '\u00a0');
      const value = child.type === 'text' ? child.value : undefined;
      if (!value || !HAS_UNIT.test(value)) {
        walk(child);
        next.push(child);
        continue;
      }
      let at = 0;
      for (const m of value.matchAll(UNIT)) {
        if (m.index > at) next.push({ type: 'text', value: value.slice(at, m.index) });
        next.push({
          type: 'element',
          tagName: 'span',
          properties: { className: ['nb'] },
          children: [{ type: 'text', value: m[0] }],
        });
        at = m.index + m[0].length;
      }
      if (at < value.length) next.push({ type: 'text', value: value.slice(at) });
    }
    node.children = next;
  };
  return (tree: Hast) => walk(tree);
}
