import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AgentsTab } from '../admin/Agents';
import { AiWorkTab } from '../admin/AiWork';
import { AuditTab } from '../admin/Audit';
import { CollectionsTab } from '../admin/Collections';
import { DisagreementsTab } from '../admin/Disagreements';
import { EditedTab } from '../admin/Edited';
import { EditorsTab } from '../admin/editors/EditorsTab';
import { GroupsTab } from '../admin/Groups';
import { ModelsTab } from '../admin/Models';
import { OverviewTab } from '../admin/Overview';
import { RelationsTab } from '../admin/Relations';
import { SettingsTab } from '../admin/Settings';
import { SpacesTab } from '../admin/Spaces';
import { TasksTab } from '../admin/Tasks';
import { UsageTab } from '../admin/Usage';
import { UsersTab } from '../admin/Users';
import { AdminPlace, type AdminTab, Notices } from '../admin/ui';
import { KiwiMark } from '../components/brand';
import {
  Alert,
  Book,
  Check,
  Clock,
  Contents,
  Files,
  Filter,
  Folder,
  History,
  Link2,
  Pencil,
  Play,
  Sparkle,
  User,
  Users,
} from '../components/icons';
import { type Key, useT } from '../i18n';
import '../admin.css';

/**
 * The console's places, in the groups an administrator looks for them in (spec §18: access,
 * sources, editing, agents and work, operation). The overview stands first and the settings
 * last, each a group of one without a heading.
 */
const GROUPS: Array<{ label: Key | null; tabs: Array<[AdminTab, Key]> }> = [
  { label: null, tabs: [['overview', 'admin.tab.overview']] },
  {
    label: 'admin.group.people',
    tabs: [
      ['users', 'admin.tab.users'],
      ['groups', 'admin.tab.groups'],
      ['audit', 'admin.tab.audit'],
    ],
  },
  {
    label: 'admin.group.sources',
    tabs: [
      ['collections', 'admin.tab.collections'],
      ['spaces', 'spaces.title'],
      ['usage', 'admin.tab.usage'],
      ['relations', 'admin.tab.relations'],
      ['disagreements', 'admin.tab.disagreements'],
    ],
  },
  {
    label: 'admin.group.editing',
    tabs: [
      ['ai', 'admin.tab.ai'],
      ['edited', 'admin.tab.edited'],
    ],
  },
  {
    label: 'admin.group.work',
    tabs: [
      ['editors', 'admin.tab.editors'],
      ['tasks', 'admin.tab.tasks'],
      ['agents', 'admin.tab.agents'],
      ['models', 'admin.tab.models'],
    ],
  },
  { label: null, tabs: [['settings', 'admin.tab.settings']] },
];
const NAV_ICONS: Record<AdminTab, typeof User> = {
  overview: Contents,
  users: User,
  groups: Users,
  audit: History,
  collections: Files,
  spaces: Folder,
  usage: Book,
  relations: Link2,
  disagreements: Alert,
  ai: Check,
  edited: Pencil,
  editors: () => <KiwiMark size={17} />,
  tasks: Clock,
  agents: Play,
  models: Sparkle,
  settings: Filter,
};
const TABS = GROUPS.flatMap((g) => g.tabs.map(([id, label]) => ({ id, label, group: g.label })));

const hrefOf = (id: AdminTab, extra?: Record<string, string>) => {
  const q = new URLSearchParams(id === 'overview' ? {} : { tab: id, ...extra });
  return q.size ? `/admin?${q}` : '/admin';
};

/**
 * The administrator console: who exists, who reads what, what the agents and the work are doing.
 * Its places are a list down the side where the screen is wide and one menu where it is narrow;
 * the place being shown is in the address, so reload and the back button land where you were.
 * Each place is a page of its own: its head (admin/ui.tsx, SectionHead) is the page's h1.
 */
