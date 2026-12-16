/**
 * Korean joins words with a middle dot (인사·복무, 영구·준영구·30년). A browser may break a line before the dot, and the
 * next line then starts with it, which reads as a mistake; no setting of CSS stops it (line-break and word-break were
 * tried, 2026-12-16). Each word is kept whole with the dot after it instead, so a line may break after a dot and never
 * before one. The dot stays as it was written, with nothing invisible beside it: text copied from the page still finds
 * itself in a search. The server writes the same into the pages it sends (server api/seo.ts, keepDots).
 */
import type { ReactNode } from 'react';

/** A word and the middle dot after it (인사·, 30년·), or after a space ("보안 ·"): the space before a dot is no place to break either. */
const DOT_UNIT = /[^\s·・ㆍ]+ ?[·・ㆍ]/g;
const HAS_DOT = /[·・ㆍ]/;

/** A text with each word and the dot after it on one line. The text itself when it has no dot. */
export function keepDots(text: string, key = ''): ReactNode {
  if (!HAS_DOT.test(text)) return text;
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(DOT_UNIT)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push(
      <span key={`${key}.${m.index}`} className="nb">
        {m[0]}
      </span>,
    );
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** A node of the HTML tree react-markdown builds (hast), as far as this step reads it. */
interface Hast {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Hast[];
}

/** keepDots as a step of react-markdown (rehypePlugins), over every text of the tree but code's. */
export function rehypeKeepDots() {
  const walk = (node: Hast) => {
    if (!node.children || node.tagName === 'code' || node.tagName === 'pre') return;
    const next: Hast[] = [];
    for (const child of node.children) {
      const value = child.type === 'text' ? child.value : undefined;
      if (!value || !HAS_DOT.test(value)) {
        walk(child);
        next.push(child);
        continue;
      }
      let at = 0;
      for (const m of value.matchAll(DOT_UNIT)) {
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

/**
 * A mark that is a button (the written answer's numbers, components/AnswerText.tsx) kept on the line of the word before
 * it, with the marks right after it: a word joiner does that for a link, but Chrome may still put a button alone on the
 * next line when it does not fit (2026-12-16, one width in sixty). The word and its marks are one piece instead.
 * `isMark` says which elements are such marks.
 */
export function rehypeKeepMarks(isMark: (href: string) => boolean) {
  const mark = (n: Hast | undefined) =>
    n?.type === 'element' && n.tagName === 'a' && isMark(String(n.properties?.href ?? ''));
  const walk = (node: Hast) => {
    if (!node.children) return;
    const kids = node.children;
    const next: Hast[] = [];
    for (let i = 0; i < kids.length; i++) {
      const child = kids[i]!;
      if (!mark(child)) {
        walk(child);
        next.push(child);
        continue;
      }
      // The marks in a row, and the last word before them, out of the text it ends.
      const marks: Hast[] = [child];
      while (mark(kids[i + 1])) marks.push(kids[++i]!);
      const before = next.at(-1);
      const word = before?.type === 'text' ? /\S+$/.exec(before.value ?? '') : null;
      if (before && word) {
        before.value = before.value!.slice(0, word.index);
        if (!before.value) next.pop();
      }
      next.push({
        type: 'element',
        tagName: 'span',
        properties: { className: ['nb'] },
        children: [...(word ? [{ type: 'text', value: word[0] }] : []), ...marks],
      });
    }
    node.children = next;
  };
  return () => (tree: Hast) => walk(tree);
}
