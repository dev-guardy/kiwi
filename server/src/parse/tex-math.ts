/**
 * A formula written in TeX as a line of text, the way a person types one in running text: "\frac{a+b}{c}" is "(a+b)/c",
 * "\sqrt{d_k}" is "√(d_k)", "\alpha \leq 1" is "α≤1". Papers, notes and notebooks write their formulas so; read as
 * they stand, the commands are words nobody searches for, and their marks are taken for a text's own. As with the
 * equations of office files (parse/equation.ts), nothing here draws a formula. Pure.
 */
import { closedUp } from './equation.ts';

const pairs = (s: string): Array<[string, string]> =>
  s
    .trim()
    .split(/\s+/)
    .map((p) => p.split(':') as [string, string]);

/** What a command stands for. */
const SYMBOLS = new Map<string, string>([
  ...pairs(`alpha:α beta:β gamma:γ delta:δ epsilon:ε varepsilon:ε zeta:ζ eta:η theta:θ vartheta:ϑ iota:ι kappa:κ
    lambda:λ mu:μ nu:ν xi:ξ pi:π varpi:ϖ rho:ρ varrho:ϱ sigma:σ varsigma:ς tau:τ upsilon:υ phi:φ varphi:φ chi:χ psi:ψ
    omega:ω Gamma:Γ Delta:Δ Theta:Θ Lambda:Λ Xi:Ξ Pi:Π Sigma:Σ Upsilon:Υ Phi:Φ Psi:Ψ Omega:Ω
    times:× cdot:· cdotp:· div:÷ pm:± mp:∓ ast:∗ star:⋆ circ:∘ bullet:• oplus:⊕ ominus:⊖ otimes:⊗ odot:⊙ wedge:∧
    land:∧ vee:∨ lor:∨ neg:¬ lnot:¬ cap:∩ cup:∪ setminus:∖ uplus:⊎ sqcup:⊔ sqcap:⊓ dagger:† ddagger:‡
    le:≤ leq:≤ leqslant:≤ ge:≥ geq:≥ geqslant:≥ ne:≠ neq:≠ ll:≪ gg:≫ approx:≈ sim:∼ simeq:≃ cong:≅ equiv:≡
    propto:∝ prec:≺ succ:≻ preceq:⪯ succeq:⪰ in:∈ ni:∋ notin:∉ subset:⊂ supset:⊃ subseteq:⊆ supseteq:⊇
    subsetneq:⊊ mid:| vert:| lvert:| rvert:| Vert:‖ lVert:‖ rVert:‖ parallel:∥ perp:⊥ models:⊨ vdash:⊢ top:⊤ bot:⊥
    triangleq:≜ doteq:≐ asymp:≍ forall:∀ exists:∃ nexists:∄ emptyset:∅ varnothing:∅ infty:∞ partial:∂ nabla:∇
    angle:∠ triangle:△ square:□ Box:□ blacksquare:■ prime:′ degree:° hbar:ℏ ell:ℓ Re:ℜ Im:ℑ aleph:ℵ
    to:→ rightarrow:→ longrightarrow:→ mapsto:↦ longmapsto:↦ hookrightarrow:↪ gets:← leftarrow:← leftrightarrow:↔
    Rightarrow:⇒ Longrightarrow:⇒ implies:⇒ Leftarrow:⇐ impliedby:⇐ Leftrightarrow:⇔ Longleftrightarrow:⇔ iff:⇔
    uparrow:↑ downarrow:↓ Uparrow:⇑ Downarrow:⇓ nearrow:↗ searrow:↘ therefore:∴ because:∵
    sum:∑ prod:∏ coprod:∐ int:∫ iint:∬ iiint:∭ oint:∮ bigcup:⋃ bigcap:⋂ bigoplus:⨁ bigotimes:⨂ bigwedge:⋀ bigvee:⋁
    ldots:… cdots:… dots:… dotsc:… dotsb:… vdots:⋮ ddots:⋱ langle:⟨ rangle:⟩ lfloor:⌊ rfloor:⌋ lceil:⌈ rceil:⌉
    lbrace:{ rbrace:} lbrack:[ rbrack:] checkmark:✓ copyright:© pounds:£ euro:€ S:§ P:¶`),
  ['colon', ':'],
  ['backslash', '\\'],
]);
/** Commands that only set how what follows is drawn. */
const DRAWN =
  /^(?:left|right|middle|[bB]igg?[lrm]?|displaystyle|textstyle|scriptstyle|scriptscriptstyle|limits|nolimits|nonumber|notag|mathstrut|strut|hfill|allowbreak|rm|bf|it|cal|sf|tt|boldmath|protect|hline|tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)$/;
/** Commands that keep what is in their braces, and only set it in another face. */
const FACE =
  /^(?:text\w*|math\w+|mbox|hbox|operatorname\*?|boldsymbol|bm|pmb|ensuremath|overline|underline|overbrace|underbrace|widehat|widetilde|phantom|smash|boxed|fbox|cancel|style)$/;
