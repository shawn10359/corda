/* ══════════════════════════════════════════════════════════════
   SHARED TYPES
   ══════════════════════════════════════════════════════════════ */

export type WalletName = 'Phantom' | 'Solflare' | 'Ledger' | 'Backpack';

export interface Wallet {
  name: WalletName;
  icon: string;
  tag?: string;
}

export interface WalletInfo {
  address: string;
  wallet: WalletName;
}

export type WalletStatus = 'disconnected' | 'connecting' | 'connected' | 'error';
export type KycStatus = 'none' | 'pending' | 'approved' | 'rejected';
export type TxStatus = 'idle' | 'signing' | 'success' | 'failed';

export interface VaultInfo {
  name: string;
  description: string;
  /** On-chain vault PDA (base58). Empty string when the chain isn't
   *  reachable so the mock view still renders. */
  address: string;
  /** null when the oracle feed is unreadable; never substitute a stand-in. */
  vtokenPrice: number | null;
  /** USDC/USD oracle price used to estimate EPIC/USDC conversions. */
  usdcUsdPrice: number | null;
  targetYield: number;
  yieldMethodology: string;
  minDeposit: number;
  lockDate: string;
  /** When false, redemptions are blocked until lockDate. */
  isRedeemable: boolean;
  tvl: number;
  status: 'Active' | 'Paused' | 'Closed';
  /** Unit labels shown beside amounts: each mint's on-chain Metaplex symbol,
   *  falling back to these values when the mint has no metadata account. */
  vtokenName: string;
  stablecoinName: string;
  network: string;
  /* /** Entry fee (deposit) as a percentage (e.g. 2.0 = 2%, derived from `entry_fee_bps / 100`). */
  feePercent: number;
  /** Exit fee (redemption) as a percentage (e.g. 2.0 = 2%, derived from `exit_fee_bps / 100`). */
  exitFeePercent: number;
  //aboutText: string;
  docsUrl: string;
  redemptionMode: string;
  settlementTime: string;
  mintPercent: number;
  redeemPercent: number;
  platformFeePercent: number;
}

export interface Transaction {
  id: string;
  type: 'deposit' | 'withdrawal';
  amount: number;
  vtokens: number;
  txHash: string;
  timestamp: string;
  status: 'confirmed' | 'pending' | 'processing' | 'failed';
  /** base58 investor pubkey from the indexer DTO — used by the
   *  vault page to filter the vault-wide feed to the connected
   *  wallet only. Optional for backwards-compat with mocks. */
  investor?: string;
}

export interface LeaderboardEntry {
  rank: number;
  address: string;
  deposited: number;
  points: number;
}

export interface VaultDetail {
  title: string;
  description: string;
  meta?: string;
}

export interface UserPosition {
  valueUsd: number;
  vtokens: number;
  pnlUsd: number;
  pnlPercent: number;
}

export interface SecurityPartner {
  role: string;
  name: string;
  logo: string;
}

export interface VaultDocument {
  name: string;
  format: string;
  updatedOn: string;
}

export interface VaultCycle {
  epoch: number;
  startDate: string;
  endDate: string;
  status: 'Running' | 'Finished';
  yieldPercent: number | null;
  tvl: number;
}

export interface ChartDataPoint {
  date: string;
  yieldPercent: number;
  tvl: number;
  price: number;
}

export interface PortfolioMetrics {
  /** Current portfolio value (USD). null when the NAV is unavailable. */
  totalValue: number | null;
  /** Cost basis (USD) — kept for back-compat; not surfaced in default Portfolio. */
  costBasis: number;
  /** Yield earned to date (USD). null when the NAV is unavailable. */
  yieldEarned: number | null;
  /** Average yield % across the portfolio. null when the NAV is unavailable. */
  avgYield: number | null;
  /** Total ever deposited (USD). */
  totalDeposited: number;
  /** Idle USDC available to deposit (USD). */
  availableToDeposit: number;
  /** Active in-flight redemption value (USD). */
  activeRedemptions: number;
}

export interface PortfolioChartPoint {
  date: string;
  yield: number;
  deposit: number;
  /** Total portfolio worth in UI USDC at this timestamp. Optional
   *  because the cumulative-deposit fallback path doesn't compute it;
   *  populated when we have a real value-over-time series from
   *  `computePortfolioValueSeries`. */
  value?: number;
}

export interface PortfolioTransaction {
  id: string;
  /** Signature of the investor's own deposit or redemption request, when
   *  supplied by the indexer. Never replaced by a later settlement step. */
  txHash?: string;
  /** Signature of a redemption's settlement (the USDC payout). Unset while
   *  pending, and for deposits, whose settlement is internal. */
  settledTxHash?: string;
  type: 'deposit' | 'redeem';
  amount: number;
  /** Human-readable display text, e.g. "Just now", "06/02/2026 19:12" */
  date: string;
  /** ISO 8601 timestamp used for sorting */
  timestamp: string;
  status: 'completed' | 'processing';
  vault?: string;
  vtokenAmount?: number;
  vtokenPrice?: number;
  navRate?: number;
  requestedDate?: string;
  settledDate?: string;
  fees?: number;
}
