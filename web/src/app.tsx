import {
  Component,
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  Link,
  Navigate,
  NavLink,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useNavigationType,
  useSearchParams,
} from 'react-router-dom';
import { ApiError, get, type NotificationView, patch, post, type User } from './api';
import { setTextSize, TEXT_SIZES, type TextSize, textSize } from './appearance';
import { KiwiLogo } from './components/brand';
import {
  ArrowUp,
  Bell,
  Book,
  Calendar,
  Chat,
  Clock,
  Doc,
  Feather,
  Files as FilesIcon,
  Grid,
  Lock,
  Moon,
  Rows,
  Sun,
  User as UserIcon,
  Users,
} from './components/icons';
import { LoadingBar } from './components/LoadingBar';
import { greet } from './components/logoMotion';
import { SearchBox } from './components/SearchBox';
import { Sheet } from './components/Sheet';
import { SpacePlace } from './components/SpacePlace';
import { SkeletonRows, Steady, Time } from './components/ui';
import { useMenu } from './components/useMenu';
import { usePointerGestures } from './gestures';
import { handOver } from './handover';
import { type Key, LocaleProvider, type Translate, useT } from './i18n';
import { crossFade, useIndicator, usePresence, useScrolledPast } from './motion';
import { isWorking, type OfficeSnapshot } from './office/types';
import { FirstAdminPage } from './pages/FirstAdmin';
import { LoginPage } from './pages/Login';
import { NotFoundPage } from './pages/NotFound';
import { useMedia } from './pages/reading';
import { forgetAll, readQuietly, recent } from './reads';
import { AppRouter } from './router';
import * as pages from './routes';
import { known, openDrive, useFetchAhead } from './routes';
import { useScrollMemory } from './scroll';
import { at, SPACE } from './space';
import { every } from './visible';

interface Session {
  /** null for a guest: reading without signing in. */
  user: User | null;
  /** Who this is has not been answered yet: nothing that depends on the person is drawn. */
  pending: boolean;
  /** Whether this person may add files anywhere and arrange the drive. By default only administrators. */
  canUpload: boolean;
  /** Whether this person may hand files in to what is not filed yet (/files): whoever may upload, and members when opened to them. */
  canHandIn: boolean;
  /** Whether this person may edit the pages they can read. Never a guest. */
  canEdit: boolean;
  /** Whether any of their sources reports a case (pages/Cases.tsx). */
  hasCases: boolean;
  /** Whether they name anybody who works here (pages/People.tsx). */
  hasPeople: boolean;
  /** Whether they name a day for anything (pages/Calendar.tsx). */
  hasDates: boolean;
  /** Whether a model is connected that writes the short answer beside search results. */
  answers: boolean;
  /** Whether the person has spaces, or may make one (pages/Spaces.tsx). */
  hasSpaces: boolean;
  /** The space this window is in (space.ts), as the person has it; null in the wiki. */
  space: SpaceAt | null;
  signIn: () => void;
  signOut: () => Promise<void>;
}

/** A space as its pages know it: its name, and what the reader may do in it. */
export interface SpaceAt {
  id: string;
  name: string;
  role: 'owner' | 'editor' | 'reader';
}
const SessionContext = createContext<Session | null>(null);
export const useSession = () => useContext(SessionContext)!;

/**
 * The server's word, written into the page it sent (server seo.ts, fillShell): no session came with the request,
 * and guests may read. Then this is a guest from the first frame: the bar shows a guest's tools at once instead of
 * putting them in when /api/me answers, which moved the ones already there.
 */
const SURELY_GUEST = document.documentElement.hasAttribute('data-guest');

/**
 * A page of the wiki, a name that leads to one, or one of its sources: the wiki's place in the bar is lit for them too.
 * A source is the drive's where the bar has one (an administrator's).
 */
const inWiki = (path: string, drive = false) => (drive ? /^\/[aw]\// : /^\/[awd]\//).test(path);

/** Whether this browser last saw the app itself (signed in, or a deployment open to guests) rather than the sign-in wall. */
const SHELL_KEY = 'kiwi.shell';
const rememberShell = (open: boolean) => {
  try {
    if (open) localStorage.setItem(SHELL_KEY, '1');
    else localStorage.removeItem(SHELL_KEY);
  } catch {
    /* storage forbidden: the frame waits for the answer, as on a first visit */
  }
};

/**
 * Whether the person this browser last saw signed in was an administrator: the bar has the drive's place for them from
 * the first frame, instead of putting it in when /api/me answers, which moved every place after it. The answer
 * corrects it either way; the drive itself is the server's to refuse.
 */
const ADMIN_KEY = 'kiwi.admin';
const LAST_ADMIN = (() => {
  try {
    return localStorage.getItem(ADMIN_KEY) === '1';
  } catch {
    return false;
  }
})();
const rememberAdmin = (admin: boolean) => {
  try {
    if (admin) localStorage.setItem(ADMIN_KEY, '1');
    else localStorage.removeItem(ADMIN_KEY);
  } catch {
    /* storage forbidden: the place comes in when the answer does */
  }
};

/**
 * Places the bar has only for some readers: whoever has cases among their sources, whoever has people in them. As it was
 * for the reader this browser last saw, they are there from the first frame.
 */
const remembered = (key: string) => ({
  last: (() => {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  })(),
  keep: (any: boolean) => {
    try {
      if (any) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
    } catch {
      /* storage forbidden: the place comes in when the answer does */
    }
  },
});
const CASES = remembered('kiwi.cases');
const PEOPLE = remembered('kiwi.people');
const DATES = remembered('kiwi.dates');

type Theme = 'light' | 'dark';
/**
 * Light or dark. The page arrives already in the right one (public/boot.js sets it before the
 * first paint, from the same saved choice), so this only has to follow it and to change it:
 * the whole window cross-fades from one to the other, rather than each part at its own moment.
 */
function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = document.documentElement.dataset.theme;
    if (saved === 'light' || saved === 'dark') return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });
  const chosen = useRef(false);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    if (chosen.current) {
      try {
        localStorage.setItem('kiwi.theme', theme);
      } catch {
        // Theme stays in effect for this window.
      }
    }
    // The browser's own bar (a phone's address bar) in the page's paper: --bg of the theme.
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'dark' ? '#030507' : '#f5f7fa');
  }, [theme]);
  const toggle = useCallback(() => {
    chosen.current = true;
    crossFade(() => setTheme((prior) => (prior === 'dark' ? 'light' : 'dark')));
  }, []);
  return [theme, toggle];
}

