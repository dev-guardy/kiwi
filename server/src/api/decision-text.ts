/**
 * An editorial decision's reason as an administrator reads it (api/editorial.ts).
 *
 * The model that decides is shown a candidate's documents, passages and nearby pages by number
 * (D1, [S3], P2: compile/editorial.ts, renderBatch) and writes its reason in those numbers, with
 * the names the reply format gives page kinds and actions (change_history, new_page). None of
 * that means anything on screen. Here each number is put back as the name it stood for (as this
 * viewer may know it, in quotation marks), a bracket that holds nothing but numbers is dropped,
 * a sentence about which passages were used or left out is dropped (the passages themselves are
 * not on screen), what remains of passage numbers is said as "passages", and the format's names
 * are said in words. Korean particles after a replaced name are chosen again for the name.
 *
 * `brief` is the one sentence that says why: the last one that is not the conclusion ("따라서 새
 * 글을 만든다"), which the decision's action already says. Pure.
 */
import { translator } from '../i18n/index.ts';
import { withParticle } from '../util/hangul.ts';

/** What the decision's numbers stood for, by the names this viewer may know them by; null for a number that was never given. */
export interface Numbered {
  document(n: number): string | null;
  page(n: number): string | null;
}

/** A name longer than this is cut in a sentence: the row names its sources in full beside it. */
const NAME_CHARS = 40;

