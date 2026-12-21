/**
 * The parts of an Office package (Open Packaging Conventions) and what points from one to another: a document's
 * relationships, each a type and a part it names. What a Word document, a workbook and a deck share.
 */
import { parseXml, type XmlElement } from './xml.ts';
import type { Zip } from './zip.ts';

const local = (el: XmlElement) => el.name.slice(el.name.indexOf(':') + 1);

/** Resolve a relationship target against the part that holds it. */
export function resolvePart(from: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = from.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

/** A part's relationships by id: the last segment of each type ("chart", "header") and the part it names, inside the package. */
export function relationships(zip: Zip, part: string): Map<string, { type: string; target: string }> {
  const dir = part.split('/').slice(0, -1).join('/');
  const base = part.split('/').pop()!;
  const bytes = zip.read(`${dir ? `${dir}/` : ''}_rels/${base}.rels`);
  const out = new Map<string, { type: string; target: string }>();
  if (!bytes) return out;
  const root = parseXml(bytes).children.find((c) => local(c) === 'Relationships');
  for (const r of root?.children.filter((c) => local(c) === 'Relationship') ?? []) {
    if (r.attrs.TargetMode === 'External') continue;
    out.set(r.attrs.Id ?? '', { type: r.attrs.Type ?? '', target: resolvePart(part, r.attrs.Target ?? '') });
  }
  return out;
}
