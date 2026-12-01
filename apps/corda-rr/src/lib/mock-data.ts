import type { Wallet, WalletInfo, VaultInfo, Transaction, PortfolioMetrics, PortfolioChartPoint, PortfolioTransaction } from '@/lib/types';
import { currentScenarios, type SubmitDepositScenario, type SubmitRedemptionScenario, type ConnectWalletScenario } from '@/lib/scenarios';
import type { DepositDocumentAcknowledgement } from '@/lib/chain/vault-writes';
import type { EntitySignature } from '@/lib/signatory';
import { cutoffIntervalMinutes, NAV_CUTOFF_LABEL } from '@/lib/cutoff';

/* ══════════════════════════════════════════════════════════════
   MOCK DATA & FUNCTIONS
   ------------------------------------------------------------
   What remains here is (a) static vault marketing/metadata copy
   still surfaced in the UI (VAULT, VAULT_DETAILS_STATIC,
   SECURITY_PARTNERS, MOCK_DOCUMENTS, INVESTOR_ELIGIBILITY_*),
   (b) the wallet-adapter placeholder list, and (c) mock backends
   + Storybook/test fixtures (MOCK_TRANSACTIONS, MOCK_PORTFOLIO*).

   The fabricated LIVE data that used to leak into real user views
   (TVL / target yield / positions / activity / charts / balances / a fake
   connected-wallet address) was removed in PROT-2448 — routes now
   render real values or honest empty states. Do NOT reintroduce a
   numeric mock as a render-time fallback.
   ══════════════════════════════════════════════════════════════ */

/** Dev-only mock submit paths price their output with this; nothing live reads it. */
const MOCK_VTOKEN_PRICE = 1.079;

// TODO: Replace with real vault data fetched from chain or API.
export const VAULT: VaultInfo = {
  name: 'EPIC Yield Vault',
  description: 'Institutional-grade RWA yield vaults, fully composable and integrated into Solana DeFi.',
  address: '',
  vtokenPrice: null,
  usdcUsdPrice: null,
  targetYield: 10,
  yieldMethodology:
    'The performance data presented reflects past results and does not guarantee future outcomes. Current performance may be lower or higher than the quoted figures. Investment returns and principal values fluctuate, so an investor’s units, when redeemed, may be worth more or less than their original cost.',
  minDeposit: 1000,
  lockDate: 'Q3 2026',
  isRedeemable: false,
  tvl: 13_600_000,
  status: 'Active',
  vtokenName: 'EPIC',
  stablecoinName: 'USDC',
  network: 'Solana',
  feePercent: 0,
  exitFeePercent: 0.4,

  //aboutText://"The EPIC Yield Vault uses ",
  docsUrl: '#',
  redemptionMode: 'NAV-based redemption',
  settlementTime: '1-3 business days',
  mintPercent: 0,
  redeemPercent: 0.4,
  platformFeePercent: 0.5,
};

// TODO: Replace with real wallets from wallet adapter.
export const WALLETS: Wallet[] = [
  { name: 'Phantom', icon: '/icons/wallet-phantom.svg' },
  { name: 'Solflare', icon: '/icons/wallet-solflare.svg' },
  { name: 'Ledger', icon: '/icons/wallet-metamask.svg', tag: 'Hardware' },
  { name: 'Backpack', icon: '/icons/wallet-brave.svg' },
];

/* ──────────────────────────────────────────────────────────────
   MOCK BACKENDS — replace per route
   ----------------------------------------------------------------
   Each function below is invoked from exactly one API route or
   provider. To swap in real infrastructure, replace the function
   body — the call site contracts stay the same.

     connectWallet      → src/components/providers/WalletProvider.tsx
   ────────────────────────────────────────────────────────────── */

