/**
 * Markdown read as its writer meant it, in two places where the letter of the rules says otherwise.
 *
 * - Bold words before a particle: "**사용자(지시한 사람)**에게". Markdown closes bold only where a space or a mark follows
 *   the closing asterisks, or a letter stands before them; Korean writes a particle straight after, so a run that ends
 *   in a bracket, a quotation mark or "%" stays as it was typed, asterisks and all.
 * - A line break inside a table's cell, "<br>": the only way to write one there, and the only HTML that is read.
 */

/** A node of the tree react-markdown builds before HTML (mdast), as far as this step reads it. */
export interface Mdast {
  type: string;
  value?: string;
  children?: Mdast[];
}

const BREAK = /^<br\s*\/?>$/i;

export function remarkAsMeant() {
  return (tree: Mdast) => walk(tree);
}

function walk(node: Mdast): void {
  if (!node.children) return;
  for (const child of node.children) walk(child);
  if (node.children.some((c) => c.type === 'html' && BREAK.test(c.value?.trim() ?? '')))
    node.children = node.children.map((c) =>
      c.type === 'html' && BREAK.test(c.value?.trim() ?? '') ? { type: 'break' } : c,
    );
  if (node.children.some((c) => c.type === 'text' && c.value?.includes('**'))) node.children = withBold(node.children);
}

/** The pairs of asterisks left as text, made the bold words between them; one without its other stays as it is. */
function withBold(nodes: readonly Mdast[]): Mdast[] {
  // Taken apart at each pair of asterisks: null stands for one.
  const pieces = nodes.flatMap((n): Array<Mdast | null> => {
    if (n.type !== 'text' || !n.value?.includes('**')) return [n];
    return n.value
      .split('**')
      .flatMap((value, i) => [...(i ? [null] : []), ...(value ? [{ type: 'text', value }] : [])]);
  });
  const out: Mdast[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i]!;
    if (piece !== null) {
      out.push(piece);
      continue;
    }
    const end = pieces.indexOf(null, i + 1);
    const inside = end > i ? (pieces.slice(i + 1, end) as Mdast[]) : [];
    // "** note" opens nothing, nor does a run that ends in a space.
    if (inside.length && !/^\s/.test(inside[0]!.value ?? '') && !/\s$/.test(inside.at(-1)!.value ?? '')) {
      out.push({ type: 'strong', children: inside });
      i = end;
    } else out.push({ type: 'text', value: '**' });
  }
  // Text beside text is one run again.
  return out.reduce<Mdast[]>((all, n) => {
    const last = all.at(-1);
    if (n.type === 'text' && last?.type === 'text') last.value = `${last.value}${n.value}`;
    else all.push(n.type === 'text' ? { ...n } : n);
    return all;
  }, []);
}

/**
 * One line of a comment with its bold words closed: a line that opens bold and never closes it is bold to its end, and
 * asterisks that close nothing go.
 */
export function boldClosed(line: string): string {
  if ((line.match(/\*\*/g)?.length ?? 0) % 2 === 0) return line;
  const last = line.lastIndexOf('**');
  if (/^\s*(?:[-*]\s+|\d+[.)]\s+)?\*\*\S/.test(line) && line.indexOf('**') === last) return `${line.trimEnd()}**`;
  return /^\s/.test(line.slice(last + 2)) && !line.slice(0, last).trim()
    ? line
    : line.slice(0, last) + line.slice(last + 2);
}
