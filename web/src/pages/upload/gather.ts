/**
 * A folder of files as it is sent: a note goes with the pictures it shows in it, a page a browser saved without the
 * programs beside it, a paper in several files as one (server/src/ingest/pack.ts, whose rules these are).
 *
 * It is done here and not on the server, since a file is known by its hash before it is sent (sha256.ts): what is
 * hashed is what is kept.
 */
import { filled, holdsOthers, packed } from '../../../../server/src/ingest/pack.ts';

/** A file as it was chosen (pick.ts). */
interface Picked {
  file: File;
  path: string;
  /** How many of the other files chosen were put into it. */
  holds?: number;
}

/** Notes are texts: one larger than this is a data file under another name, and goes as it is. */
const TEXT_MOST = 8 * 1024 * 1024;
/** The largest file made here: what the server takes at the most is known only later, and a browser holds it in memory. */
const MOST = 100 * 1024 * 1024;
const PICTURES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
};
const typeOf = (path: string) => PICTURES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()];

/** Bytes turned into letters at once: a call takes only so many arguments. */
const AT_ONCE = 0x8000;
async function uriOf(file: File, type: string): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let said = '';
  for (let i = 0; i < bytes.length; i += AT_ONCE) said += String.fromCharCode(...bytes.subarray(i, i + AT_ONCE));
  return `data:${type};base64,${btoa(said)}`;
}

export async function gathered(picked: Picked[]): Promise<Picked[]> {
  const holders = picked.filter((p) => holdsOthers(p.path) && p.file.size <= TEXT_MOST);
  if (picked.length < 2 || !holders.length) return picked;
  const texts = new Map<Picked, string>();
  try {
    for (const p of picked)
      if (p.file.size <= TEXT_MOST && (holdsOthers(p.path) || /\.bbl$/i.test(p.path))) {
        const text = await p.file.text();
        // In another encoding than this: the server reads it, and it goes as it is.
        if (!text.includes('\ufffd')) texts.set(p, text);
      }
    const files = picked.map((p) => ({ path: p.path, size: p.file.size, from: p }));
    const together = packed(files, {
      textOf: (f) => texts.get(f.from),
      isPicture: (f) => !!typeOf(f.path),
      most: MOST,
    });
    const out: Picked[] = [];
    for (const { file, whole } of together) {
      if (!whole) {
        out.push(file.from);
        continue;
      }
      const uris: string[] = [];
      for (const p of whole.pictures) uris.push(await uriOf(p.from.file, typeOf(p.path)!));
      const { name, type, lastModified } = file.from.file;
      out.push({
        path: file.path,
        file: new File([filled(whole.text, uris)], name, { type, lastModified }),
        holds: whole.used.length,
      });
    }
    return out;
  } catch {
    // A file that cannot be read is told of when it is hashed.
    return picked;
  }
}
