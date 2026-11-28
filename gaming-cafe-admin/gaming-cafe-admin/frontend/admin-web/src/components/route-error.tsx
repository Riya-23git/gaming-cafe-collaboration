import { isRouteErrorResponse, useRouteError } from 'react-router-dom';

/**
 * Shown when a screen fails to render or its code chunk can't load (e.g. after a new deployment replaced it).
 * Plain language, a way out, and nothing internal on screen; details go to the browser console.
 */
export function RouteError() {
  const err = useRouteError();
  const chunk = err instanceof Error && /dynamically imported module|Loading chunk|Failed to fetch/i.test(err.message);
  const notFound = isRouteErrorResponse(err) && err.status === 404;
  if (!notFound) console.error(err);
  return (
    <main className="grid min-h-dvh place-items-center bg-bg p-6 text-ink">
      <div role="alert" className="max-w-md text-center">
        <h1 className="text-2xl font-bold">{notFound ? 'Page not found' : chunk ? 'A new version is available' : 'Something went wrong on this screen'}</h1>
        <p className="mt-2 text-muted">
          {notFound ? 'This address does not exist.' : chunk ? 'Reload to get the latest version.' : 'Your data is safe. Reload the page, and if it happens again, tell support what you were doing.'}
        </p>
        <div className="mt-6 flex justify-center gap-3">
          <button type="button" onClick={() => window.location.reload()} className="rounded-full bg-brand-action px-5 py-2 font-semibold text-on-brand">Reload</button>
          <a href={import.meta.env.BASE_URL} className="rounded-full border border-line px-5 py-2">Go to the start</a>
        </div>
      </div>
    </main>
  );
}
