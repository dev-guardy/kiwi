/**
 * The logo's own motion, played in a logo drawn in the page (brand.tsx): the kiwi blinks, lifts its pen and draws its
 * red line again, and the dots of the two "i" hop. It is the motion of the first page's logo (public/motion/svg/
 * home.svg), so the logo moves the same way wherever it moves. Its <animate> elements are copied into the drawing the
 * first time and started from the beginning each time: once when the pointer comes to the logo in the bar, and over
 * and over while a page is on its way, each stroke finished before it stops. Nothing moves for a reader who asked for
 * less motion, or in a tab nobody is looking at.
 */
const SOURCE = '/motion/svg/home.svg';
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

let source: Promise<Element[]> | undefined;
/** The motion's <animate> elements, read once. None when it could not be read: the logo then holds still. */
function logoMotion(): Promise<Element[]> {
  source ??= fetch(SOURCE)
    .then((r) => (r.ok ? r.text() : ''))
    .then((text) => [...new DOMParser().parseFromString(text, 'image/svg+xml').querySelectorAll('animate')])
    .catch(() => []);
  return source;
}

// Read when the browser has nothing else to do, so that the first time the logo moves, it moves at once.
if (!reduced.matches) {
  if (typeof window.requestIdleCallback === 'function')
    window.requestIdleCallback(() => void logoMotion(), { timeout: 5000 });
  else window.setTimeout(() => void logoMotion(), 3000);
}

/** A shape by where it rests, the same in the motion's file and in the drawing: the bird, its eye, its line, the dots. */
function restsAt(el: Element): string {
  if (el.tagName === 'circle') return `circle ${el.getAttribute('cx')} ${el.getAttribute('cy')}`;
  if (el.tagName === 'rect') return `rect ${el.getAttribute('x')} ${el.getAttribute('y')}`;
  if (el.tagName === 'path') return `path ${el.getAttribute('d')?.slice(0, 16)}`;
  return '';
}

type Drawing = { animations: SVGAnimationElement[]; duration: number; playing: boolean; again?: () => boolean };
const drawings = new WeakMap<SVGSVGElement, Drawing>();

async function drawingOf(svg: SVGSVGElement): Promise<Drawing | undefined> {
  const known = drawings.get(svg);
  if (known) return known;
  const motion = await logoMotion();
  const shapes = new Map([...svg.querySelectorAll('path, circle, rect')].map((el) => [restsAt(el), el]));
  const animations: SVGAnimationElement[] = [];
  for (const animate of motion) {
    const shape = animate.parentElement && shapes.get(restsAt(animate.parentElement));
    if (!shape) continue;
    const copy = document.importNode(animate, true) as SVGAnimationElement;
    // Started from the page, run once, and gone when done: the drawing is then as it was.
    copy.setAttribute('begin', 'indefinite');
    copy.setAttribute('repeatCount', '1');
    copy.setAttribute('fill', 'remove');
    shape.append(copy);
    animations.push(copy);
  }
  // Another call may have copied them while this one waited for the file.
  const raced = drawings.get(svg);
  if (raced) {
    for (const copy of animations) copy.remove();
    return raced;
  }
  const [first] = animations;
  if (!first) return undefined;
  const drawing: Drawing = { animations, duration: first.getSimpleDuration() * 1000, playing: false };
  drawings.set(svg, drawing);
  return drawing;
}

const still = () => reduced.matches || document.hidden;

/** Plays the motion in this drawing of the logo, from its start, unless it is already playing. `again` is asked at
 *  the end of each stroke whether to draw another. */
export async function playLogo(svg: SVGSVGElement | null | undefined, again?: () => boolean): Promise<void> {
  if (!svg || still()) return;
  const drawing = await drawingOf(svg);
  if (!drawing) return;
  if (again) drawing.again = again;
  if (drawing.playing || !svg.isConnected) return;
  drawing.playing = true;
  for (const animation of drawing.animations) animation.beginElement();
  // A timer rather than the motion's end event, which a tab put in the background may never send: the motion's last
  // frame is its first, so the next stroke starts where this one stops even if the two are a frame apart.
  const stroke = drawing.duration;
  window.setTimeout(() => {
    drawing.playing = false;
    const more = drawing.again;
    drawing.again = undefined;
    if (more?.()) void playLogo(svg, more);
  }, stroke);
}

/** Once, when the pointer comes to a logo, or the keyboard brings the focus to it. */
export function greet(event: { currentTarget: Element; type: string }): void {
  if (event.type === 'focus' && !event.currentTarget.matches(':focus-visible')) return;
  void playLogo(event.currentTarget.querySelector<SVGSVGElement>('svg.kiwi-logo'));
}

let introduced = false;
/** The first page's logo plays once in a visit, the first time the page shows: from the logo as it stands, so a
 *  page the server wrote first loses nothing when it starts. */
export function introduce(svg: SVGSVGElement | null | undefined): void {
  if (introduced || !svg || still()) return;
  introduced = true;
  try {
    if (sessionStorage.getItem('kiwi.introduced')) return;
    sessionStorage.setItem('kiwi.introduced', '1');
  } catch {
    // The flag in memory covers this window.
  }
  void playLogo(svg);
}

let waiting = false;
/** While a page is on its way, the logo in the bar draws its line again and again. */
export function logoWaits(on: boolean): void {
  waiting = on;
  if (on) void playLogo(document.querySelector<SVGSVGElement>('.header .brand .kiwi-logo'), () => waiting);
}