// TODO: Replace with real Solana wallet adapter `wallet.connect()`.
export function connectWallet(wallet: Wallet, scenario: ConnectWalletScenario = currentScenarios.connectWallet): Promise<WalletInfo> {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      if (scenario === 'rejected') {
        reject(new Error('Connection rejected by wallet'));
        return;
      }
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz123456789';
      const hexChars = '0123456789abcdef';
      const prefix = 'Crd' + Array.from({ length: 5 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
      const suffix = Array.from({ length: 4 }, () => hexChars[Math.floor(Math.random() * hexChars.length)]).join('');
      resolve({ address: `${prefix}...${suffix}`, wallet: wallet.name });
    }, 1000);
  });
}

// TODO: Replace with real on-chain deposit transaction. Forward
// `opts.idempotencyKey` as the `Idempotency-Key` header so retries can't
// double-charge the user (CONVENTIONS rule #3).
export async function submitDeposit(
  amount: number,
  opts?: {
    scenario?: SubmitDepositScenario;
    idempotencyKey?: string;
    documentAcknowledgements?: readonly DepositDocumentAcknowledgement[];
    typedName?: string;
    entity?: EntitySignature;
  }
): Promise<{ txHash: string; vtokens: number }> {
  // Real on-chain path when a wallet is connected + chain configured.
  // `realSubmitDeposit` returns null when not wired up (→ mock) and
  // THROWS on a configured failure (screening denied / user reject /
  // tx error) — that must surface, so it is intentionally not caught.
  // The dynamic import keeps @solana/web3.js out of the main bundle.
  let mod: typeof import('@/lib/chain/vault-writes') | null = null;
  try {
    mod = await import('@/lib/chain/vault-writes');
  } catch {
    mod = null;
  }
  if (mod) {
    const real = await mod.realSubmitDeposit(amount, opts?.idempotencyKey, opts?.documentAcknowledgements, opts?.typedName, opts?.entity);
    if (real) return real;
  }
  // Dead-code-eliminated from every built image: a deposit that never reached the chain
  // must fail, not resolve with a fabricated hash.
  if (!import.meta.env.DEV) {
    throw new Error('Deposit unavailable: could not build an on-chain transaction.');
  }
  return mockSubmitDeposit(amount, opts);
}

function mockSubmitDeposit(
  amount: number,
  opts?: {
    scenario?: SubmitDepositScenario;
    idempotencyKey?: string;
  }
): Promise<{ txHash: string; vtokens: number }> {
  const scenario = opts?.scenario ?? currentScenarios.submitDeposit;
  const delay = scenario === 'slow' ? 6000 : 2000;
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      if (scenario === 'fail') {
        reject(new Error('Transaction failed: insufficient funds or network error'));
        return;
      }
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz123456789';
      const txHash = '5' + Array.from({ length: 43 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
      resolve({ txHash, vtokens: amount / MOCK_VTOKEN_PRICE });
    }, delay);
  });
}

// TODO: Replace with real redemption submission via contract. Same
// idempotency-key requirement as `submitDeposit` (CONVENTIONS rule #3).
export async function submitRedemption(
  amount: number,
  method: 'instant' | 'standard',
  opts?: {
    scenario?: SubmitRedemptionScenario;
    idempotencyKey?: string;
    redemptionWordingVersion?: string;
  }
): Promise<{ txHash: string; usdc: number; requestedAt: string }> {
  let mod: typeof import('@/lib/chain/vault-writes') | null = null;
  try {
    mod = await import('@/lib/chain/vault-writes');
  } catch {
    mod = null;
  }
  if (mod) {
    const real = await mod.realSubmitRedemption(amount, method, opts?.idempotencyKey, opts?.redemptionWordingVersion);
    if (real) return real;
  }
  if (!import.meta.env.DEV) {
    throw new Error('Redemption unavailable: could not build an on-chain transaction.');
  }
  return mockSubmitRedemption(amount, method, opts);
}

