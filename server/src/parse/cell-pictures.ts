import { randomBytes } from 'node:crypto';

/**
 * Pictures that stand in a table's cells: a column of photographs beside names, a flag beside a
 * country, a product shot in its row. Such a picture belongs to its cell, not to the page: it is
 * kept in the cell's text as a token, {{그림:3f9a0c1d2e4b5a69}} (the first 16 hex digits of the
 * picture's hash), and shown where it stood.
 *
 * The token is syntax, the same in every content language, as {{원문:…}} is. A page that copies a
 * table keeps its tokens as they were; the passage it cites that holds one is what lets a reader
 * have the picture (api: /api/media/:segment/:picture), so a page never shows more than its
 * sources do. Sixteen digits name a picture well beyond any collection's size.
 */
export const PICTURE_DIGITS = 16;

/** The token for a picture in a passage's text. */
export const cellPicture = (hash: string): string => `{{그림:${hash.slice(0, PICTURE_DIGITS)}}}`;

/** A picture token. A model may spell the word in its own language. */
export const PICTURE = /\{\{(?:그림|사진|picture|image|photo)\s*[:：]\s*([0-9a-f]{16})\s*\}\}/gi;

/**
 * The text with only the tokens that name one of the file's own pictures (`held`, their digits). A token is how a passage
 * comes to show a picture on its document's terms (api: /api/media/:segment/:picture), so a file whose words spell a token
 * for themselves (a text file, a page quoting one) must not name a picture some other file holds.
 */
export const ownPictures = (text: string, held: ReadonlySet<string>): string =>
  text.replace(PICTURE, (token, digits: string) => (held.has(digits.toLowerCase()) ? token : ''));

/** The pictures a text holds, by the digits its tokens give. */
export function picturesIn(text: string): string[] {
  return [...text.matchAll(PICTURE)].map((m) => m[1]!.toLowerCase());
}

/**
 * The text as a model is given it (llm/client.ts): a token is syntax for storing and showing a picture, and a model
 * reads its digits as figures and copies it badly. Its cell stays, empty, as a cell whose picture is not described.
 */
export const forModel = (text: string): string => text.replace(PICTURE, '');

/** The text with its tokens blanked, letter for letter: what is checked against what a model read, at the same offsets. */
export const blankPictures = (text: string): string => text.replace(PICTURE, (m) => ' '.repeat(m.length));

/** The text without its picture tokens (what search and similarity read), spaces they leave closed up. */
export const withoutPictures = (text: string): string =>
  text
    .replace(PICTURE, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\|/g, ' |');

/** Whether a table row says anything besides its pictures. */
export const rowHasWords = (row: string): boolean => /[^\s|]/.test(withoutPictures(row));

/**
 * Pictures met in a table's cells before they are kept: an HTML table, a Word file's, an HWP table's. Each stands
 * in its cell as a token of the same shape with digits of its own, so that merged cells are laid out as a kept one's
 * are (table.ts, expandCells), and is given its picture's digits once the picture is kept, or taken out.
 *
 * A picture is its cell's where its row has words: a photograph beside a name, a flag beside a country, a tick in a
 * comparison. A row of pictures alone is a figure laid out in a grid: its pictures are figures, after the table.
 */
export class CellStandIns {
  private readonly bytes = new Map<string, Uint8Array>();
  private readonly kept = new Map<string, string | undefined>();

  /** A stand-in for these bytes, to put in the cell's text. */
  add(data: Uint8Array): string {
    const digits = randomBytes(PICTURE_DIGITS / 2).toString('hex');
    this.bytes.set(digits, data);
    return cellPicture(digits);
  }

  /** The pictures standing in a text that is no table after all (a box drawn round text): figures, in order. */
  release(text: string): Uint8Array[] {
    return picturesIn(text).flatMap((d) => (this.bytes.has(d) ? [this.bytes.get(d)!] : []));
  }

  /**
   * Rows with their stand-ins settled. In a row with words each becomes its picture's token, as `keep` keeps it (the
   * picture's hash, or undefined for one too small, blank or broken); a row without words loses its stand-ins, and
   * their pictures are given back in order, to be figures after the table.
   */
  async settle(
    rows: string[],
    keep: (data: Uint8Array) => Promise<string | undefined>,
  ): Promise<{ rows: string[]; figures: Uint8Array[] }> {
    const figures: Uint8Array[] = [];
    const out: string[] = [];
    for (const row of rows) {
      const mine = picturesIn(row).filter((d) => this.bytes.has(d));
      if (mine.length === 0) {
        out.push(row);
        continue;
      }
      const worded = rowHasWords(row);
      let text = row;
      for (const d of mine) {
        let hash: string | undefined;
        if (worded) {
          if (!this.kept.has(d)) this.kept.set(d, await keep(this.bytes.get(d)!));
          hash = this.kept.get(d);
        } else figures.push(this.bytes.get(d)!);
        text = text.replace(cellPicture(d), hash ? cellPicture(hash) : '');
      }
      out.push(text.replace(/[ \t]{2,}/g, ' '));
    }
    return { rows: out, figures };
  }
}
