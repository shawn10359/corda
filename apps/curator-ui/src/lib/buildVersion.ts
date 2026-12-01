// The image writes /version.json at build time (Dockerfile); a dev server has none.
export const DEV_BUILD_VERSION = '0.0.0-dev';

export function parseBuildVersion(payload: unknown): string {
  const version = (payload as { version?: unknown } | null)?.version;
  return typeof version === 'string' && version.trim() ? version.trim() : DEV_BUILD_VERSION;
}

export async function fetchBuildVersion(): Promise<string> {
  try {
    const response = await fetch('/version.json', { cache: 'no-store', headers: { Accept: 'application/json' } });
    return response.ok ? parseBuildVersion(await response.json()) : DEV_BUILD_VERSION;
  } catch {
    return DEV_BUILD_VERSION;
  }
}