/** Marks over a letter. */
const OVER = new Map<string, string>([
  ['hat', '\u0302'],
  ['widehat', '\u0302'],
  ['tilde', '\u0303'],
  ['widetilde', '\u0303'],
  ['bar', '\u0304'],
  ['overline', '\u0304'],
  ['vec', '\u20d7'],
  ['dot', '\u0307'],
  ['ddot', '\u0308'],
  ['check', '\u030c'],
  ['acute', '\u0301'],
  ['grave', '\u0300'],
  ['breve', '\u0306'],
]);
/** Commands with something in braces that is told to the program that sets them, and to no reader. */
const TOLD = /^(?:label|tag|vspace|hspace|kern|mkern|mskip|hskip|color|phantom|hphantom|vphantom)\*?$/;
const DEEPEST = 60;

/** What stands in braces from `at`, or the one letter or command there; and where it ends. */
export function argumentAt(s: string, at: number): { text: string; end: number } {
  let i = at;
  while (/\s/.test(s[i] ?? '')) i++;
  if (s[i] === '{') {
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === '{') depth++;
      else if (s[j] === '}' && --depth === 0) return { text: s.slice(i + 1, j), end: j + 1 };
    }
    return { text: s.slice(i + 1), end: s.length };
  }
  const command = /^\\(?:[a-zA-Z]+\*?|.)/.exec(s.slice(i, i + 40))?.[0];
  if (command) return { text: command, end: i + command.length };
  const letter = [...s.slice(i, i + 2)][0] ?? '';
  return { text: letter, end: i + letter.length };
}

/** What is raised, set low or divided needs no brackets when it is one word, one number, one sign, or has them. */
const ONE = /^(?:\p{L}+′*|[\p{N}.]+|[^\p{L}\p{N}]|√[\p{L}\p{N}]|\([^()]*\))$/u;
const grouped = (t: string): string => (ONE.test(t) ? t : `(${t})`);

function run(s: string, depth: number): string {
  if (depth > DEEPEST) return s;
  let out = '';
  let i = 0;
  const arg = (): string => {
    const a = argumentAt(s, i);
    i = a.end;
    return closedUp(run(a.text, depth + 1));
  };
  const option = (): string => {
    const m = /^\s*\[([^\]]*)\]/.exec(s.slice(i));
    if (!m) return '';
    i += m[0].length;
    return m[1]!;
  };
  while (i < s.length) {
    const c = s[i]!;
    if (c === '^' || c === '_') {
      i++;
      const t = arg();
      if (c === '^' && /^[∘°]$/.test(t)) out = `${out.trimEnd()}°`;
      else if (c === '^' && /^′+$/.test(t)) out += t;
      else if (t) out += `${c}${grouped(t)}`;
      continue;
    }
    if (c === '{' || c === '}') {
      i++;
      continue;
    }
    if (c === '&' || c === '~') {
      out += ' ';
      i++;
      continue;
    }
    if (c === "'") {
      out += '′';
      i++;
      continue;
    }
    if (c !== '\\') {
      out += c;
      i++;
      continue;
    }
    const name = /^\\([a-zA-Z]+\*?|[\s\S])/.exec(s.slice(i, i + 42))?.[1];
    if (!name) break;
    i += name.length + 1;
    const symbol = SYMBOLS.get(name);
    if (name === '\\') {
      option();
      out += '; ';
    } else if (/^[,;:!> ]$/.test(name) || name === 'quad' || name === 'qquad') out += name === '!' ? '' : ' ';
    else if (name === '|') out += '‖';
    else if (/^[^a-zA-Z]$/.test(name)) out += name;
    else if (/^[dtc]?frac$/.test(name)) {
      const above = arg();
      // What is multiplied by it stands apart: "d/dt g", not "d/dtg".
      out += `${grouped(above)}/${grouped(arg())}${/^\s*(?:[\p{L}\p{N}({]|\\[a-zA-Z])/u.test(s.slice(i)) ? ' ' : ''}`;
    } else if (/^[dt]?binom$/.test(name)) out += `C(${arg()}, ${arg()})`;
    else if (name === 'sqrt') {
      const root = option();
      const of = arg();
      out += root ? `${of.length > 1 ? `(${of})` : of}^(1/${closedUp(run(root, depth + 1))})` : `√${grouped(of)}`;
    } else if (name === 'not') {
      const t = arg();
      out += t ? `${t}\u0338`.normalize('NFC') : '';
    } else if (/^(?:over|under)set$|^stackrel$/.test(name)) {
      const by = arg();
      out += name === 'underset' ? `${arg()}_${grouped(by)}` : `${arg()}^${grouped(by)}`;
    } else if (name === 'begin') {
      const of = arg().replace(/\*$/, '');
      const { inner, end } = withinBegin(s, i, of);
      i = end;
      if (/^(?:array|tabular|alignat|alignedat)$/.test(of)) inner.from = argumentAt(inner.text, 0).end;
      out += said(inner.text.slice(inner.from), of, depth);
    } else if (OVER.has(name)) {
      const t = arg();
      out += [...t].length === 1 ? `${t}${OVER.get(name)}`.normalize('NFC') : t;
    } else if (TOLD.test(name)) arg();
    else if (name === 'textcolor') {
      arg();
      out += arg();
    } else if (FACE.test(name)) {
      const a = argumentAt(s, i);
      i = a.end;
      // Words within a formula keep the spaces around them.
      out += /^(?:text|mbox|hbox)/.test(name)
        ? run(a.text.replace(/(?<!\\)\$/g, ''), depth + 1)
        : closedUp(run(a.text, depth + 1));
    } else if (symbol !== undefined) {
      out += symbol;
    } else if (!DRAWN.test(name)) {
      // A function by its name ("log", "max", "softmax"), with room before what it is of.
      out += `${/[\p{L}\p{N})]$/u.test(out) ? ' ' : ''}${name.replace(/\*$/, '')}${/^\s*[\p{L}\p{N}\\]/u.test(s.slice(i)) ? ' ' : ''}`;
    } else if (/^(?:left|right|middle|[bB]igg?[lrm]?)$/.test(name) && s[i] === '.') i++;
  }
  return out;
}