function mockSubmitRedemption(
  amount: number,
  method: 'instant' | 'standard',
  opts?: {
    scenario?: SubmitRedemptionScenario;
    idempotencyKey?: string;
  }
): Promise<{ txHash: string; usdc: number; requestedAt: string }> {
  const scenario = opts?.scenario ?? currentScenarios.submitRedemption;
  const delay = scenario === 'slow' ? 6000 : 2000;
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      if (scenario === 'fail') {
        reject(new Error('Redemption request could not be processed'));
        return;
      }
      const hexChars = '0123456789abcdef';
      const segment = Array.from({ length: 4 }, () => hexChars[Math.floor(Math.random() * hexChars.length)]).join('');
      const fees = estimateRedemptionFees(amount, method) ?? 0;
      const usdc = Math.max(amount * MOCK_VTOKEN_PRICE - fees, 0);
      resolve({
        txHash: `0xt4314${segment}19dr`,
        usdc,
        requestedAt: new Date().toLocaleString('en-US', {
          month: 'long',
          day: 'numeric',
          year: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          hour12: false,
        }),
      });
    }, delay);
  });
}

/**
 * Estimate redemption fees in USDC.
 *
 * - `amount` is a vToken count.
 * - When `opts.exitFeePercent` and `opts.vtokenPrice` are supplied (i.e.
 *   the caller has the live `vault` context), we compute the real
 *   percentage-based fee: `amountVtokens × NAV × exitFeePercent / 100`.
 *   This matches the on-chain `exit_fee_bps` that the program charges
 *   at settlement.
 * - null when the live NAV or exit fee is unavailable, so callers render an
 *   unknown fee rather than a made-up one.
 */
export function estimateRedemptionFees(
  amount: number,
  method: 'instant' | 'standard',
  opts?: { exitFeePercent?: number; vtokenPrice?: number | null }
): number | null {
  const exitFeePercent = opts?.exitFeePercent;
  const vtokenPrice = opts?.vtokenPrice;
  void method;
  if (exitFeePercent !== undefined && vtokenPrice !== undefined && vtokenPrice !== null && Number.isFinite(exitFeePercent) && Number.isFinite(vtokenPrice)) {
    const grossStablecoin = amount * vtokenPrice;
    return (grossStablecoin * exitFeePercent) / 100;
  }
  return null;
}

// TODO: Replace with real transaction history from indexer/API.
export const MOCK_TRANSACTIONS: Transaction[] = [
  { id: 'tx_001', type: 'deposit', amount: 5000, vtokens: 4634.85, txHash: '5Kf7z...abc123', timestamp: '2026-04-08T14:32:00Z', status: 'confirmed' },
  { id: 'tx_002', type: 'deposit', amount: 2500, vtokens: 2317.42, txHash: '3Nm2y...def456', timestamp: '2026-04-05T09:15:00Z', status: 'confirmed' },
  { id: 'tx_003', type: 'deposit', amount: 1000, vtokens: 926.78, txHash: '8Qp9x...ghi789', timestamp: '2026-04-01T18:47:00Z', status: 'confirmed' },
  { id: 'tx_004', type: 'withdrawal', amount: 750, vtokens: 695.09, txHash: '4Jm3r...jkl012', timestamp: '2026-03-28T11:20:00Z', status: 'confirmed' },
  { id: 'tx_005', type: 'deposit', amount: 3200, vtokens: 2966.64, txHash: '7Hn5t...mno345', timestamp: '2026-03-25T08:55:00Z', status: 'confirmed' },
  { id: 'tx_006', type: 'deposit', amount: 1500, vtokens: 1390.18, txHash: '2Rw8p...pqr678', timestamp: '2026-03-20T16:42:00Z', status: 'confirmed' },
  { id: 'tx_007', type: 'withdrawal', amount: 500, vtokens: 463.39, txHash: '9Xs2k...stu901', timestamp: '2026-03-18T13:10:00Z', status: 'confirmed' },
  { id: 'tx_008', type: 'deposit', amount: 10000, vtokens: 9268.77, txHash: '6Yt4m...vwx234', timestamp: '2026-03-15T10:30:00Z', status: 'confirmed' },
  { id: 'tx_009', type: 'deposit', amount: 800, vtokens: 741.52, txHash: '1Zu6n...yza567', timestamp: '2026-03-12T19:05:00Z', status: 'confirmed' },
  { id: 'tx_010', type: 'withdrawal', amount: 2000, vtokens: 1853.57, txHash: '3Av8q...bcd890', timestamp: '2026-03-10T07:45:00Z', status: 'confirmed' },
  { id: 'tx_011', type: 'deposit', amount: 4500, vtokens: 4170.53, txHash: '8Bw1r...efg123', timestamp: '2026-03-07T14:20:00Z', status: 'confirmed' },
  { id: 'tx_012', type: 'deposit', amount: 600, vtokens: 556.07, txHash: '5Cx3s...hij456', timestamp: '2026-03-04T09:38:00Z', status: 'confirmed' },
];

