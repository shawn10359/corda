/* ══════════════════════════════════════════════════════════════
   YIELD COMPUTATIONS
   ------------------------------------------------------------
   Pure functions only. No I/O, no fetches, no Date.now() inside
   the math. Callers pass in the time series + a "now" timestamp,
   which keeps the math reproducible in tests and lets callers
   choose what "now" means (request time vs render time).

   Two distinct kinds of return live here — see `docs/PNL_AND_RETURNS.md`
   for the full picture (including the indexer-side computation that
   isn't in this file):

     • Vault-level, price-only. "What has this vault's price done?"
       computeItdReturn(priceSeries) / computeLaunchReturn(priceSeries,
       period, now) — no investor, no cash flows, just the price line.

     • Investor return — per-wallet, depends on each deposit's
       cost basis and age, plus settled redemptions consumed FIFO
       against the deposits. "What has *this investor* made on
       *their* deposits?"
       computeInvestorYield(deposits, redemptions, currentPrice, now)

   Both surface an "insufficient history" flag so the UI can show
   "Based on N days of data" rather than confidently render a
   number derived from 3 minutes of simulator data.

   The math is the math; the dev simulator just doesn't have weeks
   of price history yet, so numbers will look wild locally. See
   `INTEGRATION_PLAN.md` open-question on TVL / target yield data sources.
   ══════════════════════════════════════════════════════════════ */

const MS_PER_DAY = 86_400_000;

export interface PricePoint {
  /** Unix epoch milliseconds. */
  timestamp: number;
  /** Price in UI dollars per vToken (e.g. 1.018 for $1.018). */
  price: number;
}

export interface AnnualisedYield {
  /** Percentage form (e.g. 8.23 for 8.23%). 0 when `insufficient`. */
  value: number;
  /** How many days of actual data we had to work with. */
  basedOnDays: number;
  /** True when `basedOnDays < windowDays` — the UI should show
   *  a "based on N days" caveat or hide the delta. */
  insufficient: boolean;
}

export interface DepositInput {
  /** Stable id for the deposit (`deposit_event.id` works). */
  id: string;
  /** USDC deposited (UI units, e.g. 1000 for $1,000). */
  stablecoinAmount: number;
  /** vTokens received at settlement (UI units, e.g. 980.39). */
  vtokensReceived: number;
  /** Unix epoch ms when the deposit settled on chain. */
  settledAtMs: number;
}

/** Settled redemption fed into yield computation. FIFO-consumed
 *  against deposits in `settledAtMs` order. */
export interface RedemptionInput {
  /** Stable id (`redemption_event.id` works). */
  id: string;
  /** vTokens actually burned at settlement, UI units. */
  vtokensBurned: number;
  /** USDC actually paid to the investor at settlement, UI units. */
  stablecoinPaid: number;
  /** Unix epoch ms when the redemption settled on chain. */
  settledAtMs: number;
}

export interface DepositPosition extends DepositInput {
  /** Implied NAV per vToken at settlement = stablecoinAmount / vtokensReceived.
   *  Note this implicitly absorbs the entry fee — depositing $1000
   *  with a 2% fee and a $1.00 NAV mints 980 vTokens, so the
   *  "implied basis NAV" is 1.0204; that's the right number for
   *  computing this investor's return because their *cost* was
   *  $1000 for 980 vTokens. */
  navAtSettle: number;
  /** vTokens still held against this deposit after FIFO-consuming
   *  subsequent redemptions. Distinct from `vtokensReceived`. */
  vtokensRemaining: number;
  /** USDC realized via redemptions that consumed this position's
   *  vTokens. The realized proceeds attributable to this deposit. */
  redeemedUsdc: number;
  /** vtokensRemaining × currentPrice, in USDC. The *unrealized*
   *  portion of this position's current value. */
  currentValue: number;
  /** Total return %: (currentValue + redeemedUsdc − stablecoinAmount) /
   *  stablecoinAmount × 100. Includes realized + unrealized P&L. */
  returnPercent: number;
  /** Days since settlement; capped at 0 for forward-dated edge cases. */
  ageDays: number;
  /** Annualised return as %. Undefined when ageDays < ~0.1
   *  (annualising a fresh deposit explodes the number). */
  annualisedReturnPercent: number | undefined;
}

export interface InvestorYield {
  /** Settled deposits enriched with per-deposit return. */
  positions: DepositPosition[];
  /** Σ stablecoinAmount across all positions, UI USDC. */
  totalCostBasis: number;
  /** Σ currentValue (unrealized portion only), UI USDC. */
  totalCurrentValue: number;
  /** Σ redeemedUsdc across all positions, UI USDC. Cash already
   *  returned to the investor's wallet. */
  totalRedeemedUsdc: number;
  /** (totalCurrentValue + totalRedeemedUsdc) − totalCostBasis. */
  totalYieldUsd: number;
  /** totalYieldUsd / totalCostBasis × 100 — a simple net-dollar return across the whole
   *  portfolio. Ignores when each dollar moved, so it is neither time-weighted nor a true
   *  money-weighted return (IRR). */
  totalReturnPercent: number;
  /** Basis-weighted annualised return %. Insufficient when no
   *  position is old enough to annualise safely. */
  annualisedReturn: AnnualisedYield;
}

