import { useConfig } from 'vike-react/useConfig';
import { usePageContext } from 'vike-react/usePageContext';
import { AmbientBackground } from '@gcs/ui';

export default function Page() {
  const { is404, abortReason, abortStatusCode } = usePageContext();
  const code = abortStatusCode ?? (is404 ? 404 : 500);
  useConfig()({ title: code === 404 ? 'Page not found' : code === 429 ? 'Please try again shortly' : 'Something went wrong' });
  const message =
    typeof abortReason === 'string'
      ? abortReason
      : is404
        ? 'We couldn’t find that page.'
        : 'Something went wrong on our side. Please try again in a moment.';
  return (
    <main id="main" className="relative grid min-h-dvh place-items-center overflow-hidden px-6 text-center">
      <AmbientBackground />
      <div className="relative">
        <p className="font-stat text-6xl font-bold text-brand">{code}</p>
        <h1 className="mt-4 text-2xl font-semibold">{message}</h1>
      </div>
    </main>
  );
}
