import { useQuery } from '@tanstack/react-query';
import { Card, StatusDot } from '@gcs/ui';

interface Readiness {
  status: 'ready' | 'degraded';
  checks: Record<string, 'up' | 'down'>;
}

export function StatusPage() {
  const { data, error, isPending, refetch, isFetching } = useQuery({
    queryKey: ['health', 'ready'],
    queryFn: async () => {
      // Readiness returns 503 with a body when degraded, so read it directly rather than as an API error.
      const res = await fetch('/api/health/ready');
      const body = (await res.json()) as { data: Readiness };
      return body.data;
    },
    refetchInterval: 15_000,
  });

  return (
    <section aria-labelledby="status-title" className="max-w-2xl">
      <h1 id="status-title" className="text-2xl font-bold">System status</h1>
      <p className="mt-1 text-sm text-muted">Live readiness of the platform services this panel depends on.</p>
      <Card className="mt-6 p-6">
        {isPending ? (
          <div className="space-y-3" aria-busy="true">
            <div className="h-4 w-40 animate-pulse rounded bg-elevated" />
            <div className="h-4 w-32 animate-pulse rounded bg-elevated" />
          </div>
        ) : error ? (
          <p role="alert" className="text-danger">Cannot reach the API: {error.message}</p>
        ) : (
          <ul className="space-y-3">
            {Object.entries(data.checks).map(([name, state]) => (
              <li key={name} className="flex items-center justify-between">
                <span className="capitalize">{name}</span>
                <span className="flex items-center gap-2 text-sm">
                  <StatusDot tone={state === 'up' ? 'success' : 'danger'} /> {state}
                </span>
              </li>
            ))}
          </ul>
        )}
        <button type="button" onClick={() => void refetch()} disabled={isFetching} className="mt-6 text-sm text-brand-2 hover:underline disabled:opacity-50">
          {isFetching ? 'Checking…' : 'Check again'}
        </button>
      </Card>
    </section>
  );
}
