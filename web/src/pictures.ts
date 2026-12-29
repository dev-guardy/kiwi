/**
 * Pictures standing in table cells (server/src/parse/cell-pictures.ts). A passage's text holds a
 * token where a picture stood, `{{그림:3f9a0c1d2e4b5a69}}`; a page's table is given its passage's
 * tokens as the server reads the page (server/src/compile/table-pictures.ts). The picture is asked
 * for through the passage, which decides who may see it.
 */
import { at } from './space';

export const PICTURE = /\{\{(?:그림|사진|picture|image|photo)\s*[:：]\s*([0-9a-f]{16})\s*\}\}/gi;

/** The pictures a text names, by their digits. */
export const picturesIn = (text: string): string[] => [...text.matchAll(PICTURE)].map((m) => m[1]!.toLowerCase());

/** A picture of a passage, as the server gives it; `w` asks for it no wider than that. */
export const pictureUrl = (segment: string, picture: string, w?: number): string =>
  at(`/api/media/${segment}/${picture}${w ? `?w=${w}` : ''}`);

/** The text without its picture tokens. */
export const withoutPictures = (text: string): string => text.replace(PICTURE, '').replace(/[ \t]{2,}/g, ' ');

/** Which passage holds each picture, among the passages given: where a page's pictures are fetched from. */
export function pictureSources(segments: Array<{ id: string; text: string }>): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of segments) for (const p of picturesIn(s.text)) if (!out.has(p)) out.set(p, s.id);
  return out;
}
