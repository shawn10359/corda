import { httpsUrlOrNull } from '@/lib/external-link';
import { runtimeEnv } from '@/lib/runtime-env';

/* ══════════════════════════════════════════════════════════════
   LOOPSCALE VAULT LINK (PROT-3682)
   ------------------------------------------------------------
   At public launch the EPIC vault on Loopscale runs on Loopscale's
   own UI; the Corda app only links to it. Investors deposit EPIC
   there after Loopscale checks their wallet is on Corda's whitelist.

   Both values are runtime config (helm/corda-rr values
   `config.loopscaleEnabled` / `config.loopscaleVaultUrl`), so the link
   is switched on or off per environment by a helm upgrade, with no
   image rebuild. The URL defaults to the EPIC vault page and can be
   overridden by config alone.
   ══════════════════════════════════════════════════════════════ */

export const LOOPSCALE_DEFAULT_URL = 'https://app.loopscale.com/loops/epic-usdc/';

/// The EPIC vault's page on Loopscale, or null when the link is switched off.
/// Off unless PUBLIC_LOOPSCALE_ENABLED is exactly "1". An empty URL means
/// the EPIC vault page. A value that isn't an https URL fails closed (no link).
export function loopscaleVaultUrl(): string | null {
  if (runtimeEnv('PUBLIC_LOOPSCALE_ENABLED') !== '1') return null;
  return httpsUrlOrNull(runtimeEnv('PUBLIC_LOOPSCALE_VAULT_URL') || LOOPSCALE_DEFAULT_URL);
}
