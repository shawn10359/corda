/* ══════════════════════════════════════════════════════════════
   RUNTIME PUBLIC CONFIG
   ------------------------------------------------------------
   Config the browser needs but that must vary per environment
   without rebuilding the image.

   Vite freezes every `import.meta.env.PUBLIC_*` into the client
   bundle as a string literal at build time, and the browser has no
   `process.env`, so a server-side environment variable alone never
   reaches client code. The root loader runs on the server, reads these
   from `process.env`, and serializes them into `window.ENV`; browser
   code reads them back through `runtimeEnv`. One image then serves
   every environment.
   ══════════════════════════════════════════════════════════════ */

/// Env vars resolved at deploy time and exposed to the browser via `window.ENV`.
/// Only client-safe values belong here — anything in `window.ENV` is visible in
/// page source. Server-only values must never be listed: SESSION_SECRET, the
/// internal INVESTOR_BACKEND_URL, and SOLANA_RPC_URL (the SSR endpoint may embed
/// a provider api key). The browser's RPC endpoint is the separate, key-less
/// PUBLIC_SOLANA_RPC_URL.
export const RUNTIME_ENV_KEYS = [
  'PUBLIC_SOLANA_RPC_URL',
  'PUBLIC_SOLANA_CLUSTER',
  'VAULT_PROGRAM_ID',
  'VAULT_ID',
  'PUBLIC_INVESTOR_BACKEND_URL',
  'PUBLIC_SENTRY_DSN',
  'PUBLIC_KYC_MOCK',
  // "Get notified" on the upcoming-vault cards (notify-api.ts): the switch
  // and the Cloudflare Turnstile site key, public by design. Both are needed.
  'PUBLIC_NOTIFY_ENABLED',
  'PUBLIC_TURNSTILE_SITE_KEY',
  // Redeem-box link to Multiliquid's swap app (multiliquid.ts).
  'PUBLIC_MULTILIQUID_ENABLED',
  'PUBLIC_MULTILIQUID_SWAP_URL',
  // Minutes between NAV cut-offs, replacing the daily schedule (cutoff.ts).
  'PUBLIC_TEST_NAV_CUTOFF_INTERVAL_MINUTES',
  // Link to the EPIC vault on Loopscale (loopscale.ts).
  'PUBLIC_LOOPSCALE_ENABLED',
  'PUBLIC_LOOPSCALE_VAULT_URL',
  // Public website URL (legal-config.ts). Unprefixed because the legal
  // documents also read it server-side; listed because the terms-declined
  // screen reads it in the browser. A public ingress host — client-safe.
  'SITE_URL',
  // Where the EPIC Vault Factsheet PDF is published (factsheet.ts). Unset
  // hides every factsheet link.
  'PUBLIC_EPIC_FACTSHEET_URL',
  // Cookiebot domain group ID (cookie-consent.ts). Unset shows no banner.
  'PUBLIC_COOKIEBOT_CBID',
  // PostHog project key (analytics.ts). Public by design; unset disables analytics.
  'PUBLIC_POSTHOG_KEY',
  // Set by the image (Dockerfile), not the deployment.
  'BUILD_VERSION',
] as const;

declare global {
  interface Window {
    ENV?: Record<string, string>;
  }
}

/// Read a runtime config value. On the browser this is `window.ENV`; during SSR
/// (loaders, actions) it is `process.env`. The name need not be a
/// [RUNTIME_ENV_KEYS] entry — a server-only name simply misses `window.ENV` and
/// resolves from `process.env` on the server. Returns undefined when unset so
/// callers can fall back to a build-time or default value.
export function runtimeEnv(name: string): string | undefined {
  if (typeof window !== 'undefined') {
    const fromWindow = window.ENV?.[name]?.trim();
    if (fromWindow) return fromWindow;
  }
  if (typeof process !== 'undefined') {
    const fromProcess = process.env?.[name]?.trim();
    if (fromProcess) return fromProcess;
  }
  return undefined;
}

/// Collect the runtime config from `process.env` for injection into the page.
/// Server-only; call from the root loader.
export function collectRuntimeEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of RUNTIME_ENV_KEYS) {
    const value = process.env[key]?.trim();
    if (value) env[key] = value;
  }
  return env;
}

/// Serialize the runtime config for a `<script>window.ENV=…</script>` tag.
/// Escapes `<` so a value can't close the script element and inject markup.
export function serializeRuntimeEnv(env: Record<string, string>): string {
  return `window.ENV=${JSON.stringify(env).replace(/</g, '\\u003c')}`;
}
