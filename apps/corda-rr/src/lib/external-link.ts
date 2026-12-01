/// `raw` as an absolute https URL, or null. Partner links come from runtime
/// config, so anything else — http, `javascript:`, `data:`, a relative or
/// protocol-relative path — fails closed (no link) rather than linking
/// somewhere unexpected.
export function httpsUrlOrNull(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}