/** Static "marketing copy" rows for the Vault Details card. The
 *  `Fees`, `Minimum`, and `Blockchain availability` rows are
 *  appended at render time from the live `vault` context — see
 *  `VaultDetails.tsx`. Copy per Fenwick's walkthrough-video
 *  comments (PROT-4016).
 *
 *  TODO: Replace these placeholders with real vault metadata from
 *  API or CMS. */
const cutoffInterval = cutoffIntervalMinutes();

export const VAULT_DETAILS_STATIC = [
  {
    title: 'Strategy',
    description:
      'Stablecoin deposits buy a note linked to a continuously issued ladder of five-year autocallables on a volatility-targeted US large-cap equity index.',
  },
  { title: 'Issuer', description: 'R3 SPC, Segregated Portfolio 1' },
  { title: 'Index sponsor', description: 'MerQube, Inc.' },
  {
    title: 'Subscription schedule',
    description:
      cutoffInterval === null ? `T+1 (T+2 after the ${NAV_CUTOFF_LABEL} cut-off)` : `Settled in batches, with a cut-off every ${cutoffInterval} minutes`,
  },
  { title: 'Redemption schedule', description: 'Daily requests, settled T+2. T+3 for redemptions of $500M+' },
  { title: 'Price updates', description: 'Every business day' },
];

/** Shown above the eligibility requirements (PROT-4016: Reg S offering). */
export const INVESTOR_ELIGIBILITY_US_RESTRICTION = 'These Notes are not available in the United States or to US persons.';

export const INVESTOR_ELIGIBILITY_REQUIREMENTS = [
  {
    num: 1,
    title: 'Jurisdiction Verification',
    body: 'Your jurisdiction is established from your declared country of residence or incorporation together with your detected location; where these differ, the more restrictive treatment applies. The Notes are not available in all jurisdictions, and access from certain jurisdictions is not permitted. Jurisdictions not expressly covered by the offering are excluded.',
  },
  {
    num: 2,
    title: 'Investor Classification',
    body: 'The Notes are offered only to investors who qualify under an exemption available in their jurisdiction – such as professional, institutional, qualified, accredited, sophisticated, or high-net-worth investors as defined by applicable local law. In some jurisdictions, a minimum subscription or minimum denomination (for example CHF 100,000, €100,000 or S$200,000, depending on the jurisdiction) may provide an alternative basis. In others, no alternative exists and only specified categories of investor may participate. You must select the specific category you qualify under and may be required to provide supporting evidence before your subscription is accepted.',
  },
  {
    num: 3,
    title: 'Legal Capacity and Representations',
    body: 'You confirm that you are of legal age and have full legal capacity to enter into a binding agreement, and that your participation complies with all laws and regulations applicable to you. Before subscribing you will be required to confirm a set of jurisdiction-specific representations individually; each must be accepted for your subscription to proceed.',
  },
  {
    num: 4,
    title: 'Risk and Regulatory Acknowledgement',
    body: 'The Notes are offered in reliance on exemptions from prospectus and registration requirements. No regulatory authority has approved or reviewed the offering documents, and you will not benefit from protections available to retail investors in your jurisdiction. Investments in tokenized securities involve substantial risk, including the possible loss of your entire investment. Past performance is not indicative of future results.',
  },
  {
    num: 5,
    title: 'KYC, AML and Sanctions Screening',
    body: 'You consent to the collection and verification of your identity, beneficial ownership (for entities), source of funds and, where applicable, source of wealth, together with verification of the wallet you connect. Sanctions and related screening is performed at onboarding and on an ongoing basis. Your identity must be verified before any transaction is processed.',
  },
  {
    num: 6,
    title: 'Transfer Restrictions',
    body: 'The Notes are transfer-restricted securities. Transfers are recognized only where the transferee has independently completed eligibility verification, onboarding and screening, and holds an approved wallet. Additional jurisdiction-specific resale restrictions and holding periods may apply.',
  },
] as const;