/* ──────────────────────────────────────────────────────────────
   Inception-to-date return
   ────────────────────────────────────────────────────────────── */

export interface ItdReturn {
  /** Percentage form (e.g. 8.23 for +8.23%). 0 when `insufficient`. */
  value: number;
  /** True when fewer than 2 price observations exist. */
  insufficient: boolean;
}

/**
 * Cumulative return from the very first price observation to the most
 * recent one: (latest_price / inception_price − 1) × 100.
 *
 * Series must be ordered chronologically (oldest → newest).
 */
export function computeItdReturn(series: readonly PricePoint[]): ItdReturn {
  if (series.length < 2) {
    return { value: 0, insufficient: true };
  }
  const inception = series[0];
  const latest = series[series.length - 1];
  if (inception.price <= 0) {
    return { value: 0, insufficient: true };
  }
  return { value: (latest.price / inception.price - 1) * 100, insufficient: false };
}

/* ──────────────────────────────────────────────────────────────
   Returns since launch (hero figure + 7D / 30D / YTD table)
   ------------------------------------------------------------
   Every figure counts from the public launch: price updates before
   LAUNCH_MS are ignored (PROT-4093). A figure is `null` ("N/A" in the
   UI) until there is a price update on or before its start date and a
   later one to measure to.
   ────────────────────────────────────────────────────────────── */

/** Public launch, 16 Nov 2026 00:00 UTC. */
export const LAUNCH_MS = Date.UTC(2026, 10, 16);

/** A cumulative (non-annualised) return and the two price updates it was
 *  measured between, so the UI can say "From … through …". */
export interface PeriodReturn {
  /** Percentage form (e.g. 8.23 for +8.23%). */
  value: number;
  /** Timestamp (ms) of the price update the return starts from. */
  fromMs: number;
  /** Timestamp (ms) of the price update the return runs through. */
  throughMs: number;
}

export type LaunchPeriod = 'launch' | '7d' | '30d' | 'ytd';

const startOfUtcDay = (ms: number) => Math.floor(ms / MS_PER_DAY) * MS_PER_DAY;

/** Where a period starts, as a UTC date. `now` is the request time. */
function periodStartMs(period: LaunchPeriod, nowMs: number): number {
  switch (period) {
    case 'launch':
      return LAUNCH_MS;
    case '7d':
      return startOfUtcDay(nowMs) - 7 * MS_PER_DAY;
    case '30d':
      return startOfUtcDay(nowMs) - 30 * MS_PER_DAY;
    case 'ytd': {
      // Launch is in 2026, so this year's 1 Jan only counts from 2027.
      const jan1 = Date.UTC(new Date(nowMs).getUTCFullYear(), 0, 1);
      return Math.max(jan1, LAUNCH_MS);
    }
  }
}

/**
 * Cumulative return for `period`, from the last price update on or before
 * the period's start date (price updates before launch are ignored) to the
 * newest price update. `null` when there is no such starting update, or
 * nothing later to measure to. Series order does not matter.
 *
 * "launch" starts from the first update on or after the launch date, so
 * it needs only the launch-day update; the table periods need one on or
 * before their start date, so 7 days first has a figure on 23 Nov 2026
 * and 30 days on 16 Dec 2026.
 */
export function computeLaunchReturn(series: readonly PricePoint[], period: LaunchPeriod, nowMs: number): PeriodReturn | null {
  const sorted = series.filter((p) => p.timestamp >= LAUNCH_MS && p.price > 0).sort((a, b) => a.timestamp - b.timestamp);
  const newest = sorted[sorted.length - 1];
  if (!newest) return null;

  const startDayEndMs = startOfUtcDay(periodStartMs(period, nowMs)) + MS_PER_DAY;
  const from = period === 'launch' ? sorted[0] : sorted.filter((p) => p.timestamp < startDayEndMs).at(-1);
  if (!from || from.timestamp >= newest.timestamp) return null;

  return {
    value: (newest.price / from.price - 1) * 100,
    fromMs: from.timestamp,
    throughMs: newest.timestamp,
  };
}

/* ──────────────────────────────────────────────────────────────
   Per-investor returns
   ────────────────────────────────────────────────────────────── */

/** Consume settled redemptions FIFO against settled deposits, returning
 *  one mutable working row per deposit with `vtokensRemaining` and
 *  `redeemedUsdc` filled in. Deposits are processed in settle-time order
 *  (oldest first); each redemption draws from the oldest still-held lot
 *  before moving on. USDC proceeds are apportioned pro-rata to the
 *  burned vTokens contributed by each lot. */
