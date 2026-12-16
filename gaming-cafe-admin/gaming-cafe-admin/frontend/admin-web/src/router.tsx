import { ChevronDown, ChevronRight, FileSpreadsheet, Menu, Timer, UserCheck, X, BadgePercent, CalendarClock, CalendarRange, LayoutGrid, IndianRupee, TicketPercent, CalendarHeart, Star, Trophy, Gamepad2, LayoutDashboard, LogOut, Monitor, ScrollText, Settings, Tags, UserCog, Users, UtensilsCrossed, type LucideIcon, ChevronLeft, CalendarDays, Plus, Clock, Ticket } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, NavLink, Outlet, useLocation } from 'react-router-dom';
import { cn, Spinner } from '@gcs/ui';
import { useQuery } from '@tanstack/react-query';
import { api } from './services/api.js';
import { useAuth } from './context/auth.js';
import { LoginPage } from './pages/login.js';
import { SupportAccessPage } from './pages/support-access.js';
import { RouteError } from './components/route-error.js';
import { LiveAlerts } from './components/live-alerts.js';
import { SessionAlertCenter } from './components/live-sessions.js';
import { closeLive } from './services/live.js';
import { OrderAlerts } from './components/order-alerts.js';
import { useCafeLogo } from './components/cafe-logo.js';
import { ConfirmProvider, localDate, ROLE_LABEL, ToastProvider } from './components/admin-ui.js';
import { NotificationBell } from './components/notifications.js';

// Each screen is its own chunk, loaded on first visit (counter tablets do not download the whole admin).
const PAGE_MODULES = [
  () => import('./pages/audit.js'),
  () => import('./pages/attendance.js'),
  () => import('./pages/sessions.js'),
  () => import('./pages/collections.js'),
  () => import('./pages/bookings.js'),
  () => import('./pages/calendar.js'),
  () => import('./pages/customers.js'),
  () => import('./pages/dashboard.js'),
  () => import('./pages/floor.js'),
  () => import('./pages/games.js'),
  () => import('./pages/menu.js'),
  () => import('./pages/pricing.js'),
  () => import('./pages/settings.js'),
  () => import('./pages/site-content.js'),
  () => import('./pages/staff.js'),
  () => import('./pages/stations.js'),
];
/** After sign-in, fetch the other screens in idle time so navigation is instant (the first load stays small). */
export function prefetchScreens(): void {
  const run = () => PAGE_MODULES.forEach((load) => void load().catch(() => undefined));
  const w = window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void };
  if (w.requestIdleCallback) w.requestIdleCallback(run, { timeout: 5000 });
  else setTimeout(run, 2000);
}
const AuditPage = lazy(() => import('./pages/audit.js').then((m) => ({ default: m.AuditPage })));
const CustomersPage = lazy(() => import('./pages/customers.js').then((m) => ({ default: m.CustomersPage })));
const DashboardPage = lazy(() => import('./pages/dashboard.js').then((m) => ({ default: m.DashboardPage })));
const GamesPage = lazy(() => import('./pages/games.js').then((m) => ({ default: m.GamesPage })));
const MenuPage = lazy(() => import('./pages/menu.js').then((m) => ({ default: m.MenuPage })));
const PricingPage = lazy(() => import('./pages/pricing.js').then((m) => ({ default: m.PricingPage })));
const BranchesPage = lazy(() => import('./pages/branches.js').then((m) => ({ default: m.BranchesPage })));
const SettingsPage = lazy(() => import('./pages/settings.js').then((m) => ({ default: m.SettingsPage })));
const StaffPage = lazy(() => import('./pages/staff.js').then((m) => ({ default: m.StaffPage })));
const StationsPage = lazy(() => import('./pages/stations.js').then((m) => ({ default: m.StationsPage })));
const BookingsPage = lazy(() => import('./pages/bookings.js').then((m) => ({ default: m.BookingsPage })));
const CouponsPage = lazy(() => import('./pages/bookings.js').then((m) => ({ default: m.CouponsPage })));
const PaymentsPage = lazy(() => import('./pages/bookings.js').then((m) => ({ default: m.PaymentsPage })));
const EventsAdminPage = lazy(() => import('./pages/site-content.js').then((m) => ({ default: m.EventsAdminPage })));
const MembershipsAdminPage = lazy(() => import('./pages/site-content.js').then((m) => ({ default: m.MembershipsAdminPage })));
const ReviewsAdminPage = lazy(() => import('./pages/site-content.js').then((m) => ({ default: m.ReviewsAdminPage })));
const TournamentsAdminPage = lazy(() => import('./pages/site-content.js').then((m) => ({ default: m.TournamentsAdminPage })));
const CalendarPage = lazy(() => import('./pages/calendar.js').then((m) => ({ default: m.CalendarPage })));
const FloorPage = lazy(() => import('./pages/floor.js').then((m) => ({ default: m.FloorPage })));
const AttendancePage = lazy(() => import('./pages/attendance.js').then((m) => ({ default: m.AttendancePage })));
const SessionsPage = lazy(() => import('./pages/sessions.js').then((m) => ({ default: m.SessionsPage })));
const CollectionsPage = lazy(() => import('./pages/collections.js').then((m) => ({ default: m.CollectionsPage })));
const GamePassPage = lazy(() => import('./pages/game-pass.js').then((m) => ({ default: m.GamePassPage })));