export function AdminPage() {
  const t = useT();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const tab = TABS.find((x) => x.id === params.get('tab')) ?? TABS[0]!;
  const menuId = useId();
  const rail = useRef<HTMLElement>(null);

  // Deep links and Back can select a destination below the visible part of the rail.
  useLayoutEffect(() => {
    const nav = rail.current;
    const current = nav?.querySelector<HTMLElement>(`[data-place="${tab.id}"]`);
    if (!nav || !current) return;
    const reveal = () => {
      const box = nav.getBoundingClientRect();
      const item = current.getBoundingClientRect();
      if (item.bottom > box.bottom) nav.scrollTop += item.bottom - box.bottom;
      else if (item.top < box.top) nav.scrollTop += item.top - box.top;
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    reveal();
    return () => observer.disconnect();
  }, [tab.id]);

  useEffect(() => {
    document.title = `${t(tab.label)} · ${t('admin.title')} · KiWi`;
  }, [tab, t]);

  const open = (id: AdminTab, extra?: Record<string, string>) => navigate(hrefOf(id, extra));

  return (
    <Notices>
      <div className="page adm">
        <nav ref={rail} className="adm-nav" aria-label={t('admin.tabs')}>
          {GROUPS.map((g, i) => (
            <div className="adm-nav-group" key={g.label ?? `solo-${i}`}>
              {g.label && (
                <p className="adm-nav-label" id={`${menuId}-${i}`}>
                  {t(g.label)}
                </p>
              )}
              <ul aria-labelledby={g.label ? `${menuId}-${i}` : undefined}>
                {g.tabs.map(([id, label]) => {
                  const Icon = NAV_ICONS[id];
                  return (
                    <li key={id}>
                      <Link to={hrefOf(id)} data-place={id} aria-current={tab.id === id ? 'page' : undefined}>
                        <Icon size={16} />
                        {t(label)}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
        {/* Where the screen is narrow the places are one menu: the phone's own picker, every label whole. */}
        <div className="adm-menu">
          <label htmlFor={`${menuId}-menu`} className="sr-only">
            {t('admin.tabs')}
          </label>
          <select id={`${menuId}-menu`} value={tab.id} onChange={(e) => open(e.target.value as AdminTab)}>
            {GROUPS.map((g) =>
              g.label ? (
                <optgroup key={g.label} label={t(g.label)}>
                  {g.tabs.map(([id, label]) => (
                    <option key={id} value={id}>
                      {t(label)}
                    </option>
                  ))}
                </optgroup>
              ) : (
                g.tabs.map(([id, label]) => (
                  <option key={id} value={id}>
                    {t(label)}
                  </option>
                ))
              ),
            )}
          </select>
        </div>
        <AdminPlace.Provider value={{ group: tab.group, open }}>
          <div key={tab.id} id="adm-panel" className="adm-panel" tabIndex={-1}>
            {tab.id === 'overview' && <OverviewTab />}
            {tab.id === 'users' && <UsersTab />}
            {tab.id === 'groups' && <GroupsTab onOpenCollections={() => open('collections')} />}
            {tab.id === 'audit' && <AuditTab />}
            {tab.id === 'collections' && <CollectionsTab />}
            {tab.id === 'spaces' && <SpacesTab />}
            {tab.id === 'usage' && <UsageTab />}
            {tab.id === 'editors' && <EditorsTab onOpen={open} />}
            {tab.id === 'agents' && <AgentsTab />}
            {tab.id === 'models' && <ModelsTab />}
            {tab.id === 'ai' && <AiWorkTab onOpen={open} />}
            {tab.id === 'edited' && <EditedTab />}
            {tab.id === 'relations' && <RelationsTab />}
            {tab.id === 'disagreements' && <DisagreementsTab />}
            {tab.id === 'tasks' && <TasksTab />}
            {tab.id === 'settings' && <SettingsTab onOpen={open} />}
          </div>
        </AdminPlace.Provider>
      </div>
    </Notices>
  );
}