/** The app, and the moment it is first in the window: only then can it take over from the page the server wrote. */
export function Started() {
  usePointerGestures();
  useEffect(handOver, []);
  return (
    <AppRouter>
      <App />
    </AppRouter>
  );
}

/** What /api/me says to someone not signed in while there is no administrator. */
interface Setup {
  password_min: number;
}

export function App() {
  const navigate = useNavigate();
  const [user, setUser] = useState<User | null | undefined>(undefined);
  // The drive's reads are asked ahead for an administrator only (routes.tsx).
  useEffect(() => openDrive(!!user?.is_admin), [user]);
  // Whether the server lets people read without signing in.
  const [guests, setGuests] = useState(false);
  const [answers, setAnswers] = useState(true);
  const [canUpload, setCanUpload] = useState(false);
  const [canHandIn, setCanHandIn] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  // What the browser remembers of the reader's cases and people is of the wiki.
  const [hasCases, setHasCases] = useState(!SPACE && CASES.last);
  const [hasPeople, setHasPeople] = useState(!SPACE && PEOPLE.last);
  const [hasDates, setHasDates] = useState(!SPACE && DATES.last);
  const [hasSpaces, setHasSpaces] = useState(!!SPACE);
  const [space, setSpace] = useState<SpaceAt | null>(null);
  // Signed in, and the space of this address is not theirs to go into, or there is none.
  const [nowhere, setNowhere] = useState(false);
  // Interface language configured by the deployment.
  const [locale, setLocale] = useState<string | null>(null);
  // Nobody administers this installation yet: whoever opens it is asked to (pages/FirstAdmin.tsx).
  const [setup, setSetup] = useState<Setup | null>(null);
  // A single sign-on that failed comes back with the reason in the address: show the login form, which explains it.
  const [signingIn, setSigningIn] = useState(() => new URLSearchParams(window.location.search).has('sso_error'));
  // The server did not answer at all: that is not "signed out", and a login form would be the wrong thing to show.
  const [down, setDown] = useState(false);
  const [theme, toggleTheme] = useTheme();
  const [shellFirst] = useState(() => {
    if (SURELY_GUEST) return true;
    try {
      return localStorage.getItem(SHELL_KEY) === '1';
    } catch {
      return false;
    }
  });

  const whoAmI = useCallback(
    () =>
      get<{
        user: User | null;
        guest_access?: boolean;
        can_upload?: boolean;
        can_hand_in?: boolean;
        can_edit?: boolean;
        cases?: boolean;
        people?: boolean;
        dates?: boolean;
        answers?: boolean;
        locale?: string;
        setup?: Setup;
        spaces?: boolean;
        space?: SpaceAt;
        zone_wanted?: boolean;
      }>('/api/me')
        .then((r) => {
          setSetup(r.setup ?? null);
          setNowhere(false);
          setHasSpaces(!!SPACE || !!r.spaces);
          setSpace(r.space ?? null);
          setGuests(!!r.guest_access);
          setCanUpload(!!r.can_upload);
          setCanHandIn(!!(r.can_hand_in ?? r.can_upload));
          setCanEdit(!!r.can_edit);
          setHasCases(!!r.cases);
          if (!SPACE) CASES.keep(!!r.cases);
          setHasPeople(!!r.people);
          if (!SPACE) PEOPLE.keep(!!r.people);
          setHasDates(!!r.dates);
          if (!SPACE) DATES.keep(!!r.dates);
          // The server is told nothing of where it stands: it goes by this administrator's clock (server: zone.ts).
          if (r.zone_wanted)
            void patch('/api/admin/settings', {
              time_zone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
            }).catch(() => {});
          setAnswers(r.answers !== false);
          setDown(false);
          rememberShell(!!r.user || !!r.guest_access);
          if (!SPACE) rememberAdmin(!!r.user?.is_admin);
          if (r.locale) setLocale(r.locale);
          // In a space nobody is the wiki's administrator: its console, its drive and what they do to a source are not
          // there. What a member may do is in their role (canUpload, canEdit).
          const now = r.user && SPACE ? { ...r.user, is_admin: false } : r.user;
          setUser((before) => {
            // Another person (or nobody) from here on: nothing that was read for the last one is kept.
            if (before !== undefined && before?.id !== now?.id) forgetAll();
            return now;
          });
        })
        .catch(async (e: unknown) => {
          // Not there for this person: said so to one who is signed in, and asked to sign in where nobody is.
          if (SPACE && e instanceof ApiError && e.status === 404) {
            const known = await get<unknown>('/api/spaces').then(
              () => true,
              () => false,
            );
            if (known) return setNowhere(true);
          }
          // Refused is an answer (treated as signed out); no answer, or a server in trouble, is not.
          const refused = e instanceof ApiError && e.status >= 400 && e.status < 500;
          setDown(!refused);
          if (!refused) return;
          setSetup((e.data?.setup as Setup | undefined) ?? null);
          rememberShell(false);
          rememberAdmin(false);
          setGuests(false);
          setCanUpload(false);
          setCanEdit(false);
          setHasCases(false);
          CASES.keep(false);
          setHasPeople(false);
          PEOPLE.keep(false);
          setHasDates(false);
          DATES.keep(false);
          forgetAll();
          setUser(null);
        }),
    [],
  );

  useEffect(() => {
    void whoAmI();
    // A session can end under us (expiry, sign-out in another tab): find out what we are now.
    const out = () => void whoAmI();
    window.addEventListener('kiwi:signed-out', out);
    return () => window.removeEventListener('kiwi:signed-out', out);
  }, [whoAmI]);

  const signOut = useCallback(async () => {
    await post('/api/auth/logout').catch(() => {});
    await whoAmI();
  }, [whoAmI]);
  const signIn = useCallback(() => setSigningIn(true), []);

  // Asked again by itself while the window is in front of someone, so the page comes back when the server does.
  useEffect(() => (down ? every(5000, () => void whoAmI()) : undefined), [down, whoAmI]);

  if (down && !user) {
    return (
      <LocaleProvider fallback={locale}>
        <Unreachable onRetry={() => void whoAmI()} />
      </LocaleProvider>
    );
  }
  if (nowhere)
    return (
      <LocaleProvider fallback={locale}>
        <NoSpace />
      </LocaleProvider>
    );
  // Not known yet who this is. A window that showed the app last time (not the sign-in wall)
  // shows its frame at once, without the parts that depend on the person; the page follows
  // with the answer. A first visit, or one that ended at the wall, waits: the frame of a place
  // one may not enter should not flash by.
  if (user === undefined) {
    if (!shellFirst)
      return (
        <LocaleProvider fallback={locale}>
          <LoadingBar />
        </LocaleProvider>
      );
    return (
      <LocaleProvider fallback={locale}>
        <SessionContext.Provider
          value={{
            user: null,
            pending: true,
            canUpload: false,
            canHandIn: false,
            canEdit: false,
            hasCases,
            hasPeople,
            hasDates,
            hasSpaces,
            space,
            answers: true,
            signIn,
            signOut,
          }}
        >
          <Shell theme={theme} toggleTheme={toggleTheme}>
            {null}
          </Shell>
        </SessionContext.Provider>
      </LocaleProvider>
    );
  }
  if (!user && setup) {
    return (
      <LocaleProvider fallback={locale}>
        <FirstAdminPage
          passwordMin={setup.password_min}
          onSignedIn={(u) => {
            forgetAll();
            setUser(u);
            // What is to be done first is there: a model, sources, people.
            navigate('/admin', { replace: true });
            void whoAmI();
          }}
        />
      </LocaleProvider>
    );
  }
  if (!user && (!guests || signingIn)) {
    return (
      <LocaleProvider fallback={locale}>
        <LoginPage
          onSignedIn={(u) => {
            setSigningIn(false);
            forgetAll();
            setUser(u);
            // What this person may do comes with who they are.
            void whoAmI();
          }}
          onCancel={guests ? () => setSigningIn(false) : undefined}
        />
      </LocaleProvider>
    );
  }

  return (
    <LocaleProvider fallback={locale}>
      <SessionContext.Provider
        value={{
          user,
          pending: false,
          canUpload,
          canHandIn,
          canEdit,
          hasCases,
          hasPeople,
          hasDates,
          hasSpaces,
          space,
          answers,
          signIn,
          signOut,
        }}
      >
        <Shell theme={theme} toggleTheme={toggleTheme}>
          <PageGuarded>
            <Suspense fallback={null}>
              {SPACE ? (
                // A space has the wiki's own pages over its files, and none of the rest (server: api/spaces.ts, spaceMay).
                <Routes>
                  <Route path="/" element={<pages.spaceHome.Page />} />
                  <Route path="/search" element={<pages.search.Page />} />
                  <Route path="/a/:id" element={<pages.article.Page />} />
                  <Route path="/wiki" element={<pages.wikiHome.Page />} />
                  <Route path="/a/:id/history" element={<pages.history.Page />} />
                  <Route path="/a/:id/edit" element={<pages.edit.Page />} />
                  <Route path="/a/:id/diff" element={<pages.revisionDiff.Page />} />
                  <Route path="/d/:id" element={<pages.documentPage.Page />} />
                  <Route path="/d/:id/compare/:versionId" element={<pages.compare.Page />} />
                  <Route path="/cases" element={<pages.cases.Page />} />
                  <Route path="/recent" element={<pages.recent.Page />} />
                  <Route path="*" element={<NotFoundPage />} />
                </Routes>
              ) : (
                <Routes>
                  <Route path="/" element={<pages.home.Page />} />
                  <Route path="/search" element={<pages.search.Page />} />
                  <Route path="/a/:id" element={<pages.article.Page />} />
                  <Route path="/wiki" element={<pages.wikiHome.Page />} />
                  <Route path="/blog" element={<pages.blog.Page />} />
                  <Route path="/blog/:id" element={<pages.article.Page />} />
                  <Route path="/community" element={<pages.community.Page />} />
                  <Route path="/community/:board" element={<pages.community.Page />} />
                  <Route path="/community/:board/:ref" element={<pages.thread.Page />} />
                  <Route path="/a/:id/history" element={<pages.history.Page />} />
                  <Route path="/a/:id/edit" element={<pages.edit.Page />} />
                  <Route path="/a/:id/diff" element={<pages.revisionDiff.Page />} />
                  <Route path="/review/:id" element={<pages.review.Page />} />
                  <Route path="/w/:title" element={<pages.wiki.Page />} />
                  {/* The drive is the administrators': readers meet sources in search and through the pages. */}
                  <Route
                    path="/docs"
                    element={
                      user?.is_admin ? (
                        <pages.documents.Page />
                      ) : (
                        <AdminGate onSignIn={user ? undefined : signIn} files />
                      )
                    }
                  />
                  {/* The word people type when they guess the address. */}
                  <Route path="/documents" element={<Navigate to="/docs" replace />} />
                  <Route path="/d/:id" element={<pages.documentPage.Page />} />
                  <Route path="/d/:id/compare/:versionId" element={<pages.compare.Page />} />
                  <Route
                    path="/files"
                    element={
                      canHandIn ? <pages.files.Page /> : user ? <AdminsOnly /> : <SignInFirst onSignIn={signIn} />
                    }
                  />
                  <Route path="/cases" element={<pages.cases.Page />} />
                  <Route path="/people" element={<pages.people.Page />} />
                  <Route path="/people/:name" element={<pages.person.Page />} />
                  <Route path="/calendar" element={<pages.calendar.Page />} />
                  <Route path="/recent" element={<pages.recent.Page />} />
                  <Route path="/spaces" element={user ? <pages.spaces.Page /> : <SignInFirst onSignIn={signIn} />} />
                  <Route path="/office" element={<pages.office.Page />} />
                  <Route
                    path="/admin"
                    element={user?.is_admin ? <pages.admin.Page /> : <AdminGate onSignIn={user ? undefined : signIn} />}
                  />
                  <Route path="/account" element={user ? <pages.account.Page /> : <SignInFirst onSignIn={signIn} />} />
                  <Route path="/login" element={<SignInAt />} />
                  <Route path="*" element={<NotFoundPage />} />
                </Routes>
              )}
            </Suspense>
          </PageGuarded>
        </Shell>
      </SessionContext.Provider>
    </LocaleProvider>
  );
}

