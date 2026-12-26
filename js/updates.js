// Version & GitHub repository helper for GetTab (by Chatak Katkar).
export const GITHUB_REPOS_URL = 'https://github.com/chatak1126?tab=repositories';

/** The installed version, from the manifest. */
export async function currentVersion() {
  try { if (globalThis.chrome?.runtime?.getManifest) return chrome.runtime.getManifest().version; } catch { /* not an extension page */ }
  try { return (await (await fetch('manifest.json', { cache: 'no-store' })).json()).version; } catch { return '1.0.0'; }
}