/** What stands between a \begin that ends before `at` and its \end. */
export function withinBegin(
  s: string,
  at: number,
  name: string,
): { inner: { text: string; from: number }; end: number } {
  const mark = new RegExp(String.raw`\\(begin|end)\s*\{${name.replace(/[^a-zA-Z]/g, '\\$&')}\*?\}`, 'g');
  mark.lastIndex = at;
  let depth = 1;
  for (let m = mark.exec(s); m; m = mark.exec(s)) {
    depth += m[1] === 'begin' ? 1 : -1;
    if (!depth) return { inner: { text: s.slice(at, m.index), from: 0 }, end: m.index + m[0].length };
  }
  return { inner: { text: s.slice(at), from: 0 }, end: s.length };
}

/** A part of a formula set in rows: a matrix in brackets, the cases one after the other. */
function said(text: string, kind: string, depth: number): string {
  const inside = closedUp(run(text, depth + 1)).replace(/(?:;\s*)+$/, '');
  if (!/matrix$|^array$/.test(kind)) return inside;
  const rows = text
    .split(/\\\\/)
    .map((r) =>
      r
        .split('&')
        .map((c) => closedUp(run(c, depth + 1)))
        .join(', ')
        .trim(),
    )
    .filter((r) => r.replace(/[, ]/g, ''));
  return `[${rows.join('; ')}]`;
}

/** A formula in TeX, without the marks it stands between, as a line of text. */
export function mathText(tex: string): string {
  const said = closedUp(run(tex, 0))
    .replace(/(?:;\s*)+$/, '')
    .replace(/\s+([,.;])/g, '$1')
    .trim();
  // One that only lowers or raises the end of a word of the text: "H$_2$O", "BERT$_{\text{LARGE}}$", "the 7$^{th}$".
  const [, sign, end] = /^([_^])\(?([\p{L}\p{N}][\p{L}\p{N} -]*)\)?$/u.exec(said) ?? [];
  if (sign === '_') return /^\d+$/.test(end!) ? end! : /^\p{L}{2}/u.test(end!) ? ` ${end}` : said;
  return sign && /^(?:st|nd|rd|th)$/.test(end!) ? end! : said;
}

/** Whether what stands between two dollar signs is a formula, and no two prices. */
const FORMULA = /[\\^_=<>+]|^\s*[a-zA-Z](?:\s*\([^)]*\))?\s*$|^[\d.]*[a-zA-Z]$/;

/** The formulas in a text put as text: "$…$", "$$…$$", "\(…\)", "\[…\]". `shown` gives what stands for each. */
export function mathIn(text: string, shown: (said: string, own: boolean) => string): string {
  // What one is read as is no text to look for the next in.
  const read: string[] = [];
  const put = (f: string, own: boolean) => `\u0000${read.push(shown(mathText(f), own)) - 1}\u0000`;
  return (
    text
      // In a page, a sign that would open a tag is written by its name.
      .replace(/(?<=\$[^$\n]*)&(lt|gt|amp);(?=[^$\n]*\$)/g, (_m, sign: string) => ({ lt: '<', gt: '>' })[sign] ?? '&')
      .replace(/(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$/g, (_m, f: string) => put(f, true))
      .replace(/(?<!\\)\\\[([\s\S]+?)\\\]/g, (m, f: string) => (/\\[a-zA-Z]|[\^_=]/.test(f) ? put(f, true) : m))
      .replace(/(?<!\\)\\\(([^\n]+?)\\\)/g, (m, f: string) =>
        /\\[a-zA-Z]|[\^_=]|^\s*[a-zA-Z]\s*$/.test(f) ? put(f, false) : m,
      )
      .replace(/(?<=[\p{L}\p{N})])\$([_^][^$\n]*[^\s$\\])\$/gu, (_m, f: string) => put(f, false))
      .replace(/(?<![\\$\p{L}\p{N}])\$(?=[^\s$])([^$\n]*?[^\s$\\])\$(?![\d$])/gu, (m, f: string) =>
        FORMULA.test(f) ? put(f, false) : m,
      )
      .replace(/\u0000(\d+)\u0000/g, (_m, n: string) => read[Number(n)]!)
  );
}