/** How far down the first page its large logo ends, under the bar: where the bar's own logo is shown from. */
function heroLogoBottom(): number {
  const logo = document.querySelector('.home-logo');
  const bar = document.querySelector('.header')?.getBoundingClientRect().height ?? 0;
  return logo ? Math.max(1, Math.round(logo.getBoundingClientRect().bottom + window.scrollY - bar)) : 160;
}

/**
 * An agent's card over any page but the office, opened by an agent's name or face (agentLink.ts): the office's own card
 * with the agent's record, as a reader sees it. Its code comes when a card is first opened. Closed, it goes back to
 * where the reader was: a card opened by a link is a step in the history, and Back closes it too.
 */
const AgentSheetBody = lazy(() => import('./office/AgentSheetBody'));
function AgentSheetHost() {
  const t = useT();
  const location = useLocation();
  const navigate = useNavigate();
  const kind = useNavigationType();
  const [params, setParams] = useSearchParams();
  const id = location.pathname === '/office' ? null : params.get('agent');
  const shown = useRef<string | null>(null);
  if (id) shown.current = id;
  // Opened by a link (a new entry in the history): closing it is going back.
  const pushed = useRef(false);
  useEffect(() => {
    if (id) pushed.current = kind === 'PUSH';
  }, [id, kind]);
  const close = useCallback(() => {
    if (pushed.current) {
      pushed.current = false;
      navigate(-1);
    } else
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          next.delete('agent');
          return next;
        },
        { replace: true },
      );
  }, [navigate, setParams]);
  return (
    <Sheet
      open={!!id}
      onClose={close}
      side="right"
      modal
      label={t('office.card.title')}
      title={t('office.card.title')}
      className="office-sheet agent-sheet"
    >
      {shown.current && (
        <Suspense fallback={<SkeletonRows rows={4} lead />}>
          <AgentSheetBody id={shown.current} />
        </Suspense>
      )}
    </Sheet>
  );
}

