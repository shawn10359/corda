/* ══════════════════════════════════════════════════════════════
   SENTRY EMAIL SCRUB
   ------------------------------------------------------------
   Masks anything shaped like an email address before an event or
   breadcrumb leaves the process, on the browser and the SSR server
   alike. The "Get notified" flow never puts the address in an error
   on purpose; this is the backstop for when something does.
   ══════════════════════════════════════════════════════════════ */

const EMAIL_IN_TEXT = /[^\s@"'<>(),;:]+@(?:[^\s@"'<>(),;:.]+\.)+(?:xn--[\p{L}\p{N}-]+|\p{L}{2,})/gu;
export const EMAIL_PLACEHOLDER = '[email]';

/** Deep enough for Sentry's event shape; stops a cyclic or pathological value. */
const MAX_DEPTH = 12;

function scrubValue(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return value.replace(EMAIL_IN_TEXT, EMAIL_PLACEHOLDER);
  if (depth >= MAX_DEPTH || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = scrubValue(value[i], depth + 1);
    return value;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) record[key] = scrubValue(record[key], depth + 1);
  return value;
}

/** Mutates and returns `event`, so it drops straight into `beforeSend` / `beforeBreadcrumb`. */
export function scrubEmails<T>(event: T): T {
  return scrubValue(event, 0) as T;
}
