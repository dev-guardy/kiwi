/**
 * An equation of an HWP file as a line of text: its script (the language Hancom's equation editor writes, "{a} over
 * {b}", "sqrt {x}", "x ^{2}", "LEFT ( … RIGHT )") written the way a person types a formula in running text:
 * "a/b", "√x", "x^2", "(…)". Read inline where the equation stands, it keeps a sentence whole ("…를 미분하면 2x+1
 * 이므로") for its readers, for search and for the models that write from it, none of which draw the equation.
 *
 * Only the script's own words are read as symbols; anything else in it is kept as written. Pure.
 */

/** The script's words for symbols, as the editor's reference lists them. */
const SYMBOLS: Record<string, string> = {
  times: '×',
  cdot: '·',
  div: '÷',
  pm: '±',
  mp: '∓',
  le: '≤',
  leq: '≤',
  ge: '≥',
  geq: '≥',
  ne: '≠',
  neq: '≠',
  approx: '≈',
  sim: '∼',
  equiv: '≡',
  inf: '∞',
  INF: '∞',
  infty: '∞',
  infinity: '∞',
  therefore: '∴',
  because: '∵',
  in: '∈',
  notin: '∉',
  subset: '⊂',
  supset: '⊃',
  cup: '∪',
  cap: '∩',
  emptyset: '∅',
  forall: '∀',
  exist: '∃',
  partial: '∂',
  nabla: '∇',
  angle: '∠',
  perp: '⊥',
  prime: '′',
  deg: '°',
  degree: '°',
  rarrow: '→',
  larrow: '←',
  lrarrow: '↔',
  RARROW: '⇒',
  LARROW: '⇐',
  LRARROW: '⇔',
  sum: '∑',
  SUM: '∑',
  prod: '∏',
  PROD: '∏',
  int: '∫',
  INT: '∫',
  oint: '∮',
  lim: 'lim',
  Lim: 'lim',
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  pi: 'π',
  rho: 'ρ',
  sigma: 'σ',
  tau: 'τ',
  phi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  ALPHA: 'Α',
  BETA: 'Β',
  GAMMA: 'Γ',
  DELTA: 'Δ',
  THETA: 'Θ',
  LAMBDA: 'Λ',
  PI: 'Π',
  SIGMA: 'Σ',
  PHI: 'Φ',
  PSI: 'Ψ',
  OMEGA: 'Ω',
};

/** Words of the script that set how a part is drawn, not what it says. */
const STYLE = new Set([
  'rm',
  'it',
  'bold',
  'LEFT',
  'RIGHT',
  'left',
  'right',
  'BIG',
  'big',
  'under',
  'bar',
  'vec',
  'hat',
  'dot',
  'ddot',
  'tilde',
  'acute',
  'grave',
  'check',
  'arch',
]);

/** A group that needs no brackets to be read as one: a number, a letter or a word, a symbol before one. */
export const SIMPLE = /^(?:√?[\p{L}\p{N}.′°]+|[\p{S}\p{P}])$/u;

/** Spaces closed up around what joins two things ("a + b" is "a+b"). */
export const closedUp = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*([+\-=×÷/<>≤≥≠±^_→←])\s*/g, '$1')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')');

/** A run of the script without groups: "a over b" set as "a/b". */
function flat(text: string): string {
  let t = text.replace(/\s+/g, ' ').trim();
  for (let guard = 0; guard < 50 && /(?:^|\s)over(?:\s|$)/.test(t); guard++) {
    const next = t.replace(/(\S+)\s+over\s+(\S+)/, '$1/$2');
    if (next === t) break;
    t = next;
  }
  return closedUp(t);
}

export function equationText(script: string): string {
  let s = script
    // Spacing marks, and the editor's line and column breaks.
    .replace(/[~`#&]/g, ' ')
    // Comparisons typed as two marks.
    .replace(/<=/g, '≤')
    .replace(/>=/g, '≥')
    .replace(/!=/g, '≠')
    .replace(/->/g, '→')
    .replace(/[A-Za-z]+/g, (word) => (STYLE.has(word) ? ' ' : (SYMBOLS[word] ?? (word === 'sqrt' ? '√' : word))))
    .replace(/√\s+/g, '√');
  // Groups from the innermost out, "over" read inside each: kept bare where they are one thing, else in brackets.
  for (let guard = 0; guard < 200 && /\{[^{}]*\}/.test(s); guard++)
    s = s.replace(/\{([^{}]*)\}/g, (_m, inner: string) => {
      const t = flat(inner);
      return !t ? '' : SIMPLE.test(t) || /^\([^()]*\)$/.test(t) ? t : `(${t})`;
    });
  return flat(s.replace(/[{}]/g, ' '));
}