// TODO: Replace with real partner data from CMS/API.
export const SECURITY_PARTNERS = [
  { role: 'Audited by', name: 'Halborn', logo: '/logos/halborn.svg' },
  { role: 'Onchain Monitoring by', name: 'Hypernative', logo: '/logos/hypernative.svg' },
  { role: 'Bug Bounty by', name: 'Hackenproof', logo: '/logos/hackenproof.svg' },
  { role: 'Incident Management by', name: 'Opsgenie', logo: '/logos/opsgenie.svg' },
  { role: 'Custody by', name: 'Dfns', logo: '/logos/dfns.svg' },
  { role: 'ISO/IEC 27001 certificate issued by ', name: 'BSI group', logo: '/logos/bsi-group.png', link: 'https://www.bsigroup.com/' },
  { role: 'Proud participant of ', name: 'STRIDE', logo: '', link: '' },
];

// TODO: Replace with real documents from CMS/API.
export const MOCK_DOCUMENTS = [
  { name: 'MLA', format: 'PDF', updatedOn: '11/02/2026' },
  { name: 'NHA', format: 'PDF', updatedOn: '11/02/2026' },
  { name: 'NHA', format: 'PDF', updatedOn: '11/02/2026' },
  { name: 'NHA', format: 'PDF', updatedOn: '11/02/2026' },
];

// TODO: Replace with real portfolio data from API
export const MOCK_PORTFOLIO: PortfolioMetrics = {
  totalValue: 8500.0,
  costBasis: 11500.0,
  yieldEarned: 500.0,
  avgYield: 6.25,
  totalDeposited: 8000.0,
  availableToDeposit: 20210.0,
  activeRedemptions: 500.0,
};

// TODO: Replace with real portfolio chart data
export const MOCK_PORTFOLIO_CHART: PortfolioChartPoint[] = [
  { date: '01 Mar', yield: 200, deposit: 5000 },
  { date: '08 Mar', yield: 350, deposit: 5000 },
  { date: '15 Mar', yield: 480, deposit: 7500 },
  { date: '22 Mar', yield: 520, deposit: 7500 },
  { date: '29 Mar', yield: 610, deposit: 10000 },
  { date: '05 Apr', yield: 680, deposit: 10000 },
  { date: '12 Apr', yield: 750, deposit: 11500 },
  { date: '19 Apr', yield: 800, deposit: 11500 },
  { date: '26 Apr', yield: 845, deposit: 11500 },
];

