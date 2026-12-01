/// The EPIC Vault Factsheet: one PDF, linked from the Documents tab and from
/// the factsheet card beside the deposit panel. Both read the same per-
/// environment URL, so publishing a newer PDF is a helm values change
/// (config.vtokenFactsheetUrl), not a code change.

import { runtimeEnv } from '@/lib/runtime-env';

export const EPIC_FACTSHEET_TITLE = 'EPIC Vault Factsheet';

/// Name the browser saves the PDF under. Honoured for a same-origin URL only;
/// browsers ignore `download` across origins and open the PDF instead.
export const EPIC_FACTSHEET_FILENAME = 'EPIC Vault Factsheet.pdf';

/// The factsheet URL for this environment, or undefined when none is set — in
/// which case every factsheet link is hidden. Accepts an absolute http(s) URL
/// or a same-origin path; anything else (a typo, a `javascript:` URL) is
/// treated as unset rather than rendered as a link.
export function vtokenFactsheetUrl(): string | undefined {
  const url = runtimeEnv('PUBLIC_EPIC_FACTSHEET_URL');
  if (!url) return undefined;
  if (url.startsWith('/') && !url.startsWith('//')) return url;
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:' ? url : undefined;
  } catch {
    return undefined;
  }
}
