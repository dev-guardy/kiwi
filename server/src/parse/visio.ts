/**
 * Visio drawings (.vsdx, .vsdm, .vstx, .vssx): a package of pages, each a tree of shapes placed from its lower left.
 * What a shape says, where it stands and what each connector is glued to are read here; what a drawing comes to is
 * told in drawing.ts.
 */
import { words } from '../content/index.ts';
import { type DrawnPage, drawnFile, type Join, MAX_GROUPS, type Shape } from './drawing.ts';
import { type ParsedFile, ParseFailure } from './types.ts';
import { at, childrenOf, decodeBytes, descendants, parseXml, type XmlElement } from './xml.ts';
import { openZip, type Zip } from './zip.ts';

/** The text of a shape stands among marks of its own (a run's style, a field with its value): they go, the words stay in their order. */
const withoutMarks = (xml: string): string => xml.replace(/<\/?(?:cp|pp|tp|fld)\b[^>]*>/g, '');

const read = (zip: Zip, name: string): XmlElement | undefined => {
  const data = zip.read(name);
  return data ? parseXml(withoutMarks(decodeBytes(data))) : undefined;
};

/** What a part refers to: relation id → part name. */
function related(zip: Zip, dir: string, part: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of childrenOf(at(read(zip, `${dir}_rels/${part}.rels`), 'Relationships'), 'Relationship')) {
    if (r.attrs.TargetMode === 'External') continue;
    const steps = (r.attrs.Target ?? '').startsWith('/') ? [] : dir.split('/').filter(Boolean);
    for (const s of (r.attrs.Target ?? '').split('/'))
      if (s === '..') steps.pop();
      else if (s && s !== '.') steps.push(s);
    out.set(r.attrs.Id ?? '', steps.join('/'));
  }
  return out;
}

const cell = (el: XmlElement | undefined, name: string): number | undefined => {
  const v = childrenOf(el, 'Cell').find((c) => c.attrs.N === name)?.attrs.V;
  return v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined;
};
const said = (shape: XmlElement | undefined): string =>
  (at(shape, 'Text')?.text ?? '')
    .split(/[\n\u2028]/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');

/** What a shape says when it says nothing itself: its master's words, as Visio prints them. */
function mastersOf(zip: Zip): Map<string, string> {
  const out = new Map<string, string>();
  const parts = related(zip, 'visio/masters/', 'masters.xml');
  for (const m of childrenOf(at(read(zip, 'visio/masters/masters.xml'), 'Masters'), 'Master')) {
    const part = parts.get(at(m, 'Rel')?.attrs['r:id'] ?? '');
    const top = part ? childrenOf(at(read(zip, part), 'MasterContents', 'Shapes'), 'Shape') : [];
    if (top.length === 1) out.set(m.attrs.ID ?? '', said(top[0]));
  }
  return out;
}

/** The connectors of a page that are glued at both ends. */
function joinsOf(contents: XmlElement | undefined, words: Map<string, string>): Join[] {
  const ends = new Map<string, { from?: string; to?: string }>();
  for (const c of childrenOf(at(contents, 'Connects'), 'Connect')) {
    const { FromSheet: by, FromCell: end, ToSheet: to } = c.attrs;
    if (!by || !to) continue;
    const joined = ends.get(by) ?? {};
    if (end?.startsWith('Begin')) joined.from = to;
    else if (end?.startsWith('End')) joined.to = to;
    ends.set(by, joined);
  }
  const drawn = new Map(descendants(contents, 'Shape').map((s) => [s.attrs.ID ?? '', s]));
  // An end's mark is a number, 0 for none; a connector that leaves it to its style says nothing here.
  const mark = (id: string, end: string) => {
    const v = cell(drawn.get(id), end);
    return v === undefined ? undefined : v > 0;
  };
  return [...ends].flatMap(([id, { from, to }]) =>
    from && to
      ? [{ from, to, label: words.get(id), heads: { from: mark(id, 'BeginArrow'), to: mark(id, 'EndArrow') } }]
      : [],
  );
}

export async function parseVisio(data: Uint8Array): Promise<ParsedFile> {
  const zip = openZip(data);
  const parts = related(zip, 'visio/pages/', 'pages.xml');
  const listed = childrenOf(at(read(zip, 'visio/pages/pages.xml'), 'Pages'), 'Page');
  if (!listed.length) throw new ParseFailure('failed', 'damaged', words.parse.zipBroken('visio/pages/pages.xml'));
  const masters = mastersOf(zip);
  // A background is printed behind other pages and is none of its own.
  const pages = listed
    .filter((p) => p.attrs.Background !== '1')
    .map((p): DrawnPage => {
      const part = parts.get(at(p, 'Rel')?.attrs['r:id'] ?? '');
      const contents = part ? at(read(zip, part), 'PageContents') : undefined;
      const rels = part ? related(zip, 'visio/pages/', part.slice(part.lastIndexOf('/') + 1)) : new Map();
      const height = cell(at(p, 'PageSheet'), 'PageHeight') ?? 0;
      const shapes: Shape[] = [];
      /** Groups opened, each shape's place counted from the page's lower left, which its group's place is added to. */
      const walk = (el: XmlElement | undefined, left: number, bottom: number, within: string[]) => {
        if (within.length > MAX_GROUPS) return;
        for (const s of childrenOf(at(el, 'Shapes'), 'Shape')) {
          const id = s.attrs.ID ?? '';
          const [w, h] = [cell(s, 'Width') ?? 0, cell(s, 'Height') ?? 0];
          const [x, y] = [cell(s, 'PinX'), cell(s, 'PinY')];
          const l = left + (x ?? 0) - (cell(s, 'LocPinX') ?? w / 2);
          const b = bottom + (y ?? 0) - (cell(s, 'LocPinY') ?? h / 2);
          const media = zip.read(rels.get(at(s, 'ForeignData', 'Rel')?.attrs['r:id'] ?? '') ?? '');
          shapes.push({
            id,
            text: at(s, 'Text') ? said(s) : (masters.get(s.attrs.Master ?? '') ?? ''),
            within,
            ...(x !== undefined && y !== undefined
              ? { box: { x: l, y: height - b - Math.abs(h), w: Math.abs(w), h: Math.abs(h) } }
              : {}),
            ...(media ? { picture: { data: media } } : {}),
          });
          walk(s, l, b, [id, ...within]);
        }
      };
      walk(contents, 0, 0, []);
      const joins = joinsOf(contents, new Map(shapes.map((s) => [s.id, s.text])));
      // What a connector says goes with what it joins.
      const labels = new Set(joins.filter((j) => j.label).map((j) => j.label));
      const glued = new Set(childrenOf(at(contents, 'Connects'), 'Connect').map((c) => c.attrs.FromSheet));
      return {
        name: p.attrs.Name ?? p.attrs.NameU,
        height,
        shapes: shapes.filter((s) => !(glued.has(s.id) && labels.has(s.text))),
        joins,
      };
    });
  return drawnFile('visio', pages, data, 'vsdx');
}
