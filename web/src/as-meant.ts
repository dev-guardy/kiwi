/**
 * Markdown read as its writer meant it, in two places where the letter of the rules says otherwise.
 *
 * - Bold words before a particle: "**사용자(지시한 사람)**에게". Markdown closes bold only where a space or a mark follows
 *   the closing asterisks, or a letter stands before them; Korean writes a particle straight after, so a run that ends
 *   in a bracket, a quotation mark or "%" stays as it was typed, asterisks and all.
 * - HTML is text: "<div>" is shown as it was written. Markdown takes such a line, and all that follow it up to a blank
 *   one, out of its hands, and the marks of the citations among them were left as addresses.
 * - A line break inside a table's cell, "<br>": the only way to write one there, and the only HTML that is read.
 * - An address typed in a line of Korean: "홈페이지(http://example.org)에 접속한다". Markdown takes an address up to the next
 *   space, the bracket and the particle with it, and the link led nowhere.
 */

/** A node of the tree react-markdown builds before HTML (mdast), as far as this step reads it. */
export interface Mdast {
  type: string;
  value?: string;
  url?: string;
  children?: Mdast[];
}

const BREAK = /<br\s*\/?>/i;

/** Marks that close or open words around an address and are in none. */
const BESIDE = /[“”‘’「」『』《》〈〉【】、。]/;
/** A host with a word of another script straight after it: "example.org에서". */
const HOST = /^(?:https?:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?=[^\x00-\x7F])/i;

/**
 * How much of a run without a space is the address it begins with: up to a bracket that closes one opened before the
 * address, a quotation mark, or a particle written straight after its host. The server cuts addresses the same way
 * (server/src/api/seo.ts, addressIn): keep the two in step. Pure.
 */
export function addressIn(run: string): string {
  let end = run.length;
  let open = 0;
  for (let i = 0; i < run.length; i++) {
    const c = run[i]!;
    if (c === '(') open++;
    else if (c === ')' && --open < 0) end = i;
    else if (BESIDE.test(c)) end = i;
    if (end < run.length) break;
  }
  const host = HOST.exec(run.slice(0, end))?.[0];
  return run.slice(0, host ? host.length : end).replace(/[?!.,:;*_~'"]+$/, '');
}

/** What a remark plugin is given to say how the text is read (unified's processor, as far as this step uses it). */
interface Reader {
  data: () => object;
}

export function remarkAsMeant(this: Reader) {
  const data = this.data() as { micromarkExtensions?: unknown[] };
  data.micromarkExtensions ??= [];
  data.micromarkExtensions.push({ disable: { null: ['htmlFlow', 'htmlText'] } });
  return (tree: Mdast) => walk(tree);
}

function walk(node: Mdast): void {
  if (!node.children) return;
  for (const child of node.children) walk(child);
  if (node.children.some((c) => c.type === 'text' && BREAK.test(c.value ?? '')))
    node.children = node.children.flatMap((c): Mdast[] =>
      c.type !== 'text'
        ? [c]
        : c
            .value!.split(BREAK)
            .flatMap((value, i) => [...(i ? [{ type: 'break' }] : []), ...(value ? [{ type: 'text', value }] : [])]),
    );
  if (node.children.some((c) => c.type === 'link')) node.children = joined(node.children.flatMap(withAddress));
  if (node.children.some((c) => c.type === 'text' && c.value?.includes('**'))) node.children = withBold(node.children);
}

/** A link Markdown made of an address in the text, cut to the address. One somebody wrote as a link stays. */
function withAddress(node: Mdast): Mdast[] {
  const shown = node.type === 'link' && node.children?.length === 1 ? node.children[0]!.value : undefined;
  const url = node.url ?? '';
  if (!shown || (url !== shown && url !== `http://${shown}`)) return [node];
  const address = addressIn(shown);
  if (address.length === shown.length) return [node];
  return [
    { ...node, url: url.slice(0, url.length - shown.length + address.length), children: [text(address)] },
    text(shown.slice(address.length)),
  ];
}

const text = (value: string): Mdast => ({ type: 'text', value });

/** Text beside text is one run again. */
function joined(nodes: readonly Mdast[]): Mdast[] {
  return nodes.reduce<Mdast[]>((all, n) => {
    const last = all.at(-1);
    if (n.type === 'text' && last?.type === 'text') last.value = `${last.value}${n.value}`;
    else all.push(n.type === 'text' ? { ...n } : n);
    return all;
  }, []);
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
  return joined(out);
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
