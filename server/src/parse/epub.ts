/**
 * EPUB books: a ZIP of XHTML chapters in the order the package's spine gives. Each
 * chapter is read as HTML; pictures inside the book are kept, nothing outside it is
 * fetched. Books protected with DRM (META-INF/encryption.xml naming the chapters)
 * cannot be read.
 */
import { config } from '../config.ts';
import { words } from '../content/index.ts';
import { normForHash } from '../util/text.ts';
import { decodeText } from './encoding.ts';
import { FigureSink } from './figures.ts';
import { declaredCharset, htmlLines } from './html.ts';
import { type Line, type ParsedFile, ParseFailure, type ParseStats } from './types.ts';
import { parseXml, type XmlElement } from './xml.ts';
import { openZip } from './zip.ts';

const local = (el: XmlElement) => el.name.slice(el.name.indexOf(':') + 1);
function* all(el: XmlElement): Generator<XmlElement> {
  for (const c of el.children) {
    yield c;
    yield* all(c);
  }
}

function resolve(from: string, href: string): string {
  const clean = decodeURIComponent(href.split('#')[0]!.split('?')[0]!);
  if (clean.startsWith('/')) return clean.slice(1);
  const parts = from.split('/').slice(0, -1);
  for (const seg of clean.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

export async function parseEpub(data: Uint8Array): Promise<ParsedFile> {
  const zip = openZip(data, { maxTotal: config.parse.maxUnpackedBytes });
  const container = zip.read('META-INF/container.xml');
  const opfPath = container
    ? [...all(parseXml(container))].find((e) => local(e) === 'rootfile')?.attrs['full-path']
    : undefined;
  const opfBytes = opfPath ? zip.read(opfPath) : undefined;
  if (!opfPath || !opfBytes) throw new Error(words.parse.noBody);
  const encryption = zip.read('META-INF/encryption.xml');
  if (
    encryption &&
    /EncryptedData/.test(Buffer.from(encryption).toString('latin1')) &&
    !/obfuscation/i.test(Buffer.from(encryption).toString('latin1'))
  ) {
    throw new ParseFailure('encrypted', 'drm', words.parse.officeEncrypted);
  }
  const opf = [...all(parseXml(opfBytes))];
  const manifest = new Map<string, { href: string; type: string }>();
  for (const e of opf)
    if (local(e) === 'item' && e.attrs.id && e.attrs.href)
      manifest.set(e.attrs.id, { href: resolve(opfPath, e.attrs.href), type: e.attrs['media-type'] ?? '' });
  const spine = opf
    .filter((e) => local(e) === 'itemref' && e.attrs.linear !== 'no')
    .map((e) => manifest.get(e.attrs.idref ?? ''));
  const title = opf.find((e) => local(e) === 'title')?.text.trim() || undefined;
  const sink = new FigureSink();
  const lines: Line[] = [];
  const stats: ParseStats = {};
  let linked = 0;
  const most = config.parse.bookChapters;
  for (const item of spine.slice(0, most)) {
    if (!item || !/html|xml/.test(item.type)) continue;
    const bytes = zip.read(item.href);
    if (!bytes) continue;
    const r = await htmlLines(
      decodeText(bytes, declaredCharset(bytes)),
      { resolve: (src) => (/^[a-z][a-z0-9+.-]*:/i.test(src) ? undefined : zip.read(resolve(item.href, src))) },
      sink,
    );
    lines.push(...r.lines);
    linked += r.linked;
  }
  // What the book is called stands in its record, and often on no page of it but a picture of its cover.
  if (title && lines.length && !lines.slice(0, 40).some((l) => normForHash(l.text) === normForHash(title)))
    lines.unshift({ text: title, heading: 1 });
  const warnings: string[] = [];
  if (spine.length > most) stats.partsSkipped = spine.length - most;
  if (linked) {
    stats.remoteSkipped = linked;
    warnings.push(words.parse.picturesLinked(linked));
  }
  warnings.push(...sink.warnings());
  return { format: 'epub', lines, titleHint: title, warnings, media: sink.media, stats };
}
