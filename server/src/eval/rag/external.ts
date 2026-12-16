/**
 * Another system's contexts, brought in to be answered from and graded like the rest (`ext:<name>`).
 *
 * The comparison is not only against the ways of retrieving that are built in here. Whatever finds
 * context for a question (a graph-based pipeline, a hosted search, last year's system) writes down what
 * it found, and the same answering model, the same budget and the same judge say what that was worth.
 * `eval rag export` writes the documents and the questions out for such a system to read.
 *
 * The file is JSON: for each question's id, the context that system found, best first, as a list of
 * pieces (`{"title": "...", "text": "..."}`, or bare strings), or as one string where the system hands
 * over a single block.
 *
 *   { "q_1f2e…": [{ "title": "Report A", "text": "…" }, "a bare piece of text"], "q_9a0c…": "one block" }
 */
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { External, Item } from './types.ts';

const Piece = z.union([
  z.string(),
  z.object({ title: z.string().nullish(), where: z.string().nullish(), text: z.string() }),
]);
const File = z.record(z.string(), z.union([z.string(), z.array(Piece)]));

/** The contexts of one system by question, as items. */
export function externalItems(arm: External, raw: unknown): Map<string, Item[]> {
  const out = new Map<string, Item[]>();
  for (const [id, found] of Object.entries(File.parse(raw))) {
    const pieces = typeof found === 'string' ? [found] : found;
    out.set(
      id,
      pieces.flatMap((p, i): Item[] => {
        const piece = typeof p === 'string' ? { text: p } : p;
        return piece.text.trim()
          ? [
              {
                ref: `${arm}:${id}:${i + 1}`,
                title: piece.title?.trim() ?? '',
                where: ('where' in piece ? piece.where?.trim() : '') ?? '',
                text: piece.text,
                segment_ids: [],
              },
            ]
          : [];
      }),
    );
  }
  return out;
}

/** `name=path` as given on the command line: the arm it names, and what its file holds. */
export async function readExternal(spec: string): Promise<[External, Map<string, Item[]>]> {
  const at = spec.indexOf('=');
  const [name, path] = [spec.slice(0, at).trim(), spec.slice(at + 1).trim()];
  if (at < 1 || !path || !/^[a-z0-9][a-z0-9._-]*$/i.test(name))
    throw new Error(`--external takes name=file.json (a name of letters, digits, dots and dashes): ${spec}`);
  const arm: External = `ext:${name}`;
  return [arm, externalItems(arm, JSON.parse(await readFile(path, 'utf8')))];
}
