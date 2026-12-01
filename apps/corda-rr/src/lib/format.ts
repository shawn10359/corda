/* ══════════════════════════════════════════════════════════════
   Number formatting — single source of truth
   ------------------------------------------------------------
   Use these helpers for every user-facing number. CONVENTIONS.md
   §"Fintech rules" #1 mandates 2-decimal USDC display and
   asymmetric rounding (DOWN for balances, UP for amounts owed).
   The helpers below bake the rule in — never bypass them with
   bare .toFixed() or .toLocaleString() in component code.
   ══════════════════════════════════════════════════════════════ */

const usdFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** `n * 100` in binary floating point can land a hair to either side of
 *  an exact cent — `-2.2 * 100` is `-220.00000000000003` — which a bare
 *  floor or ceil then turns into a whole cent of error (`-$2.21` for a
 *  $2.20 loss). Snap to 6 decimal places first: that is USDC's own
 *  atomic precision, so nothing real is lost, and the representation
 *  noise is. */
const toCents = (n: number): number => Number((n * 100).toFixed(6));

const floorCents = (n: number): number => Math.floor(toCents(n)) / 100;
const ceilCents = (n: number): number => Math.ceil(toCents(n)) / 100;

/**
 * Round a USDC value DOWN to the nearest cent. Returns a number — use
 * this when you need a raw numeric value for an input field's `value`
 * (e.g. "Max" button on a token input).
 *
 *   floorUsdc(12480.5)    → 12480.5
 *   floorUsdc(12480.999)  → 12480.99
 */
export function floorUsdc(value: number): number {
  return floorCents(value);
}

/**
 * Format a USDC balance — what the user HAS.
 * Always 2 decimals, always rounded DOWN. Never inflate displayed holdings.
 * Negatives put the sign OUTSIDE the currency symbol (`-$4.13`, not
 * `$-4.13`) — reachable via PnL, which can be negative.
 *
 *   formatUsdcBalance(12345.0)    → "$12,345.00"
 *   formatUsdcBalance(12345.997)  → "$12,345.99"
 *   formatUsdcBalance(-4.13)      → "-$4.13"
 */
export function formatUsdcBalance(value: number): string {
  const cents = floorCents(value);
  const sign = cents < 0 ? '-' : '';
  return `${sign}$${usdFormatter.format(Math.abs(cents))}`;
}

/**
 * Format a signed USDC change — a gain or a loss, where the direction matters
 * as much as the size. Magnitude is formatted as a balance, so the sign sits
 * outside the `$` rather than inside it, and a gain carries an explicit `+`
 * (the same convention as `formatPercent`'s `sign` option).
 *
 *   formatSignedUsdcBalance(7.36)   → "+$7.36"
 *   formatSignedUsdcBalance(-7.36)  → "-$7.36"
 *   formatSignedUsdcBalance(0)      → "+$0.00"
 *   formatSignedUsdcBalance(-0.004) → "+$0.00"  (see `isUsdcLoss`)
 */
export function formatSignedUsdcBalance(value: number): string {
  const magnitude = formatUsdcBalance(Math.abs(value));
  return isUsdcLoss(value) ? `-${magnitude}` : `+${magnitude}`;
}

/**
 * Whether a signed USDC change reads as a loss once shown to the cent —
 * i.e. `formatSignedUsdcBalance` prints it with a `-`. A sub-cent loss
 * displays as `$0.00`, and "-$0.00" is a loss of nothing, so it counts as
 * no change. Use this, not `value < 0`, for anything styled alongside the
 * formatted number (a red tone next to "+$0.00" would contradict it).
 */
export function isUsdcLoss(value: number): boolean {
  return value < 0 && floorCents(Math.abs(value)) > 0;
}

/**
 * Format a USDC fee or owed-amount estimate — what the user WILL PAY.
 * Always 2 decimals, rounded UP. Never under-quote a cost.
 *
 *   formatUsdcOwed(0.001)  → "$0.01"
 *   formatUsdcOwed(1.234)  → "$1.24"
 */
export function formatUsdcOwed(value: number): string {
  return `$${usdFormatter.format(ceilCents(value))}`;
}