interface NavItem { to: string; label: string; icon: LucideIcon; perm: string | null; any?: string[]; element: ReactNode }

/** Single source of truth for navigation AND route guards. The API enforces the same permissions. */
const GROUPS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: 'Main',
    items: [
      { to: '/', label: 'Dashboard', icon: LayoutDashboard, perm: 'dashboard:view', element: <DashboardPage /> },
      { to: '/bookings', label: 'Bookings', icon: CalendarClock, perm: 'booking:view', element: <BookingsPage /> },
      { to: '/calendar', label: 'Calendar', icon: CalendarRange, perm: 'booking:view', element: <CalendarPage /> },
      { to: '/floor', label: 'Gaming stations', icon: LayoutGrid, perm: 'floor:view', element: <FloorPage /> },
      { to: '/sessions', label: 'Sessions', icon: Timer, perm: 'floor:view', element: <SessionsPage /> },
    ],
  },
  {
    title: 'Money',
    items: [
      { to: '/payments', label: 'Payments', icon: IndianRupee, perm: null, any: ['finance:view', 'booking:view'], element: <PaymentsPage /> },
      { to: '/collections', label: 'Reports', icon: FileSpreadsheet, perm: 'finance:view', element: <CollectionsPage /> },
      { to: '/coupons', label: 'Coupons', icon: TicketPercent, perm: 'pricing:manage', element: <CouponsPage /> },
    ],
  },
  {
    title: 'People',
    items: [
      { to: '/customers', label: 'Customers', icon: Users, perm: 'customer:view', element: <CustomersPage /> },
      { to: '/staff', label: 'Staff management', icon: UserCog, perm: 'staff:manage', element: <StaffPage /> },
      { to: '/attendance', label: 'Attendance', icon: UserCheck, perm: null, any: ['attendance:self', 'attendance:manage', 'staff:manage'], element: <AttendancePage /> },
      { to: '/audit', label: 'Activity log', icon: ScrollText, perm: 'audit:view', element: <AuditPage /> },
    ],
  },
  {
    title: 'Set up',
    items: [
      { to: '/stations', label: 'Setup management', icon: Monitor, perm: 'floor:view', element: <StationsPage /> },
      { to: '/games', label: 'Games', icon: Gamepad2, perm: 'dashboard:view', element: <GamesPage /> },
      { to: '/pricing', label: 'Pricing', icon: Tags, perm: 'dashboard:view', element: <PricingPage /> },
      { to: '/menu', label: 'Food & drinks', icon: UtensilsCrossed, perm: 'dashboard:view', element: <MenuPage /> },
    ],
  },
  {
    title: 'Events',
    items: [
      { to: '/tournaments', label: 'Tournaments', icon: Trophy, perm: 'content:manage', element: <TournamentsAdminPage /> },
      { to: '/events', label: 'Parties & events', icon: CalendarHeart, perm: 'content:manage', element: <EventsAdminPage /> },
      { to: '/game-pass', label: 'Game pass', icon: Ticket, perm: 'dashboard:view', element: <GamePassPage /> },
      { to: '/memberships', label: 'Memberships', icon: BadgePercent, perm: 'dashboard:view', element: <MembershipsAdminPage /> },
      { to: '/reviews', label: 'Reviews', icon: Star, perm: 'content:manage', element: <ReviewsAdminPage /> },
      { to: '/settings', label: 'Café settings', icon: Settings, perm: 'dashboard:view', element: <SettingsPage /> },
      { to: '/branches', label: 'Opening hours', icon: Clock, perm: 'dashboard:view', element: <BranchesPage /> },
    ],
  },
];

