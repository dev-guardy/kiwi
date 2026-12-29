/**
 * Looking at pictures.
 *
 * Two jobs, both done once per distinct picture and remembered by its hash:
 *   - a figure inside a document is described, so that it can be found by search,
 *     cited by an article, and shown where it explains something;
 *   - a page that is only a picture (a scan, a photographed notice) is read for its text.
 *
 * What the model says about a picture is a reading, not the source. Readers are
 * always shown the picture itself next to it.
 */
import { z } from 'zod';
import { config } from '../config.ts';
import { prompts, transcriptFigure } from '../content/index.ts';
import { chat, chatJson } from './client.ts';
import { legible } from './legible.ts';

export const visionEnabled = () => !!config.vision.model;

export const FIGURE_KINDS = [
  'photo',
  'diagram',
  'chart',
  'table',
  'map',
  'screenshot',
  'form',
  'document',
  'decoration',
] as const;

/**
 * Line breaks a model wrote as JSON writes them, once too often: the words then hold a backslash and an n where a line
 * ends. Told from words that have them (a path, a formula's "\nabla") by there being several, no line break and no
 * other backslash. Pure.
 */
export function withLineBreaks(text: string): string {
  if (text.includes('\n') || (text.match(/\\n/g)?.length ?? 0) < 2) return text;
  return /\\(?!n)|\\n(?:abla|u|e|eq)\b/.test(text) ? text : text.replaceAll('\\n', '\n');
}

/**
 * The words of a picture a model wrote as a page of HTML ("<html><body><div>출장 번호</div>…"), each on its line. Only a
 * page with nothing but words in it is one: a photograph of someone's code keeps its tags. Pure.
 */
export function withoutTags(text: string): string {
  if (!/^\s*<html>\s*<body>/i.test(text)) return text;
  return text
    .replace(/<\/t[dh]>\s*<t[dh][^<>]*>/gi, ' | ')
    .replace(/<(?:br\s*\/?|\/(?:div|p|tr|li|h[1-6]))>/gi, '\n')
    .replace(/<\/?[a-z][^<>]*>/gi, '')
    .replace(/&(amp|lt|gt|quot|nbsp);/g, (_, name: string) => ENTITIES[name]!)
    .replace(/[ \t]*\n\s*/g, '\n')
    .trim();
}
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' };

/** The words in a picture as lines of text, however the model wrote them down. */
export const wordsInPicture = (text: string): string => withoutTags(withLineBreaks(text));

const Reading = z.object({
  kind: z.enum(FIGURE_KINDS).catch('photo'),
  description: z.string().max(1600).catch(''),
  text: z.string().max(6000).catch('').transform(wordsInPicture),
});
/**
 * `v`: the instructions it was read with, as kept (ingest/figures.ts, FIGURE_READING). `checked`: a picture read as a
 * photo or a document was looked at again for being only decoration (looksDecorative).
 */
export type FigureReading = z.infer<typeof Reading> & { v?: number; checked?: boolean };

/** Describe a figure. `context` is the text around it in the document. */
export async function readFigure(
  image: { mime: string; data: Uint8Array },
  context: { title?: string; caption?: string; near?: string },
  taskId?: string,
): Promise<FigureReading> {
  const say = prompts.vision.figure;
  const lines = [
    context.title ? say.document(context.title) : '',
    context.caption ? say.caption(context.caption) : '',
    context.near ? say.near(context.near.slice(0, 1200)) : '',
  ].filter(Boolean);
  const [shown = image] = await legible(image, { bands: false });
  const r = await chatJson(
    {
      purpose: 'vision.figure',
      system: say.system,
      user: say.user(lines.join('\n')),
      images: [shown],
      maxTokens: 2500,
      temperature: 0.1,
      // The words in the picture come last, and are all a loop can cost.
      keepBeforeLoop: true,
      taskId,
    },
    Reading,
  );
  return { ...r, description: ownWords(r.description, `${r.text} ${context.caption ?? ''} ${context.near ?? ''}`) };
}

const Recheck = z.object({
  printed: z.string().max(600).catch(''),
  reading_right: z.boolean().catch(true),
  fixes: z
    .array(z.object({ misread: z.string().max(300).catch(''), printed: z.string().max(300).catch('') }))
    .max(12)
    .catch([]),
});
export type Recheck = z.infer<typeof Recheck>;

/**
 * A second look at a picture whose reading a person said is wrong: what the picture prints where they point, whether
 * the reading had it, and where it did not, what was misread as what (social/reading.ts). The picture is drawn large
 * enough to read (llm/legible.ts); the reading and the person are both told to be doubted.
 */
export async function recheckReading(
  image: { mime: string; data: Uint8Array },
  passage: string,
  comment: string,
  taskId?: string,
): Promise<Recheck> {
  const [shown = image] = await legible(image, { bands: false });
  return chatJson(
    {
      purpose: 'vision.recheck',
      system: prompts.vision.recheck.system,
      user: prompts.vision.recheck.user(passage.slice(0, 4000), comment.slice(0, 1500)),
      images: [shown],
      maxTokens: 1200,
      temperature: 0,
      taskId,
    },
    Recheck,
  );
}

const Decorative = z.object({ decorative: z.boolean().catch(false) });

/**
 * A second look at a picture read as a photo or as a document, by the text model from what the picture was read to
 * show: the vision model calls a cover, a seal or a heading set as a picture a document often enough, and such a
 * picture is offered nowhere (ingest/figures.ts drops it, ingest/reread-figures.ts stops offering it). Only those two
 * kinds are asked about: a table, a diagram, a chart, a form or a screenshot tells something by what it is.
 */