/** The work of reading a file in, from its parse to its place in the index: what the mark beside the drive counts. */
/** Files being read in, marked beside the drive (server: api/views.ts, readingNow). */
function useQueueSize(enabled: boolean): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!enabled) {
      setN(0);
      return;
    }
    let alive = true;
    const tick = () =>
      get<{ reading: number }>('/api/pipeline/reading')
        .then((r) => alive && setN(r.reading))
        .catch(() => {});
    tick();
    // Only while the window is in front of someone.
    const stop = every(8000, tick);
    return () => {
      alive = false;
      stop();
    };
  }, [enabled]);
  return n;
}

/**
 * How many agents are at work, for the mark beside the office in the bar: the office is the
 * wiki writing itself, and this says so on every page. Asked for now and then, and only while the
 * window is in front of someone.
 */
function useAgentsAtWork(): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    // The office is the wiki's: a space says of its own files how far they are (pages/SpaceHome.tsx).
    if (SPACE) return;
    let alive = true;
    // Shared with the office's own read and stream (and the read asked ahead with the page): one question, not two.
    const tick = () => {
      const have = recent<OfficeSnapshot>('/api/agents');
      return (have ? Promise.resolve(have) : readQuietly<OfficeSnapshot>('/api/agents'))
        .then((o) => alive && setN(o.agents.filter((a) => isWorking(a.state)).length))
        .catch(() => {});
    };
    tick();
    const stop = every(30_000, tick);
    return () => {
      alive = false;
      stop();
    };
  }, []);
  return n;
}

/** The server cannot be reached. Said plainly, with a way to try again; it also tries by itself. */
function Unreachable({ onRetry }: { onRetry: () => void }) {
  const t = useT();
  return (
    <div className="gate" role="alert">
      <h2>{t('shell.down.title')}</h2>
      <p>{t('shell.down.body')}</p>
      <button type="button" className="btn primary" onClick={onRetry}>
        {t('common.retry')}
      </button>
    </div>
  );
}

/** The address of a space that is not there for this person: gone, or they are not among its members. The two are told as one. */
function NoSpace() {
  const t = useT();
  return (
    <div className="gate">
      <h2>{t('space.nowhere')}</h2>
      <p>{t('space.nowhere.body')}</p>
      <div className="gate-actions">
        <a className="btn primary" href="/spaces">
          {t('space.all')}
        </a>
        <a className="btn" href="/">
          {t('notFound.home')}
        </a>
      </div>
    </div>
  );
}

/** Shown to a guest who reaches a page that needs an account. */
function SignInFirst({ onSignIn }: { onSignIn: () => void }) {
  const t = useT();
  return (
    <div className="gate">
      <h2>{t('gate.signIn.title')}</h2>
      <p>{t('gate.signIn.body')}</p>
      <button type="button" className="btn primary" onClick={onSignIn}>
        {t('shell.signIn')}
      </button>
    </div>
  );
}

/**
 * "/login", the address people type or keep: the sign-in form, with the home page behind it, so
 * that signing in or cancelling lands there. Someone already signed in goes straight home.
 */
function SignInAt() {
  const { user, signIn } = useSession();
  useEffect(() => {
    if (!user) signIn();
  }, [user, signIn]);
  return <Navigate to="/" replace />;
}

/**
 * A page that cannot be drawn: its file did not arrive (the line dropped, or a new version was
 * installed and the old file is gone), or drawing it failed. The frame and the menu stay, and
 * the reader is told so instead of being left with an empty window. Going to another address
 * starts afresh.
 *
 * A browser remembers a file that failed to arrive and fails the same way when asked again, so
 * for that only loading the window anew helps; it is done by itself once the line is back.
 */
class PageGuard extends Component<
  { children: ReactNode; fallback: (state: { missing: boolean; retry: () => void }) => ReactNode },
  { error: unknown }