/** Labels of the given letters listed together: "D1, D2", "S4와 S6~S8", "P1 and P2". */
function group(letters: string): string {
  const label = String.raw`(?<![A-Za-z0-9_])[${letters}]\d{1,3}(?![A-Za-z0-9_])`;
  const span = String.raw`${label}(?:\s*[~～–-]\s*[${letters}]?\d{1,3}(?![A-Za-z0-9_]))?`;
  return String.raw`${span}(?:\s*(?:,|·|/|&|와|과|및|and|or)\s*${span})*`;
}
const ONLY_LABELS = new RegExp(String.raw`\s*\(\s*${group('DSP')}\s*\)`, 'g');
const STARTS_WITH_PASSAGES = /^["'‘“(]?\s*S\d{1,3}(?![A-Za-z0-9_])/;
const LABEL_WITH_NOTE = /(?<![A-Za-z0-9_])([DSP])(\d{1,3})\(([^()]*)\)/g;
const BARE_PAGE_OR_DOCUMENT = /(?<![A-Za-z0-9_])([DP])(\d{1,3})(?![A-Za-z0-9_])/g;
const BARE_PASSAGES = new RegExp(group('S'), 'g');

/** A long name cut at a word, with an ellipsis. */
function cutName(name: string): string {
  if (name.length <= NAME_CHARS) return name;
  const head = name.slice(0, NAME_CHARS - 1);
  const space = head.lastIndexOf(' ');
  return `${(space > NAME_CHARS * 0.6 ? head.slice(0, space) : head).replace(/[\s,:;·-]+$/, '')}…`;
}

/** Particles that follow a word and change with how it ends, longest first; [after a consonant, after a vowel]. */
const PARTICLES: Array<[string, string]> = [
  ['으로', '로'],
  ['이나', '나'],
  ['이며', '며'],
  ['이라', '라'],
  ['은', '는'],
  ['을', '를'],
  ['과', '와'],
  ['이', '가'],
];
const AFTER_PARTICLE = /^(?:$|[\s,.;:!?)'"’”·])/;

/**
 * `shown` where a label stood, followed by the particle that came after the label chosen again
 * for `word` (the name in full, which `shown` may cut). Returns the replacement and how much of
 * `rest` it took.
 */
function attach(word: string, shown: string, rest: string): { text: string; used: number } {
  for (const pair of PARTICLES)
    for (const written of pair) {
      if (!rest.startsWith(written) || !AFTER_PARTICLE.test(rest.slice(written.length))) continue;
      const chosen = withParticle(word, pair[0], pair[1]).slice(word.length);
      return { text: shown + chosen, used: written.length };
    }
  return { text: shown, used: 0 };
}

/**
 * Replace every match of `re` in `text` by the name `name` gives for it, choosing again the particle that follows.
 * A name of a page or source is set in quotation marks, cut when it is long.
 */
function replaceWithParticles(
  text: string,
  re: RegExp,
  name: (m: RegExpExecArray) => { word: string; quote?: boolean } | null,
): string {
  let out = '';
  let at = 0;
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const got = name(m);
    if (!got) continue;
    const cut = got.quote ? cutName(got.word) : got.word;
    const word = got.quote ? `‘${got.word}’` : got.word;
    const shown = got.quote ? `‘${cut}’` : cut;
    const rest = text.slice(m.index + m[0].length);
    const { text: put, used } = attach(word, shown, rest);
    out += text.slice(at, m.index) + put;
    at = m.index + m[0].length + used;
    re.lastIndex = at;
  }
  return out + text.slice(at);
}

/** Sentences: a full stop, question or exclamation mark and a space, not after an abbreviation or an initial. */
function sentences(text: string): string[] {
  const parts = text.split(/(?<=[.!?。])\s+/);
  const out: string[] = [];
  for (const p of parts) {
    const last = out.at(-1);
    if (last && /(?:\b(?:Co|Ltd|Inc|Corp|No|vs|etc|e\.g|i\.e|Fig|p)\.|\b[A-Z]\.)$/.test(last))
      out[out.length - 1] = `${last} ${p}`;
    else if (p.trim()) out.push(p.trim());
  }
  return out;
}

/** A sentence that only concludes: the action it names is on screen already. */
const CONCLUSION =
  /^(?:따라서|그러므로|그래서|이에 따라|결론적으로|결국|Therefore|Thus|Hence|So|As a result|Accordingly)(?=[\s,]|$)/;

/** The reply format's names of page kinds and actions, in the words of the reason's own language. */
const CODES = [
  'outlook_over_time',
  'comparison',
  'concept_across_sources',
  'change_history',
  'findings_across_studies',
  'briefing',
  'explainer',
  'roundup',
  'new_page',
  'dated_section',
  'extend',
  'link',
  'merge',
  'hold',
] as const;

function codeWords(korean: boolean): Map<string, string> {
  const t = translator(korean ? 'ko' : 'en');
  const words = new Map<string, string>();
  for (const code of CODES) {
    const kind = `page.article.pageKind.${code}`;
    const action = `editorial.code.${code}`;
    words.set(code, t.has(kind) ? t(kind) : t.has(action) ? t(action) : code);
  }
  return words;
}

/** One sentence with its numbers put back as names, or null when it is about passages alone. */
function plainSentence(s: string, names: Numbered, passages: string): string | null {
  let x = s.replace(/\[([DSP]\d{1,3})\]/g, '$1').replace(ONLY_LABELS, '');
  if (STARTS_WITH_PASSAGES.test(x)) return null;
  // A passage named by what it says keeps what it says; a page or a source is named by the name this viewer knows.
  x = replaceWithParticles(x, LABEL_WITH_NOTE, (m) => {
    const n = Number(m[2]);
    const note = m[3]!.trim();
    if (m[1] === 'S') return { word: note || passages };
    const name = m[1] === 'P' ? names.page(n) : names.document(n);
    return name ? { word: name, quote: true } : note ? { word: note } : null;
  });
  x = replaceWithParticles(x, BARE_PAGE_OR_DOCUMENT, (m) => {
    const name = m[1] === 'P' ? names.page(Number(m[2])) : names.document(Number(m[2]));
    return name ? { word: name, quote: true } : null;
  });
  x = replaceWithParticles(x, BARE_PASSAGES, () => ({ word: passages }));
  return x
    .replace(/\(\s*\)/g, '')
    .replace(/\s+([,.;:!?)])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** The reason with its numbers put back as names (`full`), and the one sentence that says why (`brief`). */
export function plainReason(reason: string, names: Numbered): { full: string; brief: string } {
  const text = reason.replace(/\s+/g, ' ').trim();
  if (!text) return { full: '', brief: '' };
  const korean = /[가-힣]/.test(text);
  const passages = korean ? '근거 구간' : 'passages';
  const words = codeWords(korean);
  // In Korean the format's words stand out as Latin letters; in English only the ones with an underscore are not English.
  const code = new RegExp(
    `(?<![A-Za-z0-9_])(${CODES.filter((c) => korean || c.includes('_')).join('|')})(?![A-Za-z0-9_])`,
    'g',
  );
  const kept = sentences(text)
    .map((s) => plainSentence(s, names, passages))
    .filter((s): s is string => !!s)
    .map((s) =>
      replaceWithParticles(s, code, (m) => {
        const word = words.get(m[1]!);
        return word ? { word } : null;
      }),
    );
  if (kept.length === 0) return { full: '', brief: '' };
  const reasons = kept.filter((s) => !CONCLUSION.test(s));
  return { full: kept.join(' '), brief: reasons.at(-1) ?? kept[0]! };
}
