/** The words of a page set so that a line does not end where none should (unparted.ts), in React and in react-markdown. */
import type { ReactNode } from 'react';
import { HAS_UNIT, type Hast, UNIT } from './unparted';

/** A text with each of those places on one line. The text itself when it has none. */
export function keepTogether(text: string, key = ''): ReactNode {
  if (!HAS_UNIT.test(text)) return text;
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(UNIT)) {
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

/** What a text is made of when it arrives word by word: the words, and the spaces between them. */
const WORDS = /\S+|\s+/g;

/**
 * Each word of a text in an element of its own (`.w`), so that the stylesheet can bring it up as it arrives. Words that
 * were there stay the elements they were, whatever is added after them: React knows them by their place among the spans
 * beside them, so a word is one span whether it stands alone, takes a middle dot or a citation's mark. The last of the
 * plugins, and only while the text is being written: what is finished is plain text again.
 */
export function rehypeWords() {
  const walk = (node: Hast) => {
    if (!node.children || node.tagName === 'code' || node.tagName === 'pre') return;
    node.children = node.children.flatMap((child): Hast[] => {
      if (child.type === 'text' && child.value?.trim()) {
        return (child.value.match(WORDS) ?? []).map((word) =>
          word.trim()
            ? {
                type: 'element',
                tagName: 'span',
                properties: { className: ['w'] },
                children: [{ type: 'text', value: word }],
              }
            : { type: 'text', value: word },
        );
      }
      if (child.tagName === 'span') child.properties = { className: ['nb', 'w'] };
      else walk(child);
      return [child];
    });
  };
  return (tree: Hast) => walk(tree);
}

/**
 * A Markdown text cut off where it has been written to, made to read as what it will be: bold words are bold from their
 * first letter and not from their last, and a citation is not seen half written ("[1").
 */
export function closedSoFar(text: string): string {
  const cut = text.replace(/\s*\[[^\]\n]*$/, '').replace(/\*+$/, '');
  return (cut.match(/\*\*/g)?.length ?? 0) % 2 ? `${cut}**` : cut;
}