> {
  state: { error: unknown } = { error: null };
  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? new Error('unknown') };
  }
  componentDidCatch(error: unknown) {
    console.error(error);
  }
  componentDidMount() {
    window.addEventListener('online', this.online);
  }
  componentWillUnmount() {
    window.removeEventListener('online', this.online);
  }
  online = () => {
    if (this.state.error) this.retry();
  };
  retry = () => (missingFile(this.state.error) ? window.location.reload() : this.setState({ error: null }));
  render() {
    return this.state.error
      ? this.props.fallback({ missing: missingFile(this.state.error), retry: this.retry })
      : this.props.children;
  }
}

/** A page's file that did not arrive, as Chrome, Firefox and Safari word it. */
const missingFile = (error: unknown): boolean =>
  /dynamically imported module|importing a module script failed|module script/i.test(
    String((error as Error | null)?.message ?? ''),
  );

function PageGuarded({ children }: { children: ReactNode }) {
  const t = useT();
  const { pathname } = useLocation();
  return (
    // Resolving /a/<id> to its canonical title must keep that article and its focus mounted.
    <PageGuard
      key={pathname.replace(/^([/]a[/][^/-]+)-[^/]*$/, '$1')}
      fallback={({ missing, retry }) => (
        <div className="gate" role="alert">
          <h2>{t('shell.pageFailed.title')}</h2>
          <p>
            {t(
              !navigator.onLine
                ? 'shell.pageFailed.offline'
                : missing
                  ? 'shell.pageFailed.missing'
                  : 'shell.pageFailed.body',
            )}
          </p>
          <div className="gate-actions">
            <button type="button" className="btn primary" onClick={retry}>
              {t(missing ? 'shell.pageFailed.reload' : 'common.retry')}
            </button>
            {!missing && (
              <button type="button" className="btn" onClick={() => window.location.reload()}>
                {t('shell.pageFailed.reload')}
              </button>
            )}
          </div>
        </div>
      )}
    >
      {children}
    </PageGuard>
  );
}

/**
 * Shown to anyone but an administrator who opens the console or the drive: a guest can sign in, a member is told
 * whom to ask. The drive's says where a reader finds sources instead (search, which opens a source as its file).
 */
function AdminGate({ onSignIn, files = false }: { onSignIn?: () => void; files?: boolean }) {
  const t = useT();
  return (
    <div className="gate">
      <span className="gate-mark" aria-hidden>
        <Lock size={22} />
      </span>
      <h2>{t(files ? 'gate.files.title' : 'gate.admin.title')}</h2>
      <p>{onSignIn ? t('gate.admin.guest') : t(files ? 'gate.files.body' : 'gate.admin.body')}</p>
      {files && !onSignIn && (
        <div className="gate-search">
          <SearchBox large />
        </div>
      )}
      <div className="gate-actions">
        {onSignIn ? (
          <button type="button" className="btn primary" onClick={onSignIn}>
            {t('shell.signIn')}
          </button>
        ) : (
          <Link className={`btn${files ? '' : ' primary'}`} to="/">
            {t('notFound.home')}
          </Link>
        )}
      </div>
    </div>
  );
}

/** Shown to a signed-in person who opens the upload page without being allowed to add files. */
function AdminsOnly() {
  const t = useT();
  return (
    <div className="gate">
      <h2>{t('gate.adminsOnly.title')}</h2>
      <p>{t('gate.adminsOnly.body')}</p>
      <Link className="btn primary" to="/">
        {t('notFound.home')}
      </Link>
    </div>
  );
}

const TEXT_SIZE_LABEL: Record<TextSize, Key> = {
  small: 'appearance.text.small',
  standard: 'appearance.text.standard',
  large: 'appearance.text.large',
};

/** Text size: three steps, the middle one being whatever the browser and the screen already give. The menu stays open so the effect can be seen. */
function TextSizeItems() {
  const t = useT();
  const [size, setSize] = useState<TextSize>(textSize);
  return (
    <fieldset className="menu-sizes" aria-label={t('appearance.text')}>
      {TEXT_SIZES.map((s) => (
        <button
          key={s}
          type="button"
          role="menuitemradio"
          aria-checked={s === size}
          className={`size-${s}`}
          onClick={() => {
            setTextSize(s);
            setSize(s);
          }}
        >
          {t(TEXT_SIZE_LABEL[s])}
        </button>
      ))}
    </fieldset>
  );
}

/** Narrower than this, the bar has no room for the light and dark switch: it is in the menu beside it (styles.css). */
const PHONE = '(max-width: 480px)';

/** The light and dark switch as an item of a menu, for a phone, whose bar has no room for its own. */
function ThemeItem({ theme, toggleTheme }: { theme: Theme; toggleTheme: () => void }) {
  const t = useT();
  if (!useMedia(PHONE)) return null;
  return (
    <>
      <div className="label">{t('theme.title')}</div>
      <button type="button" role="menuitem" onClick={toggleTheme}>
        {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
        {theme === 'dark' ? t('theme.toLight') : t('theme.toDark')}
      </button>
    </>
  );
}

function AppearanceMenu({ theme, toggleTheme }: { theme: Theme; toggleTheme: () => void }) {
  const t = useT();
  const { open, shown, leaving, toggle, box, onKeyDown, onBlur } = useMenu();
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keyboard events from the menu and its trigger
    <div className="usermenu" ref={box} onKeyDown={onKeyDown} onBlur={onBlur}>
      <button
        type="button"
        onClick={toggle}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('appearance.menu')}
        title={t('appearance.menu')}
      >
        <span className="type-icon" aria-hidden>
          Aa
        </span>
      </button>
      {shown && (
        <div
          className="menu"
          role="menu"
          aria-label={t('appearance.menu')}
          data-leaving={leaving || undefined}
          inert={leaving || undefined}
        >
          <div className="label">{t('appearance.text')}</div>
          <TextSizeItems />
          <ThemeItem theme={theme} toggleTheme={toggleTheme} />
        </div>
      )}
    </div>
  );
}

/**
 * The sections under one button: on a phone, whose bar has no room for them, and on the search page, whose own tabs
 * already name them (위키, 블로그, 커뮤니티 under the box, and the same words again beside it, read as two menus of one
 * thing).
 */
