import { useQuery } from '@tanstack/react-query';
import { api } from '../services/api.js';

/** Query key shared with the Website page, which refreshes it after branding is saved or published. */
export const CAFE_BRANDING_KEY = ['cafe-branding'] as const;

/**
 * The cafe's logo, read from the same public bootstrap the customer website uses, so both sites always show
 * the same uploaded logo. Works before sign-in (the endpoint is public and resolves the cafe from the host).
 */
export function useCafeLogo(): string | null {
  const q = useQuery({
    queryKey: CAFE_BRANDING_KEY,
    queryFn: () => api.get<{ branding: { logoUrl?: string | null } | null }>('/api/v1/public/bootstrap'),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  return q.data?.branding?.logoUrl ?? null;
}

/** Renders the logo when the cafe has one; renders nothing otherwise so callers keep their text name. */
export function CafeLogo({ name, className }: { name: string; className?: string }) {
  const logo = useCafeLogo();
  if (!logo) return null;
  return <img src={logo} alt={name} className={className} decoding="async" />;
}