function allowed(item: NavItem, can: (p: string) => boolean): boolean {
  if (item.any) return item.any.some(can);
  return !item.perm || can(item.perm);
}

function Guard({ item }: { item: NavItem }) {
  const { can } = useAuth();
  return allowed(item, can) ? <>{item.element}</> : <p className="text-muted">You do not have access to this section.</p>;
}

function Protected() {
  const { state } = useAuth();
  const location = useLocation();
  if (state.status === 'loading') return <div className="grid min-h-dvh place-items-center bg-bg text-muted"><Spinner className="h-6 w-6" /></div>;
  if (state.status === 'signedOut') return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <SignedIn />;
}

/**
 * Support access (a platform admin signed in as the owner: always visible, with the reason and end time) and a
 * cafe paused for billing (only the Subscription screen works until it is paid).
 */
function AccountBanners() {
  const { state, can } = useAuth();
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  const billing = useQuery({ queryKey: ['billing-lock'], queryFn: () => api.get<{ locked: boolean }>('/api/v1/admin/billing'), enabled: can('billing:manage'), staleTime: 60_000, retry: false });
  if (state.status !== 'signedIn') return null;
  const imp = state.profile.impersonation;
  return (
    <>
      {!online && (
        <div role="alert" className="mb-5 rounded-xl border border-danger/60 bg-danger/10 px-4 py-3 text-sm">
          <strong>No internet connection.</strong> Nothing can be saved or charged until it is back; screens refresh automatically when it returns.
        </div>
      )}
      {imp && (
        <div role="status" className="mb-5 rounded-xl border border-warning/60 bg-warning/10 px-4 py-3 text-sm">
          <strong>Support access:</strong> {imp.adminName} from the platform team is signed in as the owner ({imp.reason}). Every action is recorded. Ends {new Date(imp.expiresAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}.
        </div>
      )}
      {billing.data?.locked && (
        <div role="alert" className="mb-5 rounded-xl border border-danger/60 bg-danger/10 px-4 py-3 text-sm">
          Your cafe is paused until the subscription is paid. Please contact support to renew.
        </div>
      )}
    </>
  );
}

/** Live counts for the menu badges (shares the dashboard's cache, refreshed every minute). */
function useNavBadges(enabled: boolean): { badges: Record<string, number>; busy: number; total: number } | null {
  const today = localDate();
  const q = useQuery({
    queryKey: ['dashboard-overview', today, today],
    queryFn: () => api.get<NavOverview>(`/api/v1/admin/dashboard/overview?from=${today}&to=${today}`),
    enabled,
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
  const d = q.data;
  if (!d) return null;
  const waiting = d.timeline.filter((b) => ['HELD', 'PENDING_PAYMENT', 'CONFIRMED'].includes(b.status)).length;
  return {
    badges: { '/bookings': waiting, '/sessions': d.cards.activeSessions, '/payments': d.cards.pendingPayments.count },
    busy: d.stations.counts.inUse,
    total: d.stations.counts.total - d.stations.counts.offline - d.stations.counts.maintenance,
  };
}
interface NavOverview { cards: { activeSessions: number; pendingPayments: { count: number } }; timeline: Array<{ status: string }>; stations: { counts: { total: number; inUse: number; offline: number; maintenance: number } } }

/** Today's date and the time, updated every 30 seconds. */
function TopClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(t); }, []);
  return (
    <span className="tb-chip tb-clock" aria-label={now.toLocaleString('en-IN', { dateStyle: 'full', timeStyle: 'short' })}>
      <CalendarDays className="h-4 w-4" aria-hidden />
      <span>{now.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
      <span className="tb-dot" aria-hidden />
      <span className="tabular-nums">{now.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase()}</span>
    </span>
  );
}

/** "Section › Page" for the open screen. */
function useCrumb(pathname: string): { group: string; label: string; icon: LucideIcon } | null {
  for (const g of GROUPS) {
    const hit = g.items.find((i) => (i.to === '/' ? pathname === '/' : pathname === i.to || pathname.startsWith(`${i.to}/`)));
    if (hit) return { group: g.title, label: hit.label, icon: hit.icon };
  }
  return null;
}

const COLLAPSE_KEY = 'adm-sidebar-collapsed';

/** Top bar profile: avatar, name and role; opens a small menu below it with Sign out. */
function UserCard({ name, role, onSignOut }: { name: string; role: string; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const initials = name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?';
  return (
    <div className="relative" ref={ref}>
      <button type="button" className="tb-user" aria-haspopup="menu" aria-expanded={open} aria-label={`${name}, ${role}. Account menu`} onClick={() => setOpen((o) => !o)}>
        <span className="tb-avatar" aria-hidden>{initials}</span>
        <span className="tb-user-text">
          <span className="tb-user-name">{name}</span>
          <span className="tb-user-role">{role}</span>
        </span>
        <ChevronDown className={cn('tb-user-chev', open && 'is-open')} aria-hidden />
      </button>
      {open && (
        <div role="menu" className="tb-user-menu">
          <div className="tb-user-menu-head">
            <span className="tb-avatar is-lg" aria-hidden>{initials}</span>
            <span className="min-w-0"><span className="block truncate font-semibold">{name}</span><span className="block truncate text-xs text-muted">{role}</span></span>
          </div>
          <button role="menuitem" type="button" className="tb-signout" onClick={() => { setOpen(false); onSignOut(); }}><LogOut className="h-4 w-4" aria-hidden /> Sign out</button>
        </div>
      )}
    </div>
  );
}

function SignedIn() {
  const { state, can, signOut } = useAuth();
  const location = useLocation();
  const logo = useCafeLogo();
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem(COLLAPSE_KEY) === '1'; } catch { return false; } });
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 1024px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const on = () => setWide(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const mini = collapsed || !wide;
  const live = useNavBadges(state.status === 'signedIn' && state.profile.permissions.includes('dashboard:view'));
  const badges = live?.badges ?? {};
  const crumb = useCrumb(location.pathname);
  useEffect(() => prefetchScreens(), []);
  useEffect(() => setMenuOpen(false), [location.pathname, location.search]);
  useEffect(() => { try { localStorage.setItem(COLLAPSE_KEY, collapsed ? '1' : '0'); } catch { /* private mode */ } }, [collapsed]);
  // Mobile drawer: Escape closes it and the page behind does not scroll.
  useEffect(() => {
    if (!menuOpen) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('keydown', esc);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', esc); document.body.style.overflow = prev; };
  }, [menuOpen]);
  if (state.status !== 'signedIn') return null;
  const { profile } = state;
  const doSignOut = () => { closeLive(); void signOut(); };
  const roleLabel = ROLE_LABEL[profile.role] ?? profile.role.toLowerCase();
  const nav = (mini: boolean) => (
    <nav className="sb-nav" aria-label="Main">
      {GROUPS.map((g) => {
        const items = g.items.filter((i) => allowed(i, can));
        if (!items.length) return null;
        return (
          <div key={g.title} className="sb-group">
            {g.title && <p className={cn('sb-group-title', mini && 'sr-only')}>{g.title}</p>}
            {items.map(({ to, label, icon: Icon }) => {
              const n = badges[to] ?? 0;
              return (
                <NavLink key={to} to={to} end={to === '/'} title={mini ? label : undefined} className={cn('sb-link', mini && 'is-mini')}>
                  <Icon className="sb-icon" aria-hidden />
                  <span className={cn('min-w-0 flex-1 truncate', mini && 'sr-only')}>{label}</span>
                  {n > 0 && <span className={cn('sb-badge', mini && 'is-dot')} aria-label={`${n} waiting`}>{mini ? '' : n > 99 ? '99+' : n}</span>}
                </NavLink>
              );
            })}
          </div>
        );
      })}
    </nav>
  );

  const brand = (mini: boolean) => (
    <NavLink to="/" className={cn('sb-brand', mini && 'is-mini')} aria-label={`${profile.tenant.name} dashboard`}>
      <span className="sb-brand-mark" aria-hidden>{logo ? <img src={logo} alt="" decoding="async" className="h-full w-full rounded-[inherit] object-contain" /> : <Gamepad2 className="h-5 w-5" />}</span>
      {!mini && (
        <span className="min-w-0">
          <span className="sb-brand-name">{profile.tenant.name}</span>
          <span className="sb-brand-sub">Gaming café · Admin</span>
        </span>
      )}
    </NavLink>
  );

  const sidebarBody = (mini: boolean) => (
    <>
      <div className="sb-head">{brand(mini)}</div>
      <div className="sb-scroll">{nav(mini)}</div>
    </>
  );

  return (
    <ToastProvider>
    <ConfirmProvider>
      <OrderAlerts />
      <div className="app-shell">
        {/* Desktop sidebar (collapsible). Below 1024px it is a slide-in drawer. */}
        <aside className={cn('sb hidden md:flex', mini && 'is-collapsed')} aria-label="Sidebar">
          {sidebarBody(mini)}
          {wide && <button type="button" className="sb-collapse" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-pressed={collapsed} onClick={() => setCollapsed((c) => !c)}>
            {collapsed ? <ChevronRight className="h-4 w-4" aria-hidden /> : <ChevronLeft className="h-4 w-4" aria-hidden />}
          </button>}
        </aside>

        {menuOpen && (
          <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
            <button type="button" className="adm-drawer-backdrop" aria-label="Close menu" onClick={() => setMenuOpen(false)} />
            <aside className="sb sb-drawer">
              <button type="button" className="sb-drawer-close" aria-label="Close menu" onClick={() => setMenuOpen(false)}><X className="h-5 w-5" aria-hidden /></button>
              {sidebarBody(false)}
            </aside>
          </div>
        )}

        <div className="app-body">
          {/* Top bar: café name and menu button on phones; the signed-in person and Sign out on the right. */}
          <header className="app-topbar">
            <button type="button" className="mtb-menu" aria-label="Open menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}><Menu className="h-5 w-5" aria-hidden /></button>
            <NavLink to="/" className="mtb-brand">
              <span className="mtb-name">{profile.tenant.name}</span>
              <span className="mtb-sub">Gaming café · Admin</span>
            </NavLink>
            {crumb && (
              <nav className="tb-crumb" aria-label="You are here">
                <span className="tb-crumb-icon" aria-hidden><crumb.icon className="h-4 w-4" /></span>
                <span className="tb-crumb-group">{crumb.group}</span>
                <ChevronRight className="h-3.5 w-3.5 opacity-60" aria-hidden />
                <span className="tb-crumb-page" aria-current="page">{crumb.label}</span>
              </nav>
            )}
            <div className="tb-spacer" />
            <TopClock />
            {live && live.total > 0 && can('floor:view') && (
              <NavLink to="/floor" className="tb-chip tb-live" title="Open Gaming stations">
                <span className="tb-live-dot" aria-hidden />
                <span><b>{live.busy}</b> of {live.total} stations busy</span>
              </NavLink>
            )}
            {location.pathname !== '/' && can('booking:manage') && (
              <NavLink to="/bookings?new=1" className="tb-new"><Plus className="h-4 w-4" aria-hidden /><span>New booking</span></NavLink>
            )}
            <span className="tb-bell"><NotificationBell /></span>
            <UserCard name={profile.name ?? profile.phone} role={roleLabel} onSignOut={doSignOut} />
          </header>
          <main className="app-main">
            <AccountBanners />
            <Suspense fallback={<div className="grid place-items-center py-20 text-muted"><Spinner className="h-6 w-6" /></div>}>
              <Outlet />
            </Suspense>
          </main>
        </div>
        <LiveAlerts />
        <SessionAlertCenter />
      </div>
    </ConfirmProvider>
    </ToastProvider>
  );
}

export const router = createBrowserRouter(
  [
    { path: '/login', element: <LoginPage />, errorElement: <RouteError /> },
    { path: '/support-access', element: <SupportAccessPage /> },
    {
      path: '/',
      element: <Protected />,
      errorElement: <RouteError />,
      children: GROUPS.flatMap((g) => g.items).map((item) => (item.to === '/' ? { index: true, element: <Guard item={item} /> } : { path: item.to.slice(1), element: <Guard item={item} /> })),
    },
  ],
  { basename: import.meta.env.BASE_URL.replace(/\/$/, '') || '/' },
);
