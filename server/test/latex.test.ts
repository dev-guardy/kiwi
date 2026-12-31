/** LaTeX (parse/latex.ts) and the formulas in it and in Markdown (parse/tex-math.ts), read as they are printed. */
import { describe, expect, it } from 'vitest';
import { parseFile } from '../src/parse/index.ts';
import { mathText } from '../src/parse/tex-math.ts';

const read = async (text: string, format: 'tex' | 'md') => {
  const r = await parseFile(new TextEncoder().encode(text), format);
  return { title: r.titleHint, lines: r.lines.map((l) => (l.heading ? `${'#'.repeat(l.heading)} ${l.text}` : l.text)) };
};

describe('a formula', () => {
  it.each([
    [String.raw`\frac{a+b}{c}`, '(a+b)/c'],
    [String.raw`\sqrt{d_k}`, '√(d_k)'],
    [String.raw`x_{i}^{2} \leq \alpha`, 'x_i^2≤α'],
    [String.raw`e^{2i\pi} = 1`, 'e^(2iπ)=1'],
    [String.raw`\frac{d}{dt}g_{ij}`, 'd/dt g_ij'],
    [String.raw`\hat{y} = \mathrm{softmax}(W x + b)`, 'ŷ=softmax(W x+b)'],
    [String.raw`\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}`, '[1, 2; 3, 4]'],
    [
      String.raw`f(x) = \begin{cases} x & \text{if } x > 0 \\ 0 & \text{otherwise} \end{cases}`,
      'f(x)=x if x>0; 0 otherwise',
    ],
    [String.raw`90^\circ`, '90°'],
    [String.raw`O(n \log n)`, 'O(n log n)'],
    [String.raw`_{\small\textsc{LARGE}}`, ' LARGE'],
    ['^{th}', 'th'],
    ['_c', '_c'],
  ])('%s is %s', (tex, text) => expect(mathText(tex)).toBe(text));
});

describe('a note with formulas', () => {
  it('says them, and leaves prices and programs alone', async () => {
    const { lines } = await read(
      [
        'The head is $h = \\frac{p}{\\rho g}$, and $n_1 * n_2$ of them.',
        '',
        'It costs $5 today and $10 tomorrow, and `$HOME/$USER` is a path.',
        '',
        'H$_2$O and BERT$_{\\text{LARGE}}$ at T$_c$, \\$3.',
        '',
        '```sh',
        'echo $A_1 $B_1',
        '```',
        '',
        '$$',
        'E = mc^2',
        '$$',
      ].join('\n'),
      'md',
    );
    expect(lines).toEqual([
      'The head is h=p/(ρ g), and n_1 * n_2 of them.',
      'It costs $5 today and $10 tomorrow, and $HOME/$USER is a path.',
      'H2O and BERT LARGE at T_c, $3.',
      '```sh\necho $A_1 $B_1\n```',
      'E=mc^2',
    ]);
  });
});

describe('a paper', () => {
  const paper = String.raw`\documentclass{article}
\usepackage{amsmath}
\newcommand{\tide}[1]{\mathrm{tide}(#1)}
\newtheorem{lemma}{Lemma}
\title{Lamps and Tides}
\author{Ida Fenn\thanks{Harbour Institute} \and Ole Brandt$^{1}$}
\begin{document}
\maketitle
\begin{abstract}
We watch 12\% of the lamps. % not said
\end{abstract}
\section{Lamps}\label{sec:lamps}
A lamp \emph{burns} --- see Section~\ref{sec:tides}, Table~\ref{tab:lamps} and \cite{fenn,brandt}.
\subsection{Oil}
\begin{itemize}
\item whale
\item[(b)] rape: $\tide{x}$
\end{itemize}
\begin{table}
\begin{tabular}{l|r}
\hline
Lamp & Hours \\ \hline
North & 12 \\
\multicolumn{2}{c}{none} \\
\end{tabular}
\caption{Hours each lamp burned}\label{tab:lamps}
\end{table}
\section{Tides}
\label{sec:tides}
\begin{equation}\label{eq:h} h = \frac{p}{\rho g} \end{equation}
By \eqref{eq:h}, water rises.
\begin{lemma}[Fenn] Water falls. \end{lemma}
\begin{verbatim}
\lamp{1}
\end{verbatim}
\begin{thebibliography}{9}
\bibitem{brandt} O. Brandt. \newblock Oil. 1990.
\bibitem{fenn} I. Fenn. Lamps. 1984.
\end{thebibliography}
\end{document}
`;

  it('is read as it is printed, with the numbers it counts', async () => {
    const { title, lines } = await read(paper, 'tex');
    expect(title).toBe('Lamps and Tides');
    expect(lines).toEqual([
      '# Lamps and Tides',
      'Ida Fenn[1], Ole Brandt',
      '## Abstract',
      'We watch 12% of the lamps.',
      '### 1 Lamps',
      'A lamp burns — see Section 2, Table 1 and [2, 1].',
      '#### 1.1 Oil',
      '- whale',
      '- (b) rape: tide(x)',
      '| Lamp | Hours |',
      '| North | 12 |',
      '| none | none |',
      'Table 1: Hours each lamp burned',
      '### 2 Tides',
      'h=p/(ρ g) (1)',
      'By (1), water rises.',
      'Lemma 1 (Fenn). Water falls.',
      '```\n\\lamp{1}\n```',
      '## References',
      '[1] O. Brandt. Oil. 1990.',
      '[2] I. Fenn. Lamps. 1984.',
      '[1] Harbour Institute',
    ]);
  });

  it('that calls itself without end is read all the same', async () => {
    const loop = String.raw`\newcommand{\a}{\b\b}\newcommand{\b}{\a\a}\begin{document}Lamp \a $\a$ lit.\end{document}`;
    const { lines } = await read(loop, 'tex');
    expect(lines.join(' ')).toContain('Lamp');
  });
});