/**
 * Format a USDC value as a plain "1,234.56" with no currency symbol.
 * Used inside concatenations like `${formatUsdcAmount(x)} USDC`. Rounds
 * DOWN like a balance — pair with `formatUsdcOwedAmount` if you need
 * the round-up variant.
 */
export function formatUsdcAmount(value: number): string {
  return usdFormatter.format(floorCents(value));
}

/**
 * Format a USDC fee or owed-amount as a plain "1,234.57" with no
 * currency symbol. Rounds UP like `formatUsdcOwed`. Use inside
 * concatenations like `~$${formatUsdcOwedAmount(fee)}`.
 */
export function formatUsdcOwedAmount(value: number): string {
  return usdFormatter.format(ceilCents(value));
}

/**
 * Format a generic number with N decimals (no currency symbol).
 * Used for vToken counts and other non-USDC values.
 *
 *   formatNumber(10110, 2)    → "10,110.00"
 *   formatNumber(915.4, 1)    → "915.4"
 */
export function formatNumber(value: number, decimals: number = 2): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

const vtokenFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 3,
  maximumFractionDigits: 3,
});

/**
 * Format a vToken amount (e.g. EPIC) as a plain "1,234.567" with no unit.
 * Always 3 decimals — the same precision as `formatVTokenPrice` — and
 * rounded DOWN like a USDC balance, so neither a holding nor an estimated
 * receive is ever overstated. Snaps through 6 decimals first for the same
 * float-noise reason as `toCents`.
 *
 *   formatVTokenAmount(1000)        → "1,000.000"
 *   formatVTokenAmount(926.8767377) → "926.876"
 */
export function formatVTokenAmount(value: number): string {
  return vtokenFormatter.format(Math.floor(Number((value * 1000).toFixed(6))) / 1000);
}

/**
 * Format the vToken price. 3 decimal places.
 *
 *   formatVTokenPrice(1.079) → "1.079"
 */
export function formatVTokenPrice(value: number | null): string {
  if (value === null) return '—';
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  });
}

/**
 * Compact-format a large dollar amount: $13.6M, $1.2K.
 * Use ONLY for headline metrics where exact precision doesn't matter
 * (TVL, total holdings card). NEVER for user balances or transactions
 * — those must use formatUsdcBalance / formatUsdcAmount.
 */
export function formatUsdCompact(value: number): string {
  // Magnitude drives the suffix so negatives get one too — a bare `>=`
  // check would send -1,500 down the un-suffixed path.
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return formatUsdcBalance(value);
}

/**
 * Truncate a Solana address for display: `Crd1abc2...9f2e`. Returns the
 * input unchanged when it's already short. Single source of truth for
 * wallet-pill / destination-wallet display — never hardcode a truncated
 * address as a placeholder (that fabricates a wallet the user doesn't own).
 */
export function truncateAddress(address: string): string {
  return address.length > 14 ? `${address.slice(0, 8)}...${address.slice(-4)}` : address;
}

/**
 * Format a percentage. Default 2 decimals.
 *
 *   formatPercent(14.5)                       → "14.50%"
 *   formatPercent(14.5, { sign: true })       → "+14.50%"
 *   formatPercent(-2.3, { sign: true })       → "-2.30%"
 *   formatPercent(8.234, { decimals: 1 })     → "8.2%"
 */
export function formatPercent(value: number, options: { decimals?: number; sign?: boolean } = {}): string {
  const decimals = options.decimals ?? 2;
  // Sign from the rounded figure, not the raw one: -0.001 at 2 decimals is
  // "0.00%", never "-0.00%".
  const rounded = Number(value.toFixed(decimals)) || 0;
  const prefix = options.sign && rounded > 0 ? '+' : '';
  return `${prefix}${rounded.toFixed(decimals)}%`;
}

export function formatFeePair(n: number) {
  return Number.isInteger(n) ? n.toString() : n.toFixed(2);
  //return `Mint ${fmt(mintPercent)}% · Redeem ${fmt(redeemPercent)}% · Platform ${fmt(platformFeePercent)}%`;
}