export async function looksDecorative(
  r: Pick<FigureReading, 'kind' | 'description' | 'text'>,
  context: { title?: string; near: string },
  taskId?: string,
): Promise<boolean> {
  if (r.kind !== 'photo' && r.kind !== 'document') return r.kind === 'decoration';
  const say = prompts.vision.decorative;
  const out = await chatJson(
    {
      purpose: 'vision.decorative',
      system: say.system,
      user: say.user({
        title: context.title ?? '',
        kind: r.kind,
        description: r.description,
        text: r.text.slice(0, 600),
        context: context.near.slice(0, 800),
      }),
      maxTokens: 60,
      temperature: 0,
      taskId,
    },
    Decorative,
  ).catch(() => ({ decorative: false }));
  return out.decorative;
}

const Page = z.object({
  lines: z.array(z.string().max(4000)).max(400).catch([]),
  // Parts of the page that are pictures, not text: described so they are not lost.
  figures: z.array(z.string().max(600)).max(12).catch([]),
});

/**
 * Take a Markdown transcript apart into the lines the rest of the pipeline works with: one paragraph,
 * item or table row per line, and what the model said about pictures on the page set aside.
 * Forgiving about what models add although told not to: code fences, heading marks, emphasis,
 * the separator row of a table.
 */
export function linesOfTranscript(markdown: string): { lines: string[]; figures: string[] } {
  const lines: string[] = [];
  const figures: string[] = [];
  for (const raw of markdown.replace(/\r/g, '').split('\n')) {
    let l = raw.replace(/\s+/g, ' ').trim();
    if (!l || /^```/.test(l)) continue;
    // "|---|:--:|" carries no text.
    if (/^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{0,}:?\s*$/.test(l)) continue;
    const figure = transcriptFigure(l);
    if (figure) {
      figures.push(figure);
      continue;
    }
    if (l.startsWith('|')) {
      // A row is kept in one shape whatever the spacing: "| a | b |".
      const cells = l
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) =>
          c
            .replace(/<br\s*\/?>/gi, ' ')
            .replace(/\*\*/g, '')
            .trim(),
        );
      if (cells.every((c) => !c)) continue;
      lines.push(`| ${cells.join(' | ')} |`);
      continue;
    }
    l = l
      .replace(/^#{1,6}\s+/, '')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/<br\s*\/?>/gi, ' ')
      .trim();
    // A rule between sections, or a lone list mark, is not text.
    if (!l || /^([-*_]\s*){3,}$/.test(l) || /^[-*+]$/.test(l)) continue;
    lines.push(l);
  }
  return { lines: lines.slice(0, 400), figures: figures.slice(0, 12) };
}

/**
 * A description is written by the model, in Korean. Ideographs in it that the picture's own text does not
 * have are another language leaking in ("지원方案的 개요"); taking them out leaves the sentence readable.
 */
export function koreanOnly(description: string, own: string): string {
  return description
    .replace(/\p{Script=Han}+/gu, (run) => (own.includes(run) ? run : ''))
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,])/g, '$1')
    .trim();
}

/** Only Korean has that leak to mend; in another content language a description stays as the model wrote it. */
const ownWords = config.contentLang === 'ko' ? koreanOnly : (description: string) => description.trim();

/** Read a drawn slide: the arrangement from the picture, the wording from the text taken out of the file. */
export async function readSlide(
  image: { mime: string; data: Uint8Array },
  extracted: string[],
  taskId?: string,
): Promise<{ lines: string[]; figures: string[] }> {
  const user = prompts.vision.slide.user(extracted.join('\n').slice(0, 6000));
  const [shown = image] = await legible(image, { bands: false });
  const page = await chatJson(
    {
      purpose: 'vision.slide',
      system: prompts.vision.slide.system,
      user,
      images: [shown],
      maxTokens: 6000,
      temperature: 0,
      taskId,
    },
    Page,
  );
  const lines = page.lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const own = `${extracted.join(' ')} ${lines.join(' ')}`;
  return { lines, figures: page.figures.map((f) => ownWords(f, own)).filter(Boolean) };
}

/**
 * Read the text of a page that is a picture.
 *
 * A page is transcribed as Markdown, not as JSON. Small vision models are trained on exactly that
 * (a page in, its Markdown out) and do it reliably; asked for a JSON array of lines the same model
 * breaks sentences at the line ends of the scan and scatters table cells. The Markdown is taken
 * apart here instead (see linesOfTranscript).
 */
export async function readPage(
  image: { mime: string; data: Uint8Array },
  taskId?: string,
): Promise<{ lines: string[]; figures: string[] }> {
  // Drawn large enough to read its letters, and a long page in bands from the top (llm/legible.ts).
  const bands = await legible(image, { bands: true });
  const read = await Promise.all(
    bands.map((band) =>
      chat({
        purpose: 'vision.page',
        system: prompts.vision.page.system,
        user: prompts.vision.page.user,
        images: [band],
        maxTokens: 8000,
        temperature: 0,
        taskId,
      }),
    ),
  );
  // A transcript cut off by the output limit is still the top of the page, which is better than no page.
  const parts = read.map((res) => linesOfTranscript(res.text));
  return { lines: parts.flatMap((p) => p.lines), figures: parts.flatMap((p) => p.figures) };
}
