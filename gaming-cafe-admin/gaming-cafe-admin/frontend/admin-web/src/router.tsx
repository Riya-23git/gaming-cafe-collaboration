import { Activity, BadgePercent, ChartColumn, Hourglass, Link2, Megaphone, MessageSquareText, CalendarClock, CalendarRange, ChefHat, FileText, LayoutGrid, ShoppingCart, Wallet, IndianRupee, TicketPercent, Boxes, CalendarHeart, Images, Newspaper, Star, Trophy, Building2, CreditCard, Gamepad2, Globe, LayoutDashboard, LogOut, Monitor, Plug, ScrollText, Settings, ShieldCheck, Tags, UserCog, Users, UtensilsCrossed, type LucideIcon } from 'lucide-react';
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, NavLink, Outlet, useLocation } from 'react-router-dom';
import { cn, Spinner } from '@gcs/ui';
import { useQuery } from '@tanstack/react-query';
import { api } from './services/api.js';
import { useAuth } from './context/auth.js';
import { NotificationBell } from './components/notifications.js';
import { LoginPage } from './pages/login.js';
import { SupportAccessPage } from './pages/support-access.js';
import { RouteError } from './components/route-error.js';
import { StatusPage } from './pages/status.js';
import { LiveAlerts } from './components/live-alerts.js';
import { closeLive } from './services/live.js';
import { CafeLogo } from './components/cafe-logo.js';

// Each screen is its own chunk, loaded on first visit (counter tablets do not download the whole admin).
const PAGE_MODULES = [
  () => import('./pages/audit.js'),
  () => import('./pages/analytics.js'),
  () => import('./pages/domains.js'),
  () => import('./pages/marketing.js'),
  () => import('./pages/bookings.js'),
  () => import('./pages/branches.js'),
  () => import('./pages/calendar.js'),
  () => import('./pages/cash.js'),
  () => import('./pages/customers.js'),
  () => import('./pages/dashboard.js'),
  () => import('./pages/floor.js'),
  () => import('./pages/games.js'),
  () => import('./pages/integrations.js'),
  () => import('./pages/inventory.js'),
  () => import('./pages/kitchen.js'),
  () => import('./pages/menu.js'),
  () => import('./pages/pos.js'),
  () => import('./pages/pricing.js'),
  () => import('./pages/reports.js'),
  () => import('./pages/security.js'),
  () => import('./pages/settings.js'),
  () => import('./pages/site-content.js'),
  () => import('./pages/staff.js'),
  () => import('./pages/stations.js'),
  () => import('./pages/subscription.js'),
  () => import('./pages/website.js'),
];
/** After sign-in, fetch the other screens in idle time so navigation is instant (the first load stays small). */
export function prefetchScreens(): void {
  const run = () => PAGE_MODULES.forEach((load) => void load().catch(() => undefined));
  const w = window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void };
  if (w.requestIdleCallback) w.requestIdleCallback(run, { timeout: 5000 });
  else setTimeout(run, 2000);
}
const AuditPage = lazy(() => import('./pages/audit.js').then((m) => ({ default: m.AuditPage })));
const BranchesPage = lazy(() => import('./pages/branches.js').then((m) => ({ default: m.BranchesPage })));
const CustomersPage = lazy(() => import('./pages/customers.js').then((m) => ({ default: m.CustomersPage })));
const DashboardPage = lazy(() => import('./pages/dashboard.js').then((m) => ({ default: m.DashboardPage })));
const GamesPage = lazy(() => import('./pages/games.js').then((m) => ({ default: m.GamesPage })));
const IntegrationsPage = lazy(() => import('./pages/integrations.js').then((m) => ({ default: m.IntegrationsPage })));
const InventoryPage = lazy(() => import('./pages/inventory.js').then((m) => ({ default: m.InventoryPage })));
const MenuPage = lazy(() => import('./pages/menu.js').then((m) => ({ default: m.MenuPage })));
const PricingPage = lazy(() => import('./pages/pricing.js').then((m) => ({ default: m.PricingPage })));
const SecurityPage = lazy(() => import('./pages/security.js').then((m) => ({ default: m.SecurityPage })));
const SettingsPage = lazy(() => import('./pages/settings.js').then((m) => ({ default: m.SettingsPage })));
const StaffPage = lazy(() => import('./pages/staff.js').then((m) => ({ default: m.StaffPage })));
const StationsPage = lazy(() => import('./pages/stations.js').then((m) => ({ default: m.StationsPage })));
const SubscriptionPage = lazy(() => import('./pages/subscription.js').then((m) => ({ default: m.SubscriptionPage })));
const WebsitePage = lazy(() => import('./pages/website.js').then((m) => ({ default: m.WebsitePage })));
const BookingsPage = lazy(() => import('./pages/bookings.js').then((m) => ({ default: m.BookingsPage })));
const CouponsPage = lazy(() => import('./pages/bookings.js').then((m) => ({ default: m.CouponsPage })));
const PaymentsPage = lazy(() => import('./pages/bookings.js').then((m) => ({ default: m.PaymentsPage })));
const BlogAdminPage = lazy(() => import('./pages/site-content.js').then((m) => ({ default: m.BlogAdminPage })));
const EventsAdminPage = lazy(() => import('./pages/site-content.js').then((m) => ({ default: m.EventsAdminPage })));
const GalleryAdminPage = lazy(() => import('./pages/site-content.js').then((m) => ({ default: m.GalleryAdminPage })));
const MembershipsAdminPage = lazy(() => import('./pages/site-content.js').then((m) => ({ default: m.MembershipsAdminPage })));
const ReviewsAdminPage = lazy(() => import('./pages/site-content.js').then((m) => ({ default: m.ReviewsAdminPage })));
const TournamentsAdminPage = lazy(() => import('./pages/site-content.js').then((m) => ({ default: m.TournamentsAdminPage })));
const CalendarPage = lazy(() => import('./pages/calendar.js').then((m) => ({ default: m.CalendarPage })));
const CashPage = lazy(() => import('./pages/cash.js').then((m) => ({ default: m.CashPage })));
const FloorPage = lazy(() => import('./pages/floor.js').then((m) => ({ default: m.FloorPage })));
const KitchenPage = lazy(() => import('./pages/kitchen.js').then((m) => ({ default: m.KitchenPage })));
const PosPage = lazy(() => import('./pages/pos.js').then((m) => ({ default: m.PosPage })));
const AnalyticsPage = lazy(() => import('./pages/analytics.js').then((m) => ({ default: m.AnalyticsPage })));
const DomainsPage = lazy(() => import('./pages/domains.js').then((m) => ({ default: m.DomainsPage })));
const CampaignsPage = lazy(() => import('./pages/marketing.js').then((m) => ({ default: m.CampaignsPage })));
const TemplatesPage = lazy(() => import('./pages/marketing.js').then((m) => ({ default: m.TemplatesPage })));
const WaitlistPage = lazy(() => import('./pages/marketing.js').then((m) => ({ default: m.WaitlistPage })));
const ReportsPage = lazy(() => import('./pages/reports.js').then((m) => ({ default: m.ReportsPage })));

