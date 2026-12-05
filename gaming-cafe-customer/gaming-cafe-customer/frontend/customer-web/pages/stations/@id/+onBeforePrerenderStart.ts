/** Demo build only (pre-rendering is off otherwise): emit a static page for every demo station. */
export async function onBeforePrerenderStart() {
  const { DEMO_STATION_IDS } = await import('../../../src/demo/fixtures.js');
  return DEMO_STATION_IDS.map((id) => `/stations/${id}`);
}