function applyRedemptionsFifo(
  deposits: readonly DepositInput[],
  redemptions: readonly RedemptionInput[]
): { id: string; vtokensRemaining: number; redeemedUsdc: number }[] {
  const lots = deposits
    .slice()
    .sort((a, b) => a.settledAtMs - b.settledAtMs)
    .map((d) => ({
      id: d.id,
      vtokensRemaining: d.vtokensReceived,
      redeemedUsdc: 0,
    }));
  const sortedRedemptions = redemptions.slice().sort((a, b) => a.settledAtMs - b.settledAtMs);

  let cursor = 0;
  for (const r of sortedRedemptions) {
    if (r.vtokensBurned <= 0) continue;
    let toConsume = r.vtokensBurned;
    while (toConsume > 0 && cursor < lots.length) {
      const lot = lots[cursor];
      if (lot.vtokensRemaining <= 0) {
        cursor += 1;
        continue;
      }
      const drawn = Math.min(toConsume, lot.vtokensRemaining);
      lot.vtokensRemaining -= drawn;
      // Pro-rata the redemption's actual USDC proceeds across the
      // lots that contributed vTokens. Guards against /0 if the
      // indexer ever emits a redemption with `vtokensBurned === 0`.
      const share = r.vtokensBurned > 0 ? drawn / r.vtokensBurned : 0;
      lot.redeemedUsdc += r.stablecoinPaid * share;
      toConsume -= drawn;
      if (lot.vtokensRemaining <= 0) cursor += 1;
    }
    // Over-redemption (toConsume > 0 here) shouldn't happen in
    // normal operation — the chain prevents redeeming vTokens you
    // don't hold. Silently dropping the excess keeps the math
    // monotonic; the discrepancy will be obvious in dev logs.
  }

  return lots;
}

export function computeDepositPositions(
  deposits: readonly DepositInput[],
  redemptions: readonly RedemptionInput[],
  currentPrice: number,
  nowMs: number
): DepositPosition[] {
  const consumed = applyRedemptionsFifo(deposits, redemptions);
  const byId = new Map(consumed.map((c) => [c.id, c]));
  return deposits.map((d) => {
    const navAtSettle = d.vtokensReceived > 0 ? d.stablecoinAmount / d.vtokensReceived : 0;
    const draw = byId.get(d.id) ?? {
      vtokensRemaining: d.vtokensReceived,
      redeemedUsdc: 0,
    };
    const currentValue = draw.vtokensRemaining * currentPrice;
    // Total return includes realized USDC + remaining position value
    // vs. the original USDC put in. A fully-closed position with no
    // gain/loss reports 0%; a 5% gainer that's fully redeemed reports
    // +5%, not 0%.
    const returnPercent = d.stablecoinAmount > 0 ? ((currentValue + draw.redeemedUsdc - d.stablecoinAmount) / d.stablecoinAmount) * 100 : 0;
    const ageDays = Math.max(0, (nowMs - d.settledAtMs) / MS_PER_DAY);
    // Annualising < ~2.4 hours of return turns +0.5% into wild
    // numbers (e.g. +500,000% APR). Skip the annualisation for
    // anything that fresh; UI surfaces the raw % instead.
    const annualisedReturnPercent = ageDays >= 0.1 && d.stablecoinAmount > 0 ? (Math.pow(1 + returnPercent / 100, 365 / ageDays) - 1) * 100 : undefined;
    return {
      ...d,
      navAtSettle,
      vtokensRemaining: draw.vtokensRemaining,
      redeemedUsdc: draw.redeemedUsdc,
      currentValue,
      returnPercent,
      ageDays,
      annualisedReturnPercent,
    };
  });
}

