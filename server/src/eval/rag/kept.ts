/**
 * What a model wrote for the baseline's techniques, kept on disk: the line that situates a chunk in its
 * document, the summary of a cluster of chunks, the passage imagined for a question, the other ways of
 * asking it. A run asks for each once. The next run over the same documents and questions reads them
 * back: it costs no model call, and it compares the same index and the same queries as the run before.
 *
 * One JSON file per kind of writing, under DATA_DIR/eval/rag/kept. They quote the documents and stay in
 * the data directory with the questions.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '../../config.ts';
import { sha256 } from '../../util/ids.ts';

/** New writings after which the file is written again, so that a run that stops loses little. */
const SAVE_EVERY = 100;

export class Kept {
  private entries: Map<string, string> | undefined;
  private unsaved = 0;
  private saving: Promise<void> = Promise.resolve();
  private readonly file: string;

  constructor(name: string, dir = join(config.dataDir, 'eval', 'rag', 'kept')) {
    this.file = join(dir, `${name}.json`);
  }

  private async all(): Promise<Map<string, string>> {
    if (!this.entries) {
      const text = await readFile(this.file, 'utf8').catch(() => '{}');
      this.entries = new Map(Object.entries(JSON.parse(text) as Record<string, string>));
    }
    return this.entries;
  }

  /** What was written for `key` (what it was written from, in full: the model, the instruction, the text), or what `write` writes now. */
  async once(key: string[], write: () => Promise<string>): Promise<string> {
    const all = await this.all();
    const id = sha256(key.join('\n\u0000')).slice(0, 40);
    const have = all.get(id);
    if (have !== undefined) return have;
    const made = await write();
    all.set(id, made);
    if (++this.unsaved >= SAVE_EVERY) await this.save();
    return made;
  }

  /**
   * Written whole, under another name first: a run stopped while writing leaves the file as it was. What another
   * run wrote into the file meanwhile is kept: two runs over different readers' libraries share what they have in
   * common, and neither takes the other's writings away.
   */
  async save(): Promise<void> {
    if (!this.entries || this.unsaved === 0) return this.saving;
    this.unsaved = 0;
    const mine = this.entries;
    this.saving = this.saving.then(async () => {
      await mkdir(join(this.file, '..'), { recursive: true });
      const there = JSON.parse(await readFile(this.file, 'utf8').catch(() => '{}')) as Record<string, string>;
      for (const [id, text] of Object.entries(there)) if (!mine.has(id)) mine.set(id, text);
      await writeFile(`${this.file}.part`, JSON.stringify(Object.fromEntries(mine)));
      await rename(`${this.file}.part`, this.file);
    });
    return this.saving;
  }
}
