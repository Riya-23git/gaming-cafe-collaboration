import { usePageContext } from 'vike-react/usePageContext';
import type { PublicSiteBootstrap } from '@gcs/types';

export function Head() {
  const site = (usePageContext().data as { site?: PublicSiteBootstrap } | undefined)?.site;
  const favicon = site?.branding?.faviconUrl;
  return (
    <>
      <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
      <meta name="theme-color" content="#000000" />
      <meta name="color-scheme" content="dark" />
      <meta name="format-detection" content="telephone=no" />
      <link rel="manifest" href="/manifest.webmanifest" />
      <link rel="icon" href={favicon ?? '/icon-192.png'} />
      <link rel="apple-touch-icon" href="/icon-192.png" />
    </>
  );
}