export function computeInvestorYield(
  deposits: readonly DepositInput[],
  redemptions: readonly RedemptionInput[],
  currentPrice: number,
  nowMs: number
): InvestorYield {
  const positions = computeDepositPositions(deposits, redemptions, currentPrice, nowMs);
  const totalCostBasis = positions.reduce((s, p) => s + p.stablecoinAmount, 0);
  const totalCurrentValue = positions.reduce((s, p) => s + p.currentValue, 0);
  const totalRedeemedUsdc = positions.reduce((s, p) => s + p.redeemedUsdc, 0);
  const totalYieldUsd = totalCurrentValue + totalRedeemedUsdc - totalCostBasis;
  const totalReturnPercent = totalCostBasis > 0 ? (totalYieldUsd / totalCostBasis) * 100 : 0;

  // Basis-weighted annualised return. Only positions old enough to
  // annualise safely contribute; we mark `insufficient` if none qualify
  // OR if the qualifying positions' combined basis is less than half
  // of the total (i.e. most of the portfolio is too fresh).
  let weightedAnnualised = 0;
  let qualifyingBasis = 0;
  for (const p of positions) {
    if (p.annualisedReturnPercent === undefined) continue;
    weightedAnnualised += p.annualisedReturnPercent * p.stablecoinAmount;
    qualifyingBasis += p.stablecoinAmount;
  }
  const annualisedValue = qualifyingBasis > 0 ? weightedAnnualised / qualifyingBasis : 0;
  // basedOnDays = basis-weighted average age of the qualifying positions,
  // so the UI can disclose "based on X days of data".
  let basedOnDays = 0;
  if (qualifyingBasis > 0) {
    for (const p of positions) {
      if (p.annualisedReturnPercent === undefined) continue;
      basedOnDays += p.ageDays * p.stablecoinAmount;
    }
    basedOnDays /= qualifyingBasis;
  }
  const annualisedReturn: AnnualisedYield = {
    value: annualisedValue,
    basedOnDays,
    insufficient: qualifyingBasis === 0 || qualifyingBasis < totalCostBasis * 0.5,
  };

  return {
    positions,
    totalCostBasis,
    totalCurrentValue,
    totalRedeemedUsdc,
    totalYieldUsd,
    totalReturnPercent,
    annualisedReturn,
  };
}

/* ──────────────────────────────────────────────────────────────
   Portfolio value over time (Phase 2 chart line)
   ────────────────────────────────────────────────────────────── */

export interface CashflowEvent {
  /** Unix epoch ms. */
  timestamp: number;
  /** Positive for deposits, negative for redemptions, in UI vTokens. */
  vtokenDelta: number;
}

export interface PortfolioValuePoint {
  timestamp: number;
  /** vTokens held immediately after this event. */
  vtokenBalance: number;
  /** Current vToken price at this timestamp. */
  price: number;
  /** vtokenBalance × price, UI USDC. */
  valueUsd: number;
}

/**
 * Build a portfolio-value-over-time series by walking the (chronologically
 * sorted) cashflow events and pricing each balance at the price-series
 * observation closest to (but not after) the event time.
 *
 * This is the line the chart should draw to actually reflect "what was
 * this investor's portfolio worth on each day" — distinct from the
 * cumulative-net-deposit step function already produced by computePortfolio.
 */
export function computePortfolioValueSeries(cashflows: readonly CashflowEvent[], prices: readonly PricePoint[]): PortfolioValuePoint[] {
  if (cashflows.length === 0 || prices.length === 0) return [];
  const sortedFlows = [...cashflows].sort((a, b) => a.timestamp - b.timestamp);
  const sortedPrices = [...prices].sort((a, b) => a.timestamp - b.timestamp);

  // Merge cashflow + price observations into one chronological stream
  // so the line gets one point per price tick (not just at deposits).
  // Without this the chart between two deposits is a single straight
  // segment — useless for showing the curve.
  type Event = { kind: 'flow'; ts: number; vtokenDelta: number } | { kind: 'price'; ts: number; price: number };
  const events: Event[] = [];
  for (const f of sortedFlows) {
    events.push({ kind: 'flow', ts: f.timestamp, vtokenDelta: f.vtokenDelta });
  }
  for (const p of sortedPrices) {
    events.push({ kind: 'price', ts: p.timestamp, price: p.price });
  }
  events.sort((a, b) => a.ts - b.ts);

  const points: PortfolioValuePoint[] = [];
  let balance = 0;
  let lastPrice = sortedPrices[0].price;
  const firstFlowTs = sortedFlows[0].timestamp;
  for (const e of events) {
    if (e.kind === 'flow') {
      balance += e.vtokenDelta;
      // Re-look up price-at-flow in case the price stream skipped over
      // the flow timestamp; priceAt handles before-first-price.
      lastPrice = priceAt(sortedPrices, e.ts);
      points.push({
        timestamp: e.ts,
        vtokenBalance: balance,
        price: lastPrice,
        valueUsd: balance * lastPrice,
      });
    } else {
      lastPrice = e.price;
      // Don't emit price-only points before the investor's first
      // deposit (balance == 0 across the entire pre-deposit history
      // would otherwise flatten the leading edge of the chart).
      if (e.ts < firstFlowTs) continue;
      points.push({
        timestamp: e.ts,
        vtokenBalance: balance,
        price: lastPrice,
        valueUsd: balance * lastPrice,
      });
    }
  }
  return points;
}

/** Latest price observation at-or-before the target timestamp. Linear
 *  scan; fine for the < ~500 observations we'll ever pass through. */
export function priceAt(sortedPrices: readonly PricePoint[], t: number): number {
  let prev = sortedPrices[0].price;
  for (const p of sortedPrices) {
    if (p.timestamp > t) break;
    prev = p.price;
  }
  return prev;
}
