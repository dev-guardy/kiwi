import { cellPicture } from './cell-pictures.ts';
import { decodeText, splitLines } from './encoding.ts';
import { FigureSink } from './figures.ts';
import { oneThingEach, rowLine } from './table.ts';
import type { Line, ParsedFile } from './types.ts';
import { decodeEntities } from './xml.ts';

export function parsePlain(data: Uint8Array, format: 'txt' | 'md'): ParsedFile {
  const lines: Line[] = [];
  let titleHint: string | undefined;
  for (const raw of splitLines(decodeText(data).replace(/^﻿/, ''))) {
    const t = raw.replace(/\s+$/g, '');
    if (!t.trim()) continue;
    const h = format === 'md' ? /^(#{1,6})\s+(.*)$/.exec(t) : null;
    if (h) {
      const text = (h[2] ?? '').trim();
      if (h[1]!.length === 1 && !titleHint) titleHint = text;
      lines.push({ text, heading: h[1]!.length });
    } else lines.push({ text: t.trim() });
  }
  return { format, lines, titleHint, warnings: [] };
}

export async function parseDocx(data: Uint8Array): Promise<ParsedFile> {
  const mammoth = (await import('mammoth')).default;
  // Markdown keeps headings and table rows as recognisable lines.
  // Pictures are taken out as they are met and leave a numbered mark where they stood.
  const pictures: Uint8Array[] = [];
  const res = await mammoth.convertToHtml(
    { buffer: Buffer.from(data) },
    {
      convertImage: mammoth.images.imgElement(async (image) => {
        pictures.push(new Uint8Array(await image.readAsBuffer()));
        return { src: `figure:${pictures.length - 1}` };
      }),
    },
  );
  const sink = new FigureSink();
  const figureLines: Array<Line | undefined> = [];
  const lines: Line[] = [];
  /** Lines for the pictures marked inside a piece of HTML, in order. */
  const figuresIn = async (html: string): Promise<Line[]> => {
    const out: Line[] = [];
    for (const m of html.matchAll(/<img\b[^>]*>/g)) {
      const n = Number(/\bsrc="figure:(\d+)"/.exec(m[0])?.[1] ?? -1);
      if (!pictures[n]) continue;
      const alt = /\balt="([^"]*)"/.exec(m[0])?.[1];
      figureLines[n] ??= await sink.add(pictures[n]!, {
        caption:
          alt &&
          !/^(?:그림|picture|image)\s*\d*$/i.test(alt.trim()) &&
          !/\.(?:png|jpe?g|gif|bmp|emf|wmf)$/i.test(alt.trim())
            ? strip(alt)
            : undefined,
      });
      if (figureLines[n]) out.push(figureLines[n]!);
    }
    return out;
  };
  let titleHint: string | undefined;
  const strip = (s: string) =>
    s
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      // Every other entity in one pass: "&amp;lt;" is the text "&lt;", not "<".
      .replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (e) => decodeEntities(e))
      .replace(/\s+/g, ' ')
      .trim();
  // A table with nothing side by side in it is a box drawn round text: its cells' paragraphs are read as they are.
  const cellsOf = (row: string) => [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => c[1]!);
  const body = res.value.replace(/<table\b[^>]*>((?:(?!<table\b)[\s\S])*?)<\/table>/g, (whole, inner: string) => {
    const rows = [...inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((r) => cellsOf(r[1]!));
    const holds = rows.map((row) => row.map((h, i) => strip(h) || (h.includes('<img') ? `\u0000${i}` : '')));
    return rows.length && oneThingEach(holds) ? rows.flat().join('') : whole;
  });
  const re = /<(h[1-6]|p|tr|li)\b[^>]*>([\s\S]*?)<\/\1>/g;
  for (const m of body.matchAll(re)) {
    const tag = m[1]!;
    if (tag === 'tr') {
      const cellHtml = cellsOf(m[2]!);
      const cells = cellHtml.map(strip);
      // A row of pictures alone is a figure laid out in a grid: its pictures follow it.
      if (!cells.some(Boolean)) {
        lines.push(...(await figuresIn(m[2]!)));
        continue;
      }
      // In a row with words, a cell's pictures are its own, before its words (parse/cell-pictures.ts).
      const shown: string[] = [];
      for (const [i, h] of cellHtml.entries()) {
        const own: string[] = [];
        for (const img of h.matchAll(/<img\b[^>]*\bsrc="figure:(\d+)"/g)) {
          const data = pictures[Number(img[1])];
          const hash = data && (await sink.add(data, { cell: true }))?.figure?.hash;
          if (hash) own.push(cellPicture(hash));
        }
        shown.push([...own, cells[i]].filter(Boolean).join(' '));
      }
      lines.push({ text: rowLine(shown), table: true });
      continue;
    }
    const text = strip(m[2]!);
    if (!text) {
      lines.push(...(await figuresIn(m[2]!)));
      continue;
    }
    if (tag.startsWith('h')) {
      const level = Number(tag[1]);
      if (level === 1 && !titleHint) titleHint = text;
      lines.push({ text, heading: level });
    } else lines.push({ text });
    lines.push(...(await figuresIn(m[2]!)));
  }
  return {
    format: 'docx',
    lines,
    titleHint,
    warnings: [...res.messages.filter((x) => x.type === 'error').map((x) => x.message), ...sink.warnings()],
    media: sink.media,
  };
}
