import { useEffect, useState, type ReactNode } from 'react';
import { navigate } from 'vike/client/router';
import { usePageContext } from 'vike-react/usePageContext';
import type { CustomerProfile } from '@gcs/types';
import { Spinner } from '@gcs/ui';
import { api } from '../services/api.js';

/** Restores the customer session (refresh cookie); sends signed-out visitors to sign in and back here after. */
export function useCustomer(): CustomerProfile | null {
  const [profile, setProfile] = useState<CustomerProfile | null>(null);
  useEffect(() => {
    const here = window.location.pathname;
    void api.refresh().then((s) => {
      // The visitor may already have been sent elsewhere (e.g. a reload goes home); don't pull them to sign-in then.
      if (window.location.pathname !== here || (window as { __gcsGoingHome?: boolean }).__gcsGoingHome) return;
      if (!s) {
        void navigate(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
        return;
      }
      setProfile(s.profile);
    });
  }, []);
  return profile;
}

const TABS = [
  ['/account', 'Overview', '🏠'],
  ['/account/bookings', 'Bookings', '📅'],
  ['/account/membership', 'Membership', '👑'],
  ['/account/tournaments', 'Tournaments', '🏆'],
  ['/account/wallet', 'Wallet', '👛'],
  ['/account/loyalty', 'Points', '⭐'],
  ['/account/offers', 'Offers', '🎁'],
  ['/account/refer', 'Refer a friend', '🤝'],
  ['/account/invoices', 'Invoices', '🧾'],
  ['/account/messages', 'Messages', '💬'],
] as const;

export function AccountShell({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  const { urlPathname } = usePageContext();
  return (
    <main id="main" className={`acct mx-auto ${wide ? 'max-w-6xl' : 'max-w-4xl'} px-5 pb-20 pt-24 md:px-8 md:pt-28`}>
      <nav aria-label="Account" className="rail acx-nav -mx-5 mb-8 flex gap-2 overflow-x-auto px-5 md:mx-0 md:flex-wrap md:px-0">
        {TABS.map(([href, label, icon]) => {
          const active = href === '/account' ? urlPathname === href : urlPathname.startsWith(href);
          return (
            <a key={href} href={href} aria-current={active ? 'page' : undefined} className={`acx-tab shrink-0 rounded-full px-4 py-2 text-sm transition-colors ${active ? 'bg-ink text-bg' : 'text-muted hover:text-ink'}`}>
              <span aria-hidden className="mr-1.5">{icon}</span>{label}
            </a>
          );
        })}
      </nav>
      <h1 className="text-[clamp(2rem,4.5vw,3rem)] font-bold leading-tight">{title}</h1>
      <div className="mt-8">{children}</div>
    </main>
  );
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="grid min-h-[40vh] place-items-center text-muted">
      <Spinner className="h-6 w-6" label={label} />
    </div>
  );
}
