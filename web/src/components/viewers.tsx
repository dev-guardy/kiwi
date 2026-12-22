/**
 * The viewers of a source's own file, each fetched when a file of its kind is shown: pdf.js is as large as the rest of
 * a page together, and the faces an HWP file is drawn in are 184 rules of a style sheet. What names a source (its page,
 * a citation) is drawn before either is here, with the viewer's empty frame where it will be.
 */
import { type ComponentProps, Suspense } from 'react';
import { onDemand } from '../on-demand';

const Pdf = onDemand(() => import('./PdfViewer').then((m) => m.PdfViewer)).Page;
const Hwp = onDemand(() => import('./HwpViewer').then((m) => m.HwpViewer)).Page;

/** The frame and the sheets a viewer itself shows while a file is on its way (PageFrame.tsx). */
function Frame({ compact }: { compact?: boolean }) {
  return (
    <div className={compact ? 'pdf compact' : 'pdf'} aria-busy="true">
      <div className="pdf-bar" />
      <div className="pdf-pages">
        <div className="pdf-waiting">
          <span className="pdf-ghost" />
          <span className="pdf-ghost" />
        </div>
      </div>
    </div>
  );
}

export function PdfViewer(props: ComponentProps<typeof Pdf>) {
  return (
    <Suspense fallback={<Frame compact={props.compact} />}>
      <Pdf {...props} />
    </Suspense>
  );
}

export function HwpViewer(props: ComponentProps<typeof Hwp>) {
  return (
    <Suspense fallback={<Frame compact={props.compact} />}>
      <Hwp {...props} />
    </Suspense>
  );
}
