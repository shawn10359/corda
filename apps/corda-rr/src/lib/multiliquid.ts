import { httpsUrlOrNull } from '@/lib/external-link';
import { runtimeEnv } from '@/lib/runtime-env';

/* ══════════════════════════════════════════════════════════════
   MULTILIQUID LINK-OUT (PROT-3664)
   ------------------------------------------------------------
   The Redeem box offers EPIC holders a faster exit than the standard
   T+2 redemption: a link to Multiliquid's swap app, where they swap
   EPIC for USDC on a third-party site. Nothing here moves funds — the
   app only opens the link — so the switch can live in window.ENV like
   any other client-safe value.

   Both values are runtime config (helm/corda-rr values
   `config.multiliquidEnabled` / `config.multiliquidSwapUrl`), so the
   link is switched on or off per environment by a helm upgrade, with
   no image rebuild. It stays off until the Multiliquid contract is
   signed, EPIC is listed and the copy has legal sign-off.

   "paused" keeps the option in the Redeem box but disables it, for
   when Metalayer pauses or its daily liquidity runs out: investors
   see the instant route exists and that it's back later, rather than
   it silently disappearing.
   ══════════════════════════════════════════════════════════════ */

export const MULTILIQUID_DEFAULT_SWAP_URL = 'https://swap.multiliquid.xyz/';

/// The swap URL the Redeem box links to, or null when the link is switched
/// off. Off unless PUBLIC_MULTILIQUID_ENABLED is exactly "1" or "paused". An
/// empty URL means the default. The URL may
/// carry Multiliquid's pair / referral query parameters, so they can change
/// without a release. A value that isn't an https URL fails closed (no link)
/// rather than linking somewhere unexpected.
export function multiliquidSwapUrl(): string | null {
  const flag = runtimeEnv('PUBLIC_MULTILIQUID_ENABLED');
  if (flag !== '1' && flag !== 'paused') return null;
  return httpsUrlOrNull(runtimeEnv('PUBLIC_MULTILIQUID_SWAP_URL') || MULTILIQUID_DEFAULT_SWAP_URL);
}

/// True when the link is switched to "paused": the Redeem box shows the
/// option disabled, with no way through to Multiliquid.
export function multiliquidPaused(): boolean {
  return runtimeEnv('PUBLIC_MULTILIQUID_ENABLED') === 'paused';
}
