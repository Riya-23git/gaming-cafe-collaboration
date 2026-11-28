export function Head() {
  // Private, per-user pages are never indexed.
  return <meta name="robots" content="noindex, nofollow" />;
}
