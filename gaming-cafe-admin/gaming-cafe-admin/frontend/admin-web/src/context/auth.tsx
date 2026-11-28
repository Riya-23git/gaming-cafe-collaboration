import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { StaffProfile } from '@gcs/types';
import { api, onSessionChange } from '../services/api.js';

type AuthState = { status: 'loading' } | { status: 'signedOut' } | { status: 'signedIn'; profile: StaffProfile };

interface AuthContextValue {
  state: AuthState;
  can: (permission: string) => boolean;
  signOut: () => Promise<void>;
  reloadProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });

  useEffect(() => {
    const off = onSessionChange((s) => setState(s ? { status: 'signedIn', profile: s.profile } : { status: 'signedOut' }));
    void api.refresh().then((s) => {
      if (!s) setState({ status: 'signedOut' });
    });
    return off;
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      can: (p) => state.status === 'signedIn' && state.profile.permissions.includes(p),
      signOut: () => api.logout(),
      reloadProfile: async () => {
        const profile = await api.get<StaffProfile>('/api/v1/admin/auth/me');
        setState({ status: 'signedIn', profile });
      },
    }),
    [state],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}

export function useProfile(): StaffProfile {
  const { state } = useAuth();
  if (state.status !== 'signedIn') throw new Error('Not signed in');
  return state.profile;
}
