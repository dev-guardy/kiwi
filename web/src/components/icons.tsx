import type { ReactNode, SVGProps } from 'react';

/** Icons are sized in rem like the text beside them: a size of 16 is one rem. */
const I = ({ children, size = 16, ...p }: SVGProps<SVGSVGElement> & { size?: number; children: ReactNode }) => (
  <svg
    width={`${size / 16}rem`}
    height={`${size / 16}rem`}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
    {...p}
  >
    {children}
  </svg>
);
type P = { size?: number };
export const Search = (p: P) => (
  <I {...p}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </I>
);
export const Picture = (p: P) => (
  <I {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <circle cx="9" cy="10" r="1.5" />
    <path d="m4 18 5-5 3 3 4-5 5 6" />
  </I>
);
export const X = (p: P) => (
  <I {...p}>
    <path d="M18 6 6 18M6 6l12 12" />
  </I>
);
export const Doc = (p: P) => (
  <I {...p}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5M9 13h6M9 17h6" />
  </I>
);
export const Book = (p: P) => (
  <I {...p}>
    <path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" />
    <path d="M4 19V5M9 7h6" />
  </I>
);
export const Filter = (p: P) => (
  <I {...p}>
    <path d="M3 7h9m5 0h4M3 17h3m5 0h10M12 4h5v6h-5zM6 14h5v6H6z" />
  </I>
);
export const Calendar = (p: P) => (
  <I {...p}>
    <path d="M4 6h16v14H4zM4 10.5h16M8 3.5V8M16 3.5V8" />
  </I>
);
export const Clock = (p: P) => (
  <I {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </I>
);
export const Upload = (p: P) => (
  <I {...p}>
    <path d="M12 16V4M7 9l5-5 5 5M4 20h16" />
  </I>
);
export const Diff = (p: P) => (
  <I {...p}>
    <path d="M8 3v12M5 12l3 3 3-3M16 21V9M13 12l3-3 3 3" />
  </I>
);
export const History = (p: P) => (
  <I {...p}>
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <path d="M3 3v5h5M12 8v4l3 2" />
  </I>
);
export const Link2 = (p: P) => (
  <I {...p}>
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
    <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  </I>
);
export const Check = (p: P) => (
  <I {...p}>
    <path d="m5 12 5 5 9-10" />
  </I>
);
export const Chevron = (p: P) => (
  <I {...p}>
    <path d="m9 6 6 6-6 6" />
  </I>
);
export const Lock = (p: P) => (
  <I {...p}>
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </I>
);
export const Sun = (p: P) => (
  <I {...p}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M19 5l-1.5 1.5M6.5 17.5 5 19" />
  </I>
);
export const Moon = (p: P) => (
  <I {...p}>
    <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
  </I>
);
export const Files = (p: P) => (
  <I {...p}>
    <path d="M15 3H8a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V7z" />
    <path d="M15 3v4h4M3 8v11a2 2 0 0 0 2 2h9" />
  </I>
);
export const Alert = (p: P) => (
  <I {...p}>
    <path d="M12 4 2.5 20h19z" />
    <path d="M12 10v4M12 17.5v.5" />
  </I>
);
export const Refresh = (p: P) => (
  <I {...p}>
    <path d="M20 12a8 8 0 1 1-2.6-5.9L20 8" />
    <path d="M20 3v5h-5" />
  </I>
);
export const Download = (p: P) => (
  <I {...p}>
    <path d="M12 4v12M7 11l5 5 5-5M4 20h16" />
  </I>
);
export const Tag = (p: P) => (
  <I {...p}>
    <path d="M3 12V4h8l10 10-8 8z" />
    <circle cx="7.5" cy="8.5" r="1.2" />
  </I>
);
export const User = (p: P) => (
  <I {...p}>
    <circle cx="12" cy="8" r="4" />
    <path d="M4.5 20a7.5 7.5 0 0 1 15 0" />
  </I>
);
export const Users = (p: P) => (
  <I {...p}>
    <circle cx="9" cy="8" r="3.5" />
    <path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.8a3.5 3.5 0 0 1 0 6.4M18.5 14.6a6.5 6.5 0 0 1 3 5.4" />
  </I>
);
export const Globe = (p: P) => (
  <I {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
  </I>
);
export const ArrowUp = (p: P) => (
  <I {...p}>
    <path d="M12 19V5M6 11l6-6 6 6" />
  </I>
);
export const Plus = (p: P) => (
  <I {...p}>
    <path d="M12 5v14M5 12h14" />
  </I>
);
export const Folder = (p: P) => (
  <I {...p}>
    <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.5h7.5A2.5 2.5 0 0 1 21 10v7.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z" />
  </I>
);
export const FolderPlus = (p: P) => (
  <I {...p}>
    <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.5h7.5A2.5 2.5 0 0 1 21 10v7.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z" />
    <path d="M12 11v6M9 14h6" />
  </I>
);
export const Inbox = (p: P) => (
  <I {...p}>
    <path d="M4 13.5 6.5 5h11l2.5 8.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />
    <path d="M4 13.5h4.5l1.5 2.5h4l1.5-2.5H20" />
  </I>
);
/** Something to be told: a person's notifications (app.tsx, NotificationsMenu). */
export const Bell = (p: P) => (
  <I {...p}>
    <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z" />
    <path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
  </I>
);
export const More = (p: P) => (
  <I {...p}>
    <circle cx="5" cy="12" r="1" />
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
  </I>
);
export const Undo = (p: P) => (
  <I {...p}>
    <path d="M9 14 4 9l5-5" />
    <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
  </I>
);
/** A view of things as tiles, like a desktop's icons. */
export const Grid = (p: P) => (
  <I {...p}>
    <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
  </I>
);
/** A view of things as rows of a list. */
export const Rows = (p: P) => (
  <I {...p}>
    <path d="M9 6h11M9 12h11M9 18h11" />
    <path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01" strokeWidth={3} />
  </I>
);
/** Security: who may read something is closed to some groups. */
export const Shield = (p: P) => (
  <I {...p}>
    <path d="M12 3 5 6v5.5c0 4.4 3 8.2 7 9.5 4-1.3 7-5.1 7-9.5V6z" />
    <path d="m9.2 12.2 2 2 3.8-4" />
  </I>
);
export const Panel = (p: P) => (
  <I {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M15 4v16" />
  </I>
);
export const Trash = (p: P) => (
  <I {...p}>
    <path d="M4 7h16M10 3h4M6 7l1 13h10l1-13M10 11v6M14 11v6" />
  </I>
);
export const Pencil = (p: P) => (
  <I {...p}>
    <path d="M4 20h4L19 9l-4-4L4 16z" />
    <path d="m13.5 6.5 4 4" />
  </I>
);
export const Contents = (p: P) => (
  <I {...p}>
    <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.5M4.5 12h.5M4.5 18h.5" />
  </I>
);
export const Quote = (p: P) => (
  <I {...p}>
    <path d="M9 7H5.5A1.5 1.5 0 0 0 4 8.5V12h4.5v1.5c0 1.5-1 2.5-2.5 3M20 7h-3.5A1.5 1.5 0 0 0 15 8.5V12h4.5v1.5c0 1.5-1 2.5-2.5 3" />
  </I>
);
export const External = (p: P) => (
  <I {...p}>
    <path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
  </I>
);

/** The kind of a page as a small picture: a file, amendments, a concept, a page across sources, a post, a thread, a wiki page. */
export function KindIcon({ kind }: { kind: string }) {
  const cls = ['source', 'changes', 'concept', 'synthesis', 'post', 'thread'].includes(kind) ? kind : '';
  return (
    <span className={`kind-dot ${cls}`}>
      {kind === 'source' ? (
        <Doc size={16} />
      ) : kind === 'changes' ? (
        <Diff size={16} />
      ) : kind === 'concept' ? (
        <Tag size={16} />
      ) : kind === 'synthesis' ? (
        <Files size={16} />
      ) : kind === 'post' ? (
        <Feather size={16} />
      ) : kind === 'thread' ? (
        <Chat size={16} />
      ) : (
        <Book size={16} />
      )}
    </span>
  );
}
export const Pause = (p: P) => (
  <I {...p}>
    <path d="M9 5v14M15 5v14" />
  </I>
);
export const Eye = ({ closed, ...p }: P & { closed: boolean }) => (
  <I {...p}>
    {closed ? (
      <path d="m3 3 18 18M10 5.2 12 5c6.5 0 10 7 10 7a18 18 0 0 1-3 4M6 7C3.5 9 2 12 2 12s3.5 7 10 7a11 11 0 0 0 5-1M10 10a3 3 0 0 0 4 4" />
    ) : (
      <>
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
      </>
    )}
  </I>
);
export const Play = (p: P) => (
  <I {...p}>
    <path d="M7 4.5v15l12-7.5z" />
  </I>
);
/** The community: two speech bubbles. */
export const Chat = (p: P) => (
  <I {...p}>
    <path d="M14.5 4.5h-9A2.5 2.5 0 0 0 3 7v5.5A2.5 2.5 0 0 0 5.5 15H7v3.5l3.5-3.5h4a2.5 2.5 0 0 0 2.5-2.5V7a2.5 2.5 0 0 0-2.5-2.5Z" />
    <path d="M17 9h1.5A2.5 2.5 0 0 1 21 11.5V16a2.5 2.5 0 0 1-2.5 2.5H17V21l-3-2.5" />
  </I>
);
/** The blog: a pen nib over a line of writing. */
export const Feather = (p: P) => (
  <I {...p}>
    <path d="M4 20h7M14.5 4.5l5 5L10 19l-6 1 1-6 9.5-9.5Z" />
    <path d="m12.5 6.5 5 5" />
  </I>
);
export const Heart = ({ filled = false, ...p }: P & { filled?: boolean }) => (
  <I {...p}>
    <path
      d="M12 20s-7.5-4.35-7.5-10A4.25 4.25 0 0 1 12 7.5 4.25 4.25 0 0 1 19.5 10c0 5.65-7.5 10-7.5 10Z"
      fill={filled ? 'currentColor' : 'none'}
    />
  </I>
);
/** A vote up or down: an arrowhead, filled when it is the reader's own. */
export const Vote = ({ down = false, filled = false, ...p }: P & { down?: boolean; filled?: boolean }) => (
  <I {...p}>
    <path
      d={down ? 'M12 19 4.5 10.5H9V5h6v5.5h4.5Z' : 'M12 5l7.5 8.5H15V19H9v-5.5H4.5Z'}
      fill={filled ? 'currentColor' : 'none'}
    />
  </I>
);
export const Reply = (p: P) => (
  <I {...p}>
    <path d="M9 7 4 12l5 5" />
    <path d="M4 12h10a6 6 0 0 1 6 6v1" />
  </I>
);
/** What is lively now. */
export const Flame = (p: P) => (
  <I {...p}>
    <path d="M12 21a6.5 6.5 0 0 0 6.5-6.5c0-4-3.5-6-4.5-10-2 1.5-3.5 4-3 6.5-1.5-.5-2.5-2-2.5-3.5C7 9.5 5.5 11.5 5.5 14.5A6.5 6.5 0 0 0 12 21Z" />
  </I>
);
/** What was said most for: a rising line. */
export const Rising = (p: P) => (
  <I {...p}>
    <path d="m3 17 6-6 4 4 8-8" />
    <path d="M15 7h6v6" />
  </I>
);
/** A new thing: a small star of four points. */
export const Sparkle = (p: P) => (
  <I {...p}>
    <path d="M12 3c.6 4.2 1.8 5.4 6 6-4.2.6-5.4 1.8-6 6-.6-4.2-1.8-5.4-6-6 4.2-.6 5.4-1.8 6-6Z" />
    <path d="M18.5 15.5c.3 1.6.9 2.2 2.5 2.5-1.6.3-2.2.9-2.5 2.5-.3-1.6-.9-2.2-2.5-2.5 1.6-.3 2.2-.9 2.5-2.5Z" />
  </I>
);
/** An answer the asker chose: a check in a circle. */
export const Accepted = (p: P) => (
  <I {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="m8 12.5 3 3 5-6" />
  </I>
);
export const Copy = (p: P) => (
  <I {...p}>
    <rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2" />
    <path d="M15.5 5.5A1.5 1.5 0 0 0 14 4H5.5A1.5 1.5 0 0 0 4 5.5V14a1.5 1.5 0 0 0 1.5 1.5" />
  </I>
);
export const Share = (p: P) => (
  <I {...p}>
    <path d="M12 15V4M8 8l4-4 4 4" />
    <path d="M5 13v5.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V13" />
  </I>
);