function SectionsMenu({ isAdmin, queued, atWork }: { isAdmin: boolean; queued: number; atWork: number }) {
  const t = useT();
  const { hasCases, hasPeople, hasDates } = useSession();
  const { open, shown, leaving, close, toggle, box, onKeyDown, onBlur } = useMenu();
  const busy = queued > 0 || atWork > 0;
  const items: Array<{ to: string; label: Key; icon: typeof Book; note?: string }> = SPACE
    ? [
        { to: '/', label: 'nav.files', icon: FilesIcon, ...(queued ? { note: t.n('shell.queued', queued) } : {}) },
        { to: '/wiki', label: 'nav.wiki', icon: Book },
        ...(hasCases ? [{ to: '/cases', label: 'nav.cases' as Key, icon: Rows }] : []),
      ]
    : [
        ...(isAdmin
          ? [
              {
                to: '/docs',
                label: 'nav.documents' as Key,
                icon: Doc,
                ...(queued ? { note: t.n('shell.queued', queued) } : {}),
              },
            ]
          : []),
        { to: '/wiki', label: 'nav.wiki', icon: Book },
        { to: '/blog', label: 'nav.blog', icon: Feather },
        { to: '/community', label: 'nav.community', icon: Chat },
        ...(hasPeople ? [{ to: '/people', label: 'nav.people' as Key, icon: UserIcon }] : []),
        ...(hasDates ? [{ to: '/calendar', label: 'nav.calendar' as Key, icon: Calendar }] : []),
        ...(hasCases ? [{ to: '/cases', label: 'nav.cases' as Key, icon: Rows }] : []),
        { to: '/recent', label: 'nav.recent', icon: Clock },
        { to: '/office', label: 'nav.office', icon: Users, ...(atWork ? { note: t.n('shell.working', atWork) } : {}) },
      ];
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keyboard events from the menu and its trigger
    <div className="usermenu sections-menu" ref={box} onKeyDown={onKeyDown} onBlur={onBlur}>
      <button
        type="button"
        onClick={toggle}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('shell.sections')}
        title={t('shell.sections')}
      >
        <Grid size={17} />
        {busy && <span className="nav-live" aria-hidden />}
      </button>
      {shown && (
        <div
          className="menu"
          role="menu"
          aria-label={t('shell.sections')}
          data-leaving={leaving || undefined}
          inert={leaving || undefined}
        >
          {items.map(({ to, label, icon: Icon, note }) => (
            <Link key={to} to={to} role="menuitem" onClick={close}>
              <Icon size={16} />
              <span className="grow">{t(label)}</span>
              {note && <span className="note">{note}</span>}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/** What a notification says happened, over the name of what it happened to. */
function noticeWords(t: Translate, n: NotificationView): string {
  if (n.kind === 'evidence_found') return t('notifications.evidence_found', { days: n.facts.days ?? 0 });
  if (n.kind === 'answered') return t('notifications.answered');
  if (n.kind === 'space_asked') return t('notifications.space_asked', { name: n.facts.by ?? '' });
  if (n.kind === 'space_removed') return t('notifications.space_removed', { name: n.facts.by ?? '' });
  const { files = 0, failed = 0 } = n.facts;
  if (!files) return t.n('notifications.space_unread', failed);
  return [t.n('notifications.space_ready', files), failed > 0 && t.n('notifications.space_failed', failed)]
    .filter(Boolean)
    .join(' · ');
}

/**
 * What a signed-in person is told (server: knowledge/notify.ts): an old question of theirs that new material answers,
 * files they put into a space that have been read.
 * Looked at now and then while the page is in view; read when opened, or one at a time when followed.
 */
function NotificationsMenu() {
  const t = useT();
  const navigate = useNavigate();
  const { open, shown, leaving, close, toggle, box, onKeyDown, onBlur } = useMenu();
  const [state, setState] = useState<{ items: NotificationView[]; unread: number } | null>(null);
  const load = useCallback(() => {
    get<{ items: NotificationView[]; unread: number }>('/api/notifications?limit=12')
      .then(setState)
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    load();
    return every(60_000, load);
  }, [load]);
  const unread = state?.unread ?? 0;
  const label = unread ? t.n('notifications.unread', unread) : t('notifications.title');
  const follow = (n: NotificationView) => {
    close();
    if (!n.read) void post('/api/notifications/read', { ids: [n.id] }).then(load, () => undefined);
    // A space is another window's world, loaded anew (space.ts).
    if (n.subject_type === 'space') window.location.assign(n.facts.path);
    else navigate(n.facts.path);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keyboard events from the menu and its trigger
    <div className="usermenu notifications-menu" ref={box} onKeyDown={onKeyDown} onBlur={onBlur}>
      <button type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label}>
        <Bell size={17} />
        {unread > 0 && <span className="notifications-count">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {shown && (
        <div
          className="menu"
          role="menu"
          aria-label={t('notifications.title')}
          data-leaving={leaving || undefined}
          inert={leaving || undefined}
        >
          <div className="notifications-head">
            <b>{t('notifications.title')}</b>
            {unread > 0 && (
              <button
                type="button"
                className="notifications-all"
                onClick={() => void post('/api/notifications/read', { ids: 'all' }).then(load, () => undefined)}
              >
                {t('notifications.markAll')}
              </button>
            )}
          </div>
          {!state || state.items.length === 0 ? (
            <p className="notifications-empty">{t('notifications.empty')}</p>
          ) : (
            state.items.map((n) => (
              <button
                key={n.id}
                type="button"
                role="menuitem"
                className="notification"
                data-read={n.read || undefined}
                onClick={() => follow(n)}
              >
                <span className="notification-dot" aria-hidden="true" />
                <span className="notification-body">
                  <b>{noticeWords(t, n)}</b>
                  <span className="notification-on">{n.title}</span>
                  {n.facts.by && n.facts.source && (
                    <span className="notification-by">
                      {t('notifications.by', { name: n.facts.by, source: n.facts.source })}
                    </span>
                  )}
                </span>
                <Time iso={n.created_at} className="notification-at" />
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

/** A page of the wiki's in a menu. From inside a space it is another place, and is loaded anew (space.ts). */
function PlaceItem({ to, onClick, children }: { to: string; onClick: () => void; children: ReactNode }) {
  return SPACE ? (
    <a href={to} role="menuitem">
      {children}
    </a>
  ) : (
    <Link to={to} role="menuitem" onClick={onClick}>
      {children}
    </Link>
  );
}

/** The signed-in person, with sign-out one step away so a stray click does not end the session. */
function UserMenu({ user, theme, toggleTheme }: { user: User; theme: Theme; toggleTheme: () => void }) {
  const t = useT();
  const { signOut, canHandIn, hasSpaces } = useSession();
  const { open, shown, leaving, close, toggle, box, onKeyDown, onBlur } = useMenu();
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys, Escape and focus leaving the menu are caught here as they come up from its button and items
    <div className="usermenu" ref={box} onKeyDown={onKeyDown} onBlur={onBlur}>
      {/* Named by the name it shows (hidden visually on a narrow screen, never for a screen reader). */}
      <button type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open}>
        <span className="avatar" aria-hidden>
          {[...user.name][0]}
        </span>
        <span className="t">{user.name}</span>
      </button>
      {shown && (
        <div
          className="menu"
          role="menu"
          aria-label={t('user.account', { name: user.name })}
          data-leaving={leaving || undefined}
          inert={leaving || undefined}
        >
          <div className="who">
            <b>{user.name}</b>
            <span>{user.is_admin ? t('user.loginAdmin', { login: user.login }) : user.login}</span>
          </div>
          {hasSpaces && (
            <PlaceItem to="/spaces" onClick={close}>
              {t('spaces.title')}
            </PlaceItem>
          )}
          <PlaceItem to="/account" onClick={close}>
            {t('account.title')}
          </PlaceItem>
          {user.is_admin && (
            <Link to="/admin" role="menuitem" onClick={close}>
              {t('user.admin')}
            </Link>
          )}
          {/* A member who may hand files in has no drive: the upload page is theirs, reached from here. */}
          {!SPACE && !user.is_admin && canHandIn && (
            <Link to="/files" role="menuitem" onClick={close}>
              {t('user.upload')}
            </Link>
          )}
          <div className="label">{t('appearance.text')}</div>
          <TextSizeItems />
          <ThemeItem theme={theme} toggleTheme={toggleTheme} />
          <hr className="sep" />
          {/* Everything this person may read, as one archive of pages (docs/BACKUP.md). A plain link: the browser's own download takes it. */}
          <a href={at('/api/export')} role="menuitem" title={t('user.export.hint')} onClick={close}>
            {t('user.export')}
          </a>
          <button type="button" role="menuitem" onClick={() => void signOut()}>
            {t('user.signOut')}
          </button>
        </div>
      )}
    </div>
  );
}

/** The places of the wiki, in the bar. */
function Places({ queued, atWork }: { queued: number; atWork: number }) {
  const t = useT();
  const location = useLocation();
  const { user, hasCases, hasPeople, hasDates } = useSession();
  return (
    <>
      {/* The drive: where sources are kept, and where files are handed in (pages/drive). The administrators'. */}
      {(user === undefined ? LAST_ADMIN : user?.is_admin) && (
        <NavLink
          title={t('nav.documents')}
          to="/docs"
          className={({ isActive }) => (isActive || location.pathname.startsWith('/d/') ? 'active' : '')}
        >
          <Doc size={16} />
          <span className="t">
            <Steady text={t('nav.documents')} />
          </span>
          {/* Files being read on the server: a quiet mark, its count said in words to the pointer and the screen reader. */}
          {queued > 0 && (
            <span
              className="nav-working"
              role="img"
              aria-label={t.n('shell.queued', queued)}
              title={t.n('shell.queued', queued)}
            />
          )}
        </NavLink>
      )}
      {/* What the agents write for people to read and talk over: the wiki, the blog and the community. */}
      <NavLink
        title={t('nav.wiki')}
        to="/wiki"
        className={({ isActive }) => (isActive || inWiki(location.pathname, !!user?.is_admin) ? 'active' : '')}
      >
        <Book size={16} />
        <span className="t">
          <Steady text={t('nav.wiki')} />
        </span>
      </NavLink>
      <NavLink title={t('nav.blog')} to="/blog" className={({ isActive }) => (isActive ? 'active' : '')}>
        <Feather size={16} />
        <span className="t">
          <Steady text={t('nav.blog')} />
        </span>
      </NavLink>
      <NavLink title={t('nav.community')} to="/community" className={({ isActive }) => (isActive ? 'active' : '')}>
        <Chat size={16} />
        <span className="t">
          <Steady text={t('nav.community')} />
        </span>
      </NavLink>
      {/* Who works here, and what the reader's sources report one by one: only where they tell of any. */}
      {hasPeople && (
        <NavLink title={t('nav.people')} to="/people" className={({ isActive }) => (isActive ? 'active' : '')}>
          <UserIcon size={16} />
          <span className="t">
            <Steady text={t('nav.people')} />
          </span>
        </NavLink>
      )}
      {hasDates && (
        <NavLink title={t('nav.calendar')} to="/calendar" className={({ isActive }) => (isActive ? 'active' : '')}>
          <Calendar size={16} />
          <span className="t">
            <Steady text={t('nav.calendar')} />
          </span>
        </NavLink>
      )}
      {hasCases && (
        <NavLink title={t('nav.cases')} to="/cases" className={({ isActive }) => (isActive ? 'active' : '')}>
          <Rows size={16} />
          <span className="t">
            <Steady text={t('nav.cases')} />
          </span>
        </NavLink>
      )}
      <NavLink title={t('nav.recent')} to="/recent" className={({ isActive }) => (isActive ? 'active' : '')}>
        <Clock size={16} />
        <span className="t">
          <Steady text={t('nav.recent')} />
        </span>
      </NavLink>
      <NavLink title={t('nav.office')} to="/office" className={({ isActive }) => (isActive ? 'active' : '')}>
        <Users size={16} />
        <span className="t">
          <Steady text={t('nav.office')} />
        </span>
        {atWork > 0 && (
          <span
            className="nav-live"
            role="img"
            aria-label={t.n('shell.working', atWork)}
            title={t.n('shell.working', atWork)}
          />
        )}
      </NavLink>
    </>
  );
}

/** The places of a space: its files, what is written from them, and the cases they report, where they report any. */
function SpacePlaces({ queued }: { queued: number }) {
  const t = useT();
  const { pathname } = useLocation();
  const { hasCases } = useSession();
  const places: Array<{ to: string; label: Key; icon: typeof Book; on: boolean }> = [
    { to: '/', label: 'nav.files', icon: FilesIcon, on: pathname === '/' || pathname.startsWith('/d/') },
    { to: '/wiki', label: 'nav.wiki', icon: Book, on: pathname === '/wiki' || inWiki(pathname, true) },
    ...(hasCases ? [{ to: '/cases', label: 'nav.cases' as Key, icon: Rows, on: pathname === '/cases' }] : []),
  ];
  return places.map(({ to, label, icon: Icon, on }) => (
    <Link key={to} to={to} title={t(label)} className={on ? 'active' : ''} aria-current={on ? 'page' : undefined}>
      <Icon size={16} />
      <span className="t">
        <Steady text={t(label)} />
      </span>
      {to === '/' && queued > 0 && (
        <span
          className="nav-working"
          role="img"
          aria-label={t.n('shell.queued', queued)}
          title={t.n('shell.queued', queued)}
        />
      )}
    </Link>
  ));
}

function Shell({ children, theme, toggleTheme }: { children: ReactNode; theme: Theme; toggleTheme: () => void }) {
  const location = useLocation();
  const [params] = useSearchParams();
  // A space's first page has its name for a head, not the large logo the wiki's has.
  const home = !SPACE && location.pathname === '/';
  const searching = location.pathname === '/search';
  // The first page and the not-found page have a search box of their own, in the page.
  const ownSearch = location.pathname === '/' || location.pathname.startsWith('/w/') || !known(location.pathname);
  const { user, pending, canUpload, signIn } = useSession();
  const t = useT();
  const queued = useQueueSize(canUpload);
  const atWork = useAgentsAtWork();
  const scrolled = useScrolledPast(4);
  // The first page's large logo, once it has gone under the bar: the bar's own comes in where its place was kept.
  const logoGone = useScrolledPast(useCallback(() => (home ? heroLogoBottom() : 0), [home]));
  // On a phone the places do not fit beside the logo either; the bar's row of them is not drawn there (styles.css).
  const phone = useMedia(PHONE);
  const sections =
    searching || phone ? <SectionsMenu isAdmin={!!user?.is_admin} queued={queued} atWork={atWork} /> : null;
  // The line under the place you are in slides to the next one as you go, as a tab's does.
  const navBox = useIndicator<HTMLElement>('a.active', searching);

  useScrollMemory();
  useFetchAhead();

  return (
    <>
      {location.pathname !== '/search' && <LoadingBar />}
      <AgentSheetHost />
      {/* The keyboard's first stop on every page: past the header, straight to the page. Out of sight until focused. */}
      {/* biome-ignore lint/a11y/useValidAnchor: a skip link is a link to the page's main part; the click moves focus there itself so that #main is not added to the address or the history */}
      <a
        className="skip-link"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById('main')?.focus();
        }}
      >
        {t('shell.skip')}
      </a>
      <header
        className="header"
        data-scrolled={scrolled || undefined}
        data-home={home || undefined}
        data-logo={(home && logoGone) || undefined}
        data-search={location.pathname === '/search' || undefined}
      >
        {/* The logo and the places on the left, the search in the middle, the reader's own controls on the right. The
            first page has the logo large above its search box; the bar keeps the place, so nothing moves between pages. */}
        <div className="header-start">
          {SPACE ? (
            <>
              <a href="/" className="brand" aria-label={t('shell.home')} onPointerEnter={greet} onFocus={greet}>
                <KiwiLogo height={22} />
              </a>
              <SpacePlace />
            </>
          ) : (
            <Link
              to="/"
              className="brand"
              aria-label={t('shell.home')}
              tabIndex={home && !logoGone ? -1 : undefined}
              aria-hidden={(home && !logoGone) || undefined}
              onPointerEnter={greet}
              onFocus={greet}
            >
              <KiwiLogo height={22} />
            </Link>
          )}
          {/* On the search page its tabs name the sections under the box: the places are one button, with the tools. */}
          {!searching && (
            <nav className="nav" ref={navBox} aria-label={t('shell.nav')}>
              {/* Words on a wide screen; on a narrow one the icon, the word kept for screen readers. */}
              {SPACE ? <SpacePlaces queued={queued} /> : <Places queued={queued} atWork={atWork} />}
            </nav>
          )}
        </div>
        <div className="header-search">
          {!ownSearch && (
            <SearchBox
              initial={location.pathname === '/search' ? (params.get('q') ?? '') : ''}
              bar={location.pathname !== '/search'}
            />
          )}
          {location.pathname === '/search' && <div id="query-track" className="query-track" aria-hidden />}
        </div>
        {/* Not yet known who this is: the tools wait out of sight and come in together, rather than one by one, each
            pushing the last aside. A guest is known at once (SURELY_GUEST). */}
        <div className="header-tools" data-wait={pending && !SURELY_GUEST ? '' : undefined}>
          <button
            type="button"
            className="theme-switch"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? t('theme.toLight') : t('theme.toDark')}
            title={t('theme.title')}
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          {pending && !SURELY_GUEST ? (
            sections
          ) : user ? (
            <>
              {sections}
              {!SPACE && <NotificationsMenu />}
              <UserMenu user={user} theme={theme} toggleTheme={toggleTheme} />
            </>
          ) : (
            <>
              <AppearanceMenu theme={theme} toggleTheme={toggleTheme} />
              {sections}
              <button type="button" className="signin" onClick={signIn} title={t('shell.signInHint')}>
                {t('shell.signIn')}
              </button>
            </>
          )}
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      <ToTop />
    </>
  );
}

/** Two screens down a long page, a way back to its top; focus goes with it, to the page's start. */
function ToTop() {
  const t = useT();
  const far = useScrolledPast(useCallback(() => window.innerHeight * 2, []));
  const { shown, leaving } = usePresence(far, 2);
  if (!shown) return null;
  return (
    <button
      type="button"
      className="to-top"
      data-leaving={leaving || undefined}
      aria-label={t('shell.toTop')}
      title={t('shell.toTop')}
      onClick={() => {
        window.scrollTo({
          top: 0,
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        });
        document.querySelector<HTMLElement>('.brand')?.focus({ preventScroll: true });
      }}
    >
      <ArrowUp size={18} />
    </button>
  );
}
