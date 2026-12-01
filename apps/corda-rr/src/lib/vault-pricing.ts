import { floorUsdc } from '@/lib/format';

/** Latest published NAV converted from USD per EPIC to USDC per EPIC. */
export function vtokenPriceInUsdc(navUsd: number | null, usdcUsd: number | null): number | null {
  if (navUsd === null || usdcUsd === null || !Number.isFinite(usdcUsd) || usdcUsd <= 0 || !Number.isFinite(navUsd) || navUsd <= 0) {
    return null;
  }
  const price = navUsd / usdcUsd;
  return Number.isFinite(price) && price > 0 ? price : null;
}

/** Whether `vtokens` EPIC at `navUsd` USD each is worth less than
 *  `MIN_REDEMPTION_USD`. The value is floored to the cent like a balance,
 *  so an amount worth $999.999 is refused rather than rounded up into
 *  range. */
export function isBelowMinimumRedemption(vtokens: number, navUsd: number, minimumTransaction: number): boolean {
  return floorUsdc(vtokens * navUsd) < minimumTransaction;
}
