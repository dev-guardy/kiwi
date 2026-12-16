/**
 * The KiWi logo: a kiwi whose beak is a fountain pen, drawing the red line that stands for a
 * source checked and cited. The bird and the word take the text colour, so the logo follows the
 * theme; the line is the brand's red in both. The same drawing is in docs/brand/ (the files to
 * use elsewhere), web/public/favicon.svg and the header the server writes
 * (server/src/api/app-markup.ts), which shares no code with this package.
 */

/** The bird, with its eye cut out (even-odd), cropped to the drawing. */
const BIRD =
  'M156 641C109 620 78 570 78 510C78 367 237 277 364 368Q379 378 396 378C463 378 515 432 499 501Q494 520 500 537Q515 586 538 615Q537 653 542 695L513 626A9 9 0 1 0 508 628L536 694Q509 661 482 641Q471 601 435 559C424 545 410 555 382 537C335 511 344 593 274 632Q267 636 273 649L279 664Q280 668 289 668Q328 673 343 695H248Q256 677 255 671L247 650Q245 644 239 646Q218 651 192 650Q184 649 180 666Q178 671 185 672Q215 680 224 695H138L154 669Q166 644 156 641Z M410 492a30 30 0 1 0 60 0a30 30 0 1 0 -60 0Z';
/** "k" and "w" of the word; the two "i" are a dot and a stem each. */
const WORD =
  'M610 657Q601 657 601 648V428Q601 419 610 419H662Q671 419 671 428V544L720 490Q725 484 733 484H795Q806 484 798 494L733 562L803 647Q811 657 799 657H734Q727 657 722 650L671 582V648Q671 657 662 657Z M908 484H961Q969 484 970 492L989 587L1014 492Q1016 484 1024 484H1066Q1074 484 1076 492L1101 587L1120 492Q1121 484 1129 484H1180Q1190 484 1187 495L1144 649Q1142 657 1134 657H1078Q1070 657 1068 649L1044 563L1020 649Q1018 657 1010 657H954Q946 657 944 649L901 495Q898 484 908 484Z';

/** The drawing's box: the bird's back at the top, the red line at the bottom. */
const LOGO = { x: 72, y: 325, w: 1207, h: 385 };
const MARK = { x: 62, y: 242, w: 550, h: 550 };

const rem = (px: number) => `${px / 16}rem`;

function Bird({ line }: { line: number }) {
  return (
    <>
      <rect className="kiwi-line" x="533" y="686" width={line} height="18" rx="9" />
      <path fillRule="evenodd" d={BIRD} />
      <circle cx="448" cy="507" r="13.5" />
    </>
  );
}

/** The bird and the word. `height` is in pixels at the reader's default text size. */
export function KiwiLogo({ height }: { height: number }) {
  return (
    <svg
      className="kiwi-logo"
      width={rem((height * LOGO.w) / LOGO.h)}
      height={rem(height)}
      viewBox={`${LOGO.x} ${LOGO.y} ${LOGO.w} ${LOGO.h}`}
      fill="currentColor"
      aria-hidden
    >
      <Bird line={185} />
      <path d={WORD} />
      <circle cx="850" cy="437" r="35" />
      <rect x="816" y="484" width="68" height="173" rx="9" />
      <circle cx="1238" cy="437" r="35" />
      <rect x="1204" y="484" width="68" height="173" rx="9" />
    </svg>
  );
}

/** The bird alone, in a square: where there is no room for the word, and as the mark of what the AI wrote. */
export function KiwiMark({ size }: { size: number }) {
  return (
    <svg
      className="kiwi-logo kiwi-mark"
      width={rem(size)}
      height={rem(size)}
      viewBox={`${MARK.x} ${MARK.y} ${MARK.w} ${MARK.h}`}
      fill="currentColor"
      aria-hidden
    >
      <Bird line={63} />
    </svg>
  );
}

/** The kiwi looking through a glass, its line drawn under nothing: an address or a search that found nothing. */
export function KiwiSearching({ width }: { width: number }) {
  return (
    <svg
      className="kiwi-art"
      width={rem(width)}
      height={rem((width * 104) / 188)}
      viewBox="0 0 188 104"
      fill="currentColor"
      aria-hidden
    >
      <g transform="translate(-15 -64) scale(.22)">
        <path fillRule="evenodd" d={BIRD} />
        <circle cx="448" cy="507" r="13.5" />
      </g>
      <g stroke="currentColor" strokeWidth={4} fill="none">
        <circle cx="137" cy="55" r="26" />
        <path d="m156 74 22 22" />
      </g>
      <path className="kiwi-stroke" d="M108 90h28" strokeWidth={4} />
    </svg>
  );
}

/** Sources stacked, and the kiwi drawing its line out of them: a wiki about to be written. */
export function KiwiWriting({ width }: { width: number }) {
  return (
    <svg
      className="kiwi-art"
      width={rem(width)}
      height={rem((width * 105) / 245)}
      viewBox="0 0 245 105"
      fill="currentColor"
      aria-hidden
    >
      <g transform="translate(5 9)" stroke="currentColor" strokeWidth={2.4} strokeLinejoin="round">
        <path fill="#f1c85a" d="M4 25h83v62H4z" />
        <path className="kiwi-paper" d="M12 14h83v65H12z" />
        <path className="kiwi-paper" d="M22 3h83v66H22z" />
        <path d="M34 17h45M34 27h58M34 37h31M34 47h50" />
      </g>
      <g transform="translate(110 -63) scale(.22)">
        <path fillRule="evenodd" d={BIRD} />
        <circle cx="448" cy="507" r="13.5" />
      </g>
      <path className="kiwi-stroke" d="M234 90Q192 103 157 95T62 95" strokeWidth={3} fill="none" />
    </svg>
  );
}
