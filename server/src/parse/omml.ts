/**
 * An equation of an Office file (Office MathML) as a line of text, written the way a person types a formula in running
 * text, as an HWP file's is (parse/equation.ts): "a/b", "√(x+1)", "x^2", "∑_(i=1)^n x_i". Read where it stands, it
 * keeps its sentence whole for its readers, for search and for the models that write from it. Pure.
 */
import { closedUp, SIMPLE } from './equation.ts';
import { at, child, childrenOf, type XmlElement } from './xml.ts';

/** A part bare where it is one thing, else in brackets. */
const grouped = (t: string): string => (!t || SIMPLE.test(t) || /^[([][^()[\]]*[)\]]$/.test(t) ? t : `(${t})`);

const propertyOf = (el: XmlElement | undefined, name: string): string | undefined => {
  const p = child(el, name);
  return p ? (p.attrs['m:val'] ?? p.attrs.val ?? '') : undefined;
};
const isOff = (v: string | undefined) => v === undefined || v === '0' || v === 'off' || v === 'false';

function written(el: XmlElement | undefined): string {
  return (el?.children ?? []).map(part).join('');
}

function part(el: XmlElement): string {
  const of = (name: string) => closedUp(written(child(el, name)));
  const sub = () => grouped(of('m:sub'));
  const sup = () => grouped(of('m:sup'));
  const raised = (t: string, mark: '^' | '_') => (t ? `${mark}${t}` : '');
  switch (el.name) {
    case 'm:r':
      return childrenOf(el, 'm:t')
        .map((t) => t.text)
        .join('');
    case 'm:f': {
      const [num, den] = [of('m:num'), of('m:den')];
      const type = propertyOf(child(el, 'm:fPr'), 'm:type');
      // Set one over the other without a line between them: a choice of k from n.
      return type === 'noBar' ? `(${num} ${den})` : `${grouped(num)}/${grouped(den)}`;
    }
    case 'm:sSup':
      return `${grouped(of('m:e'))}${raised(sup(), '^')}`;
    case 'm:sSub':
      return `${grouped(of('m:e'))}${raised(sub(), '_')}`;
    case 'm:sSubSup':
      return `${grouped(of('m:e'))}${raised(sub(), '_')}${raised(sup(), '^')}`;
    case 'm:sPre':
      return `${raised(sub(), '_')}${raised(sup(), '^')}${grouped(of('m:e'))}`;
    case 'm:rad': {
      const degree = isOff(propertyOf(child(el, 'm:radPr'), 'm:degHide')) ? of('m:deg') : '';
      return `${degree ? `${degree}` : ''}√${grouped(of('m:e'))}`;
    }
    case 'm:nary': {
      const props = child(el, 'm:naryPr');
      const chr = propertyOf(props, 'm:chr') ?? '∫';
      return `${chr}${raised(sub(), '_')}${raised(sup(), '^')} ${of('m:e')}`;
    }
    case 'm:d': {
      const props = child(el, 'm:dPr');
      const open = propertyOf(props, 'm:begChr') ?? '(';
      const close = propertyOf(props, 'm:endChr') ?? ')';
      const inner = childrenOf(el, 'm:e').map((e) => closedUp(written(e)));
      return `${open}${inner.join(`${propertyOf(props, 'm:sepChr') ?? '|'}`)}${close}`;
    }
    case 'm:func':
      return `${of('m:fName')} ${of('m:e')}`;
    case 'm:limLow':
      return `${of('m:e')}${raised(grouped(of('m:lim')), '_')}`;
    case 'm:limUpp':
      return `${of('m:e')}${raised(grouped(of('m:lim')), '^')}`;
    case 'm:m':
      return `[${childrenOf(el, 'm:mr')
        .map((row) =>
          childrenOf(row, 'm:e')
            .map((e) => closedUp(written(e)))
            .join(' '),
        )
        .join('; ')}]`;
    case 'm:eqArr':
      return childrenOf(el, 'm:e')
        .map((e) => closedUp(written(e)))
        .join('; ');
    case 'm:phant':
      return isOff(propertyOf(child(el, 'm:phantPr'), 'm:show')) && at(el, 'm:phantPr', 'm:show') ? '' : of('m:e');
    default:
      // What draws a part another way (a bar, a box, an accent) says what is in it; properties say nothing.
      return el.name.endsWith('Pr') ? '' : written(el);
  }
}

/** The text of an equation, or of several set one under the other. '' for an empty one. */
export const mathText = (el: XmlElement): string => closedUp(written(el));
