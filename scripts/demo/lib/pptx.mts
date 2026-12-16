/**
 * A PowerPoint deck (PresentationML). Each slide has a title and either a bulleted list or a
 * table; a slide written as an image block holds one picture covering the whole slide and no
 * text at all. The package carries the master, layouts and theme an office suite expects, so
 * the deck also opens outside KiWi.
 */
import { readBlocks, splitParts } from './blocks.mts';
import { slidePicture } from './render.mts';
import { CORE_REL, CORE_TYPE, coreProps, esc, XML_HEAD, type ZipEntry, zip } from './zip.mts';

const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const SLIDE = { cx: 12192000, cy: 6858000 };
const GROUP =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

const box = (x: number, y: number, cx: number, cy: number) =>
  `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;
const run = (text: string) => `<a:r><a:rPr lang="en-US" dirty="0"/><a:t>${esc(text)}</a:t></a:r>`;
const bullet = (text: string) =>
  `<a:p><a:pPr marL="342900" indent="-342900"><a:buFont typeface="Arial"/><a:buChar char="&#8226;"/></a:pPr>${run(text)}</a:p>`;

/** A placeholder shape: its kind (title, ctrTitle, subTitle, body), where it is, and its paragraphs. */
function placeholder(id: number, type: string, idx: number | undefined, at: string, paragraphs: string): string {
  const ph = `<p:ph${type === 'body' ? '' : ` type="${type}"`}${idx !== undefined ? ` idx="${idx}"` : ''}/>`;
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${type} ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr>${at}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;
}

function table(id: number, rows: string[][]): string {
  const cols = Math.max(...rows.map((r) => r.length));
  const width = 10972800;
  const col = Math.floor(width / cols);
  const cell = (text: string) =>
    `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${run(text)}</a:p></a:txBody><a:tcPr/></a:tc>`;
  const body = rows
    .map((r) => `<a:tr h="457200">${Array.from({ length: cols }, (_, c) => cell(r[c] ?? '')).join('')}</a:tr>`)
    .join('');
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="609600" y="1828800"/><a:ext cx="${width}" cy="${457200 * rows.length}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${Array.from({ length: cols }, () => `<a:gridCol w="${col}"/>`).join('')}</a:tblGrid>${body}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

const picture = (id: number, rel: string) =>
  `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rel}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${box(0, 0, SLIDE.cx, SLIDE.cy)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;

/** Layouts: 1 a title slide, 2 a title over content, 3 blank. */
function layout(kind: 1 | 2 | 3): string {
  const [name, type, shapes] =
    kind === 1
      ? [
          'Title Slide',
          'title',
          placeholder(
            2,
            'ctrTitle',
            undefined,
            box(914400, 2130425, 10363200, 1470025),
            '<a:p><a:endParaRPr lang="en-US"/></a:p>',
          ) +
            placeholder(
              3,
              'subTitle',
              1,
              box(1828800, 3886200, 8534400, 1752600),
              '<a:p><a:endParaRPr lang="en-US"/></a:p>',
            ),
        ]
      : kind === 2
        ? [
            'Title and Content',
            'obj',
            placeholder(
              2,
              'title',
              undefined,
              box(609600, 381000, 10972800, 1143000),
              '<a:p><a:endParaRPr lang="en-US"/></a:p>',
            ) +
              placeholder(
                3,
                'body',
                1,
                box(609600, 1676400, 10972800, 4495800),
                '<a:p><a:endParaRPr lang="en-US"/></a:p>',
              ),
          ]
        : ['Blank', 'blank', ''];
  return `${XML_HEAD}<p:sldLayout ${NS} type="${type}" preserve="1"><p:cSld name="${name}"><p:spTree>${GROUP}${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
}

const MASTER = `${XML_HEAD}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GROUP}${placeholder(2, 'title', undefined, box(609600, 381000, 10972800, 1143000), '<a:p><a:endParaRPr lang="en-US"/></a:p>')}${placeholder(3, 'body', 1, box(609600, 1676400, 10972800, 4495800), '<a:p><a:endParaRPr lang="en-US"/></a:p>')}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/><p:sldLayoutId id="2147483651" r:id="rId3"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="4000"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr marL="342900" indent="-342900"><a:buFont typeface="Arial"/><a:buChar char="&#8226;"/><a:defRPr sz="2400"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`;

const THEME = `${XML_HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Demo"><a:themeElements><a:clrScheme name="Demo"><a:dk1><a:srgbClr val="1F1F1F"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="12355B"/></a:dk2><a:lt2><a:srgbClr val="EEF2F6"/></a:lt2><a:accent1><a:srgbClr val="12355B"/></a:accent1><a:accent2><a:srgbClr val="F2B134"/></a:accent2><a:accent3><a:srgbClr val="2F7D6D"/></a:accent3><a:accent4><a:srgbClr val="8A4F7D"/></a:accent4><a:accent5><a:srgbClr val="4F6D8A"/></a:accent5><a:accent6><a:srgbClr val="B5523B"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="Demo"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Demo"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

const rels = (list: Array<[string, string, string]>) =>
  `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;

export function pptx(source: string, title: string): Uint8Array {
  const slides: ZipEntry[] = [];
  const media: ZipEntry[] = [];
  splitParts(source).forEach((part, i) => {
    const blocks = readBlocks(part);
    const heading = blocks.find((b) => b.kind === 'heading' && b.level === 1);
    const sub = blocks.find((b) => b.kind === 'heading' && b.level === 2);
    const image = blocks.find((b) => b.kind === 'image');
    const first = i === 0;
    const shapes: string[] = [];
    const slideRels: Array<[string, string, string]> = [
      ['rId1', 'slideLayout', `../slideLayouts/slideLayout${image ? 3 : first ? 1 : 2}.xml`],
    ];
    if (image && image.kind === 'image') {
      media.push({ name: `ppt/media/image${i + 1}.png`, data: slidePicture(image.lines) });
      slideRels.push(['rId2', 'image', `../media/image${i + 1}.png`]);
      shapes.push(picture(2, 'rId2'));
    } else {
      if (heading && heading.kind === 'heading')
        shapes.push(
          placeholder(
            2,
            first ? 'ctrTitle' : 'title',
            undefined,
            first ? box(914400, 2130425, 10363200, 1470025) : box(609600, 381000, 10972800, 1143000),
            `<a:p>${run(heading.text)}</a:p>`,
          ),
        );
      if (first && sub && sub.kind === 'heading')
        shapes.push(
          placeholder(3, 'subTitle', 1, box(1828800, 3886200, 8534400, 1752600), `<a:p>${run(sub.text)}</a:p>`),
        );
      const items = blocks.flatMap((b) => (b.kind === 'paragraph' ? [b.text.replace(/^-\s+/, '')] : []));
      // On the title slide the list sits under the subtitle as plain notes; elsewhere it is the body.
      if (items.length)
        shapes.push(
          placeholder(
            4,
            'body',
            first ? 13 : 1,
            first ? box(1828800, 5334000, 8534400, 1066800) : box(609600, 1676400, 10972800, 4495800),
            items.map(bullet).join(''),
          ),
        );
      for (const b of blocks) if (b.kind === 'table') shapes.push(table(5, b.rows));
    }
    slides.push({
      name: `ppt/slides/slide${i + 1}.xml`,
      data: `${XML_HEAD}<p:sld ${NS}><p:cSld><p:spTree>${GROUP}${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
    });
    slides.push({ name: `ppt/slides/_rels/slide${i + 1}.xml.rels`, data: rels(slideRels) });
  });
  const count = slides.length / 2;
  const ids = Array.from({ length: count }, (_, i) => i + 1);
  const types = [
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Default Extension="png" ContentType="image/png"/>',
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
    '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>',
    ...[1, 2, 3].map(
      (k) =>
        `<Override PartName="/ppt/slideLayouts/slideLayout${k}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>`,
    ),
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
    ...ids.map(
      (k) =>
        `<Override PartName="/ppt/slides/slide${k}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    ),
    CORE_TYPE,
  ];
  return zip([
    {
      name: '[Content_Types].xml',
      data: `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${types.join('')}</Types>`,
    },
    {
      name: '_rels/.rels',
      data: `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/>${CORE_REL}</Relationships>`,
    },
    {
      name: 'ppt/presentation.xml',
      data: `${XML_HEAD}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${ids.map((k) => `<p:sldId id="${255 + k}" r:id="rId${k + 2}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${SLIDE.cx}" cy="${SLIDE.cy}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    },
    {
      name: 'ppt/_rels/presentation.xml.rels',
      data: rels([
        ['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'],
        ['rId2', 'theme', 'theme/theme1.xml'],
        ...ids.map((k): [string, string, string] => [`rId${k + 2}`, 'slide', `slides/slide${k}.xml`]),
      ]),
    },
    { name: 'ppt/slideMasters/slideMaster1.xml', data: MASTER },
    {
      name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
      data: rels([
        ['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'],
        ['rId2', 'slideLayout', '../slideLayouts/slideLayout2.xml'],
        ['rId3', 'slideLayout', '../slideLayouts/slideLayout3.xml'],
        ['rId4', 'theme', '../theme/theme1.xml'],
      ]),
    },
    ...([1, 2, 3] as const).flatMap((k) => [
      { name: `ppt/slideLayouts/slideLayout${k}.xml`, data: layout(k) },
      {
        name: `ppt/slideLayouts/_rels/slideLayout${k}.xml.rels`,
        data: rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
      },
    ]),
    { name: 'ppt/theme/theme1.xml', data: THEME },
    ...slides,
    ...media,
    { name: 'docProps/core.xml', data: coreProps(title) },
  ]);
}