interface NavItem { to: string; label: string; icon: LucideIcon; perm: string | null; any?: string[]; element: ReactNode }

/** Single source of truth for navigation AND route guards. The API enforces the same permissions. */
const GROUPS: Array<{ title: string; items: NavItem[] }> = [
  { title: 'Overview', items: [{ to: '/', label: 'Dashboard', icon: LayoutDashboard, perm: 'dashboard:view', element: <DashboardPage /> }] },
  {
    title: 'Counter',
    items: [
      { to: '/floor', label: 'Live floor', icon: LayoutGrid, perm: 'floor:view', element: <FloorPage /> },
      { to: '/pos', label: 'Point of sale', icon: ShoppingCart, perm: 'pos:operate', element: <PosPage /> },
      { to: '/kitchen', label: 'Kitchen', icon: ChefHat, perm: 'order:manage', element: <KitchenPage /> },
      { to: '/cash', label: 'Cash & shifts', icon: Wallet, perm: 'shift:operate', element: <CashPage /> },
    ],
  },
  {
    title: 'Bookings',
    items: [
      { to: '/bookings', label: 'Bookings', icon: CalendarClock, perm: 'booking:view', element: <BookingsPage /> },
      { to: '/calendar', label: 'Calendar', icon: CalendarRange, perm: 'booking:view', element: <CalendarPage /> },
      { to: '/waitlist', label: 'Waitlist', icon: Hourglass, perm: 'booking:view', element: <WaitlistPage /> },
      { to: '/reports', label: 'Day close & invoices', icon: FileText, perm: 'finance:view', element: <ReportsPage /> },
      { to: '/analytics', label: 'Business reports', icon: ChartColumn, perm: 'finance:view', element: <AnalyticsPage /> },
      { to: '/payments', label: 'Payments', icon: IndianRupee, perm: 'finance:view', element: <PaymentsPage /> },
      { to: '/coupons', label: 'Coupons', icon: TicketPercent, perm: 'pricing:manage', element: <CouponsPage /> },
    ],
  },
  {
    title: 'Catalogue',
    items: [
      { to: '/stations', label: 'Stations', icon: Monitor, perm: 'floor:view', element: <StationsPage /> },
      { to: '/games', label: 'Games', icon: Gamepad2, perm: 'dashboard:view', element: <GamesPage /> },
      { to: '/pricing', label: 'Pricing', icon: Tags, perm: 'dashboard:view', element: <PricingPage /> },
      { to: '/menu', label: 'Food & drinks', icon: UtensilsCrossed, perm: 'dashboard:view', element: <MenuPage /> },
      { to: '/inventory', label: 'Inventory', icon: Boxes, perm: 'inventory:manage', element: <InventoryPage /> },
    ],
  },
  {
    title: 'People',
    items: [
      { to: '/customers', label: 'Customers', icon: Users, perm: 'customer:view', element: <CustomersPage /> },
      { to: '/staff', label: 'Staff', icon: UserCog, perm: 'staff:manage', element: <StaffPage /> },
    ],
  },
  {
    title: 'Marketing',
    items: [
      { to: '/campaigns', label: 'WhatsApp campaigns', icon: Megaphone, perm: 'customer:manage', element: <CampaignsPage /> },
      { to: '/message-templates', label: 'Message templates', icon: MessageSquareText, perm: 'integrations:manage', element: <TemplatesPage /> },
    ],
  },
  {
    title: 'Website',
    items: [
      { to: '/website', label: 'Website content', icon: Globe, perm: null, any: ['content:manage', 'branding:manage'], element: <WebsitePage /> },
      { to: '/gallery', label: 'Gallery', icon: Images, perm: 'content:manage', element: <GalleryAdminPage /> },
      { to: '/blog', label: 'Blog', icon: Newspaper, perm: 'content:manage', element: <BlogAdminPage /> },
      { to: '/tournaments', label: 'Tournaments', icon: Trophy, perm: 'content:manage', element: <TournamentsAdminPage /> },
      { to: '/events', label: 'Parties & events', icon: CalendarHeart, perm: 'content:manage', element: <EventsAdminPage /> },
      { to: '/memberships', label: 'Memberships', icon: BadgePercent, perm: 'dashboard:view', element: <MembershipsAdminPage /> },
      { to: '/reviews', label: 'Reviews', icon: Star, perm: 'content:manage', element: <ReviewsAdminPage /> },
    ],
  },
  {
    title: 'Settings',
    items: [
      { to: '/branches', label: 'Branches', icon: Building2, perm: 'dashboard:view', element: <BranchesPage /> },
      { to: '/settings', label: 'Cafe settings', icon: Settings, perm: 'dashboard:view', element: <SettingsPage /> },
      { to: '/integrations', label: 'Integrations', icon: Plug, perm: 'integrations:manage', element: <IntegrationsPage /> },
      { to: '/domains', label: 'Domains', icon: Link2, perm: 'settings:manage', element: <DomainsPage /> },
      { to: '/subscription', label: 'Subscription', icon: CreditCard, perm: 'billing:manage', element: <SubscriptionPage /> },
      { to: '/audit', label: 'Activity log', icon: ScrollText, perm: 'audit:view', element: <AuditPage /> },
      { to: '/security', label: 'Security', icon: ShieldCheck, perm: null, element: <SecurityPage /> },
      { to: '/status', label: 'System status', icon: Activity, perm: null, element: <StatusPage /> },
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
  const location = useLocation();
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
      {billing.data?.locked && location.pathname !== '/subscription' && (
        <div role="alert" className="mb-5 rounded-xl border border-danger/60 bg-danger/10 px-4 py-3 text-sm">
          Your cafe is paused until the subscription is paid. <NavLink to="/subscription" className="font-semibold underline">Go to Subscription</NavLink>
        </div>
      )}
    </>
  );
}

function SignedIn() {
  const { state, can, signOut } = useAuth();
  useEffect(() => prefetchScreens(), []);
  if (state.status !== 'signedIn') return null;
  const { profile } = state;
  return (
    <div className="flex min-h-dvh flex-col bg-bg text-ink md:flex-row">
      <aside className="border-b border-line bg-bg-2 p-4 md:sticky md:top-0 md:h-dvh md:w-64 md:shrink-0 md:overflow-y-auto md:border-b-0 md:border-r">
        <div className="flex items-start justify-between gap-2">
          <div>
            <CafeLogo name={profile.tenant.name} className="mb-2 h-12 w-auto max-w-[11rem] object-contain" />
            <p className="font-heading text-lg font-bold">{profile.tenant.name}</p>
            <p className="mt-0.5 text-xs text-muted">{profile.name ?? profile.phone} · {profile.role.toLowerCase()}</p>
          </div>
          <NotificationBell />
        </div>
        <nav className="mt-5 flex gap-1 overflow-x-auto md:block" aria-label="Main">
          {GROUPS.map((g) => {
            const items = g.items.filter((i) => allowed(i, can));
            if (!items.length) return null;
            return (
              <div key={g.title} className="flex gap-1 md:mb-4 md:block md:space-y-0.5">
                <p className="hidden px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted md:block">{g.title}</p>
                {items.map(({ to, label, icon: Icon }) => (
                  <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => cn('flex shrink-0 items-center gap-3 rounded-xl px-3 py-2 text-sm text-muted hover:bg-white/5', isActive && 'bg-white/5 text-ink')}>
                    <Icon className="h-4 w-4" aria-hidden /> {label}
                  </NavLink>
                ))}
              </div>
            );
          })}
          <button type="button" onClick={() => { closeLive(); void signOut(); }} className="flex shrink-0 items-center gap-3 rounded-xl px-3 py-2 text-sm text-muted hover:bg-white/5 md:w-full">
            <LogOut className="h-4 w-4" aria-hidden /> Sign out
          </button>
        </nav>
      </aside>
      <main className="min-w-0 flex-1 p-5 md:p-8 lg:p-10">
        <AccountBanners />
        <Suspense fallback={<div className="grid place-items-center py-20 text-muted"><Spinner className="h-6 w-6" /></div>}>
          <Outlet />
        </Suspense>
      </main>
      <LiveAlerts />
    </div>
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