// TODO: Replace with real transactions from API
// Order: latest first. `timestamp` is ISO; `date` is the display string.
export const MOCK_PORTFOLIO_TRANSACTIONS: PortfolioTransaction[] = [
  {
    id: 'tx_001',
    type: 'deposit',
    amount: 1075,
    date: 'Just now',
    timestamp: '2026-04-26T18:30:00Z',
    status: 'completed',
    vault: 'EPIC Yield Vault',
    vtokenAmount: 879.36,
    vtokenPrice: 1.221,
    navRate: 1.221,
    requestedDate: '26/04/2026 18:30',
    settledDate: '26/04/2026 18:30',
  },
  {
    id: 'tx_002',
    type: 'redeem',
    amount: 1000,
    date: '2h ago',
    timestamp: '2026-04-26T16:30:00Z',
    status: 'completed',
    vault: 'EPIC Yield Vault',
    vtokenAmount: 819.0,
    vtokenPrice: 1.221,
    navRate: 1.221,
    requestedDate: '26/04/2026 16:30',
    settledDate: '26/04/2026 16:30',
    fees: 5,
  },
  {
    id: 'tx_003',
    type: 'deposit',
    amount: 500,
    date: '3h ago',
    timestamp: '2026-04-26T15:30:00Z',
    status: 'processing',
    vault: 'EPIC Yield Vault',
    vtokenAmount: 409.5,
    vtokenPrice: 1.221,
    navRate: 1.221,
    requestedDate: '26/04/2026 15:30',
    settledDate: '—',
  },
  {
    id: 'tx_004',
    type: 'deposit',
    amount: 500,
    date: '06/02/2026 19:12',
    timestamp: '2026-02-06T19:12:00Z',
    status: 'completed',
    vault: 'EPIC Yield Vault',
    vtokenAmount: 409.5,
    vtokenPrice: 1.221,
    navRate: 1.221,
    requestedDate: '06/02/2026 19:12',
    settledDate: '06/02/2026 19:12',
  },
  {
    id: 'tx_005',
    type: 'deposit',
    amount: 500,
    date: '06/02/2026 17:11',
    timestamp: '2026-02-06T17:11:00Z',
    status: 'completed',
    vault: 'EPIC Yield Vault',
    vtokenAmount: 409.5,
    vtokenPrice: 1.221,
    navRate: 1.221,
    requestedDate: '06/02/2026 17:11',
    settledDate: '06/02/2026 17:11',
  },
  {
    id: 'tx_006',
    type: 'deposit',
    amount: 500,
    date: '05/02/2026 19:12',
    timestamp: '2026-02-05T19:12:00Z',
    status: 'completed',
    vault: 'EPIC Yield Vault',
    vtokenAmount: 409.5,
    vtokenPrice: 1.221,
    navRate: 1.221,
    requestedDate: '05/02/2026 19:12',
    settledDate: '05/02/2026 19:12',
  },
  {
    id: 'tx_007',
    type: 'redeem',
    amount: 500,
    date: '04/02/2026 19:12',
    timestamp: '2026-02-04T19:12:00Z',
    status: 'completed',
    vault: 'EPIC Yield Vault',
    vtokenAmount: 409.5,
    vtokenPrice: 1.221,
    navRate: 1.221,
    requestedDate: '04/02/2026 19:12',
    settledDate: '04/02/2026 19:12',
    fees: 2.5,
  },
  {
    id: 'tx_008',
    type: 'deposit',
    amount: 500,
    date: '03/02/2026 19:12',
    timestamp: '2026-02-03T19:12:00Z',
    status: 'processing',
    vault: 'EPIC Yield Vault',
    vtokenAmount: 409.5,
    vtokenPrice: 1.221,
    navRate: 1.221,
    requestedDate: '03/02/2026 19:12',
    settledDate: '—',
  },
  {
    id: 'tx_009',
    type: 'deposit',
    amount: 500,
    date: '02/02/2026 19:12',
    timestamp: '2026-02-02T19:12:00Z',
    status: 'completed',
    vault: 'EPIC Yield Vault',
    vtokenAmount: 409.5,
    vtokenPrice: 1.221,
    navRate: 1.221,
    requestedDate: '02/02/2026 19:12',
    settledDate: '02/02/2026 19:12',
  },
  {
    id: 'tx_010',
    type: 'deposit',
    amount: 500,
    date: '01/02/2026 19:12',
    timestamp: '2026-02-01T19:12:00Z',
    status: 'completed',
    vault: 'EPIC Yield Vault',
    vtokenAmount: 409.5,
    vtokenPrice: 1.221,
    navRate: 1.221,
    requestedDate: '01/02/2026 19:12',
    settledDate: '01/02/2026 19:12',
  },
];
