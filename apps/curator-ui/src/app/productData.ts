import type {
  ActivityItem,
  ActivityStatus,
  CuratorEmergencyEvent,
  CuratorProposalState,
  CuratorVTokenBalance,
  CuratorVTokenDailyNav,
  CuratorVTokenPriceEvent,
  ProductState,
} from './types';

const STORAGE_KEY = 'corda.product-ui.state.v3';
const DEMO_MODE_STORAGE_KEY = 'corda.product-ui.demo-mode';
const DEMO_SEED_VERSION = 'spc-settlement-demo-v5';
const DEMO_OFFRAMP_HANDOFF_STORAGE_KEY = 'corda.curator.demo-offramp-handoff.v5';
const LEGACY_DEMO_OFFRAMP_HANDOFF_STORAGE_KEYS = [
  'corda.curator.demo-offramp-handoff.v1',
  'corda.curator.demo-offramp-handoff.v2',
  'corda.curator.demo-offramp-handoff.v3',
  'corda.curator.demo-offramp-handoff.v4',
];
export const DEMO_CHAINLINK_PRICE_STORAGE_KEY = 'corda.curator.demo-chainlink-price.v5';
const LEGACY_DEMO_CHAINLINK_PRICE_STORAGE_KEYS = [
  'corda.curator.demo-chainlink-price.v1',
  'corda.curator.demo-chainlink-price.v2',
  'corda.curator.demo-chainlink-price.v3',
  'corda.curator.demo-chainlink-price.v4',
];
export const DEMO_OFFRAMP_HANDOFF_UPDATED_EVENT = 'corda:demo-offramp-handoff-updated';

const DEMO_CURATOR_AUTHORITY = 'Gn6EMRPQqYsVvmMwCSRkRfyChN6eC5MWFAUuXgXPfx3e';
const DEMO_COMPLIANCE_AUTHORITY = '5YEs3SFyAPyt3ofJZbymRK8Ls6h65UqDu1dzu1McPoZh';
const DEMO_VAULT = '2NPGVGdaxGDGnHKAxzgHff2dt31Says5kdMPi4C4x5HB';
const DEMO_STABLECOIN_MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const DEMO_VTOKEN_MINT = 'So11111111111111111111111111111111111111112';

const demoTimestamp = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

type DemoProposalInput = {
  id: string;
  proposalType: CuratorProposalState['proposalType'];
  proposalAccount: string;
  proposalId: number;
  investor: string;
  status: string;
  amountRaw: string;
  redemptionVtokenAmountRaw?: string;
  redemptionExpectedUsdcRaw?: string;
  createdMinutesAgo: number;
  settledMinutesAgo?: number;
  batchSnapshotId?: number;
  batchSnapshotAccount?: string;
  nettedUsdcRaw?: string;
  matchedUsdcRaw?: string;
};

export interface DemoOfframpHandoff {
  providerReference: string;
  cashReceiptReference: string;
  settlementReference: string;
  navPrice: string;
  updatedAt: string;
}

export type DemoOfframpHandoffs = Record<string, DemoOfframpHandoff>;

const LOCAL_DEMO_HANDOFF_DEFAULTS = {
  providerReference: 'DEMO-OPENPAYD-AUTO',
  cashReceiptReference: 'DEMO-SPC-CASH-AUTO',
  settlementReference: 'DEMO-JPM-LOAN-NOTE-AUTO',
  navPrice: '1.000000',
} as const;

export function createDemoOfframpHandoff(): DemoOfframpHandoff {
  return {
    ...LOCAL_DEMO_HANDOFF_DEFAULTS,
    updatedAt: new Date().toISOString(),
  };
}

const demoProposal = (input: DemoProposalInput): CuratorProposalState => {
  const settled = input.status === 'SETTLED';
  const offramped = input.status === 'OFFRAMPED';
  const createdSignature = `demo-created-${input.proposalId}`;
  const settledSignature = settled ? `demo-settled-${input.proposalId}` : null;

  return {
    id: input.id,
    vault: DEMO_VAULT,
    proposalType: input.proposalType,
    proposalAccount: input.proposalAccount,
    proposalId: input.proposalId,
    investor: input.investor,
    status: input.status,
    batchSnapshotId: input.batchSnapshotId ?? null,
    batchSnapshotAccount: input.batchSnapshotAccount ?? null,
    createdSignature,
    offrampedSignature: offramped ? `demo-offramped-${input.proposalId}` : null,
    settledSignature,
    cancelledSignature: null,
    usdcTxSignature: settled ? `demo-usdc-${input.proposalId}` : null,
    depositUsdcAmountRaw: input.proposalType === 'DEPOSIT' ? input.amountRaw : null,
    redemptionVtokenAmountRaw: input.proposalType === 'REDEMPTION' ? (input.redemptionVtokenAmountRaw ?? input.amountRaw) : null,
    redemptionExpectedUsdcRaw: input.proposalType === 'REDEMPTION' ? (input.redemptionExpectedUsdcRaw ?? input.amountRaw) : null,
    offrampedUsdcRaw: offramped ? input.amountRaw : null,
    settledUsdcRaw: settled ? input.amountRaw : null,
    settledVtokensMintedRaw: settled && input.proposalType === 'DEPOSIT' ? input.amountRaw : null,
    settledVtokensBurnedRaw: settled && input.proposalType === 'REDEMPTION' ? (input.redemptionVtokenAmountRaw ?? input.amountRaw) : null,
    settledVtokenPriceRaw: settled ? '1043200' : null,
    nettedUsdcRaw: input.nettedUsdcRaw ?? '0',
    matchedUsdcRaw: input.matchedUsdcRaw ?? '0',
    onChainCreatedTimestamp: demoTimestamp(input.createdMinutesAgo),
    onChainOfframpedTimestamp: offramped ? demoTimestamp(Math.max(input.createdMinutesAgo - 12, 1)) : null,
    onChainSettlementTimestamp: settled ? demoTimestamp(input.settledMinutesAgo ?? Math.max(input.createdMinutesAgo - 35, 1)) : null,
    onChainCancelledTimestamp: null,
    snapshotSealedTimestamp: settled ? demoTimestamp((input.settledMinutesAgo ?? 35) + 8) : null,
    snapshotFinalizedTimestamp: settled ? demoTimestamp((input.settledMinutesAgo ?? 35) - 3) : null,
    indexerCreatedAt: demoTimestamp(input.createdMinutesAgo),
    indexerOfframpedAt: offramped ? demoTimestamp(Math.max(input.createdMinutesAgo - 12, 1)) : null,
    indexerSettledAt: settled ? demoTimestamp(input.settledMinutesAgo ?? Math.max(input.createdMinutesAgo - 35, 1)) : null,
    indexerCancelledAt: null,
    indexerUpdatedAt: demoTimestamp(1),
  };
};

const demoProposals: CuratorProposalState[] = [
  demoProposal({
    id: 'demo-deposit-204',
    proposalType: 'DEPOSIT',
    proposalAccount: '2MHrvea2Go6vBsygJJibgrFB4HoJWvooZEuFxxUq2NVs',
    proposalId: 204,
    investor: 'Gn6EMRPQqYsVvmMwCSRkRfyChN6eC5MWFAUuXgXPfx3e',
    status: 'PENDING',
    amountRaw: '18000000000',
    createdMinutesAgo: 18,
  }),
  demoProposal({
    id: 'demo-deposit-203',
    proposalType: 'DEPOSIT',
    proposalAccount: '6uY5fqgKmduGH7amFHpzVLhBCmQqdrjM8WaBYjPfehad',
    proposalId: 203,
    investor: '6R2pjiVMeSGu3UdSkwmjxJAK1CEGWK2ZcZniN7T9GbhH',
    status: 'PENDING',
    amountRaw: '32000000000',
    createdMinutesAgo: 42,
  }),
  demoProposal({
    id: 'demo-redemption-118',
    proposalType: 'REDEMPTION',
    proposalAccount: 'X1tH8SZRws4GqdWiE337GRDADQebxpzS7tGiguW8YzP',
    proposalId: 118,
    investor: '5YEs3SFyAPyt3ofJZbymRK8Ls6h65UqDu1dzu1McPoZh',
    status: 'PENDING',
    amountRaw: '12000000000',
    redemptionVtokenAmountRaw: '11500000000',
    redemptionExpectedUsdcRaw: '12000000000',
    createdMinutesAgo: 27,
  }),
  demoProposal({
    id: 'demo-redemption-117',
    proposalType: 'REDEMPTION',
    proposalAccount: 'GDudY2hMZpF7fM7TdFXAEHKEDxXnMKxmSBzGL1P2yrNZ',
    proposalId: 117,
    investor: '4JzpS5Ykezs7djqTrznSqfTVxtTVqVAtz5bkELAUq3sH',
    status: 'PENDING',
    amountRaw: '5000000000',
    redemptionVtokenAmountRaw: '4800000000',
    redemptionExpectedUsdcRaw: '5000000000',
    createdMinutesAgo: 66,
  }),
  demoProposal({
    id: 'demo-deposit-201',
    proposalType: 'DEPOSIT',
    proposalAccount: '4JzpS5Ykezs7djqTrznSqfTVxtTVqVAtz5bkELAUq3sH',
    proposalId: 201,
    investor: '3qhYvtVVkdcL3d5zkMz4bgZT8x9zqWqXuk1TJFZp9VvK',
    status: 'SETTLED',
    amountRaw: '24000000000',
    createdMinutesAgo: 1440,
    settledMinutesAgo: 1380,
    batchSnapshotId: 2026080901,
    batchSnapshotAccount: 'LfQrw9W13tfpfjGf2KMVsYgsvnFbhmbv2MKkvxwDPNW',
  }),
  demoProposal({
    id: 'demo-redemption-116',
    proposalType: 'REDEMPTION',
    proposalAccount: '8X2Q7iRXvbpjmSH6jiH9P9zS4PzxY6m1XT3f5CbgjGca',
    proposalId: 116,
    investor: 'HEomhA9t5uo1i4cq3eKGGjpmHKgYiS9g5MihAiiGNHBg',
    status: 'SETTLED',
    amountRaw: '8000000000',
    redemptionVtokenAmountRaw: '7700000000',
    redemptionExpectedUsdcRaw: '8000000000',
    createdMinutesAgo: 1580,
    settledMinutesAgo: 1510,
    batchSnapshotId: 2026080902,
    batchSnapshotAccount: 'CDVfWYt7S6JJQbmcNJamt4bfx3tmkhTFcRBYdxRq69fr',
  }),
];

const demoPriceEvents: CuratorVTokenPriceEvent[] = [
  {
    id: 'demo-price-3',
    mint: DEMO_VTOKEN_MINT,
    priceRaw: '1043200',
    price: 1.0432,
    sourceEventType: 'UpdateChainlinkStreamCache',
    signature: 'demo-nav-1043200',
    slot: 220304,
    onChainTimestamp: demoTimestamp(12),
    indexerUpdatedAt: demoTimestamp(2),
  },
  {
    id: 'demo-price-2',
    mint: DEMO_VTOKEN_MINT,
    priceRaw: '1041000',
    price: 1.041,
    sourceEventType: 'UpdateChainlinkStreamCache',
    signature: 'demo-nav-1041000',
    slot: 218991,
    onChainTimestamp: demoTimestamp(1440),
    indexerUpdatedAt: demoTimestamp(60),
  },
  {
    id: 'demo-price-1',
    mint: DEMO_VTOKEN_MINT,
    priceRaw: '1038800',
    price: 1.0388,
    sourceEventType: 'UpdateChainlinkStreamCache',
    signature: 'demo-nav-1038800',
    slot: 217440,
    onChainTimestamp: demoTimestamp(2880),
    indexerUpdatedAt: demoTimestamp(120),
  },
];

const demoDailyNav: CuratorVTokenDailyNav[] = demoPriceEvents.map((event) => ({
  date: (event.onChainTimestamp ?? demoTimestamp(0)).slice(0, 10),
  priceRaw: event.priceRaw,
  price: event.price,
  sourceEventType: 'UpdateChainlinkStreamCache',
  timestamp: event.onChainTimestamp ?? demoTimestamp(0),
}));

const demoVtokenBalances: CuratorVTokenBalance[] = [
  {
    owner: DEMO_CURATOR_AUTHORITY,
    postBalanceRaw: '48752180000',
    balance: 48752.18,
    signature: 'demo-balance-1',
    slot: 220301,
    onChainTimestamp: demoTimestamp(14),
    indexerUpdatedAt: demoTimestamp(2),
  },
  {
    owner: '6R2pjiVMeSGu3UdSkwmjxJAK1CEGWK2ZcZniN7T9GbhH',
    postBalanceRaw: '176500000000',
    balance: 176500,
    signature: 'demo-balance-2',
    slot: 220292,
    onChainTimestamp: demoTimestamp(19),
    indexerUpdatedAt: demoTimestamp(3),
  },
  {
    owner: '6cV1FRHHjbidcQfBGFUBL14pTUFXvq8bcCY4nJquWvv3',
    postBalanceRaw: '88400000000',
    balance: 88400,
    signature: 'demo-balance-3',
    slot: 220284,
    onChainTimestamp: demoTimestamp(24),
    indexerUpdatedAt: demoTimestamp(4),
  },
  {
    owner: '4JzpS5Ykezs7djqTrznSqfTVxtTVqVAtz5bkELAUq3sH',
    postBalanceRaw: '301200000000',
    balance: 301200,
    signature: 'demo-balance-4',
    slot: 220271,
    onChainTimestamp: demoTimestamp(31),
    indexerUpdatedAt: demoTimestamp(5),
  },
];

const demoEmergencyEvents: CuratorEmergencyEvent[] = [
  {
    id: 'demo-emergency-2',
    signature: 'demo-emergency-lifted',
    slot: 219880,
    vault: DEMO_VAULT,
    eventType: 'LIFTED',
    deposits: false,
    redemptions: false,
    engagedBy: DEMO_CURATOR_AUTHORITY,
    liftedBy: DEMO_CURATOR_AUTHORITY,
    onChainTimestamp: demoTimestamp(720),
    indexerUpdatedAt: demoTimestamp(30),
  },
  {
    id: 'demo-emergency-1',
    signature: 'demo-emergency-engaged',
    slot: 219420,
    vault: DEMO_VAULT,
    eventType: 'ENGAGED',
    deposits: true,
    redemptions: true,
    engagedBy: DEMO_CURATOR_AUTHORITY,
    liftedBy: null,
    onChainTimestamp: demoTimestamp(840),
    indexerUpdatedAt: demoTimestamp(40),
  },
];

const nowIso = () => new Date().toISOString();

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const defaultState: ProductState = {
  session: {
    userName: 'Nicholas Oxford',
    role: 'Guest',
    email: '',
    walletAddress: '',
    privyUserId: '',
    walletSignature: '',
    walletSignatureMessage: '',
    walletSignatureAt: '',
    theme: 'light',
  },
  fund: {
    name: 'Corda First Yield Vault',
    ticker: 'EPIC',
    stablecoinTicker: 'USDC',
    network: 'Solana',
    status: 'Open',
    nav: null,
    navChange: null,
    aum: null,
    availableLiquidity: null,
    subscriptionCutoff: '16:00 UTC',
    redemptionCutoff: '12:00 UTC',
    managementFee: '0.5%',
    performanceFee: '0.00%',
    isin: 'Pending',
  },
  integrations: [
    {
      id: 'privy',
      label: 'Privy',
      purpose: 'Solana wallet auth, post-wallet email capture, wallet proof',
      status: 'partial',
      endpoint: 'PUBLIC_PRIVY_APP_ID',
      next: 'Exchange Privy access token, Solana wallet address, email, and signed proof with API.',
    },
    {
      id: 'sumsub',
      label: 'Sumsub',
      purpose: 'KYC/KYB applicant review and reusable verification status',
      status: 'stubbed',
      endpoint: '/api/compliance/sumsub/applicant-token',
      next: 'Backend must mint applicant access tokens and receive webhooks.',
    },
    {
      id: 'gateway',
      label: 'Investor Gateway',
      purpose: 'Screening, attestation signing, order handoff',
      status: 'partial',
      endpoint: 'http://127.0.0.1:8280',
      next: 'Existing service signs attestations but is Hypernative-oriented.',
    },
    {
      id: 'indexer',
      label: 'Indexer',
      purpose: 'Vault activity, orders, settlement history',
      status: 'partial',
      endpoint: 'http://127.0.0.1:8180',
      next: 'Existing service exposes activity feed, not product aggregate APIs.',
    },
  ],
  access: {
    selectedMode: 'wallet',
    walletFlow: [
      {
        id: 'wallet-choice',
        label: 'Wallet connect',
        vendor: 'Privy',
        status: 'reviewing',
        detail: 'Privy creates or loads the Solana wallet for the session.',
      },
      {
        id: 'wallet-proof',
        label: 'SIWS authentication',
        vendor: 'Privy',
        status: 'pending',
        detail: 'Privy verifies a fresh nonce and Solana signature before email collection.',
      },
      {
        id: 'wallet-role',
        label: 'User session',
        vendor: 'Sumsub',
        status: 'pending',
        detail: 'Privy DID, linked wallet, and vault role are ready for onboarding.',
      },
    ],
    standardFlow: [
      {
        id: 'email-entry',
        label: 'Post-wallet email',
        vendor: 'Privy',
        status: 'pending',
        detail: 'Email linking opens only after the Solana wallet session exists.',
      },
      {
        id: 'email-otp',
        label: 'Email verification',
        vendor: 'Privy',
        status: 'pending',
        detail: 'Privy verifies email after the wallet is connected.',
      },
      {
        id: 'embedded-wallet',
        label: 'Metadata sync',
        vendor: 'Privy API',
        status: 'pending',
        detail: 'Backend writes non-sensitive onboarding flags to custom_metadata.',
      },
    ],
    handoffFlow: [
      {
        id: 'sumsub-applicant',
        label: 'Applicant token',
        vendor: 'Sumsub',
        status: 'pending',
        detail: 'Backend will mint short-lived applicant access tokens.',
      },
      {
        id: 'gateway-check',
        label: 'Eligibility check',
        vendor: 'Gateway',
        status: 'pending',
        detail: 'Gateway creates the investable-wallet attestation.',
      },
      {
        id: 'vault-session',
        label: 'Vault session',
        vendor: 'Indexer',
        status: 'pending',
        detail: 'Indexer joins wallet, orders, batches, and settlement state.',
      },
    ],
  },
  investor: {
    applicantId: 'sumsub-applicant-0174',
    onboarding: [
      { id: 'privy-auth', label: 'Account', vendor: 'Privy', status: 'pending' },
      { id: 'wallet', label: 'Wallet', vendor: 'Privy', status: 'reviewing' },
      { id: 'identity', label: 'Identity', vendor: 'Sumsub', status: 'pending' },
      { id: 'accreditation', label: 'Eligibility', vendor: 'Sumsub', status: 'pending' },
      { id: 'attestation', label: 'Attestation', vendor: 'Gateway', status: 'pending' },
    ],
    balances: {
      usdc: 128420,
      vtokens: 48752.18,
      valueUsd: 50858.69,
      pendingSubscriptions: 25000,
      pendingRedemptions: 0,
    },
    allocations: [
      { label: 'Senior secured invoices', value: 62 },
      { label: 'Cash buffer', value: 18 },
      { label: 'Short duration notes', value: 20 },
    ],
    navSeries: [
      { label: 'Jan', value: 1.0 },
      { label: 'Feb', value: 1.0085 },
      { label: 'Mar', value: 1.0168 },
      { label: 'Apr', value: 1.028 },
      { label: 'May', value: 1.0432 },
    ],
    documents: [
      { id: 'sub-docs', name: 'Subscription Agreement', status: 'ready' },
      { id: 'risk', name: 'Risk Disclosure', status: 'signed' },
      { id: 'tax', name: 'Tax Certification', status: 'requested' },
    ],
    orders: [
      {
        id: 'SUB-1042',
        type: 'subscription',
        amount: 25000,
        asset: 'USDC',
        status: 'Pending Review',
        date: '2026-05-24',
        investor: 'Nicholas Oxford',
        route: 'Privy wallet + gateway attestation',
      },
      {
        id: 'RED-1018',
        type: 'redemption',
        amount: 4200,
        asset: 'EPIC token',
        status: 'Settled',
        date: '2026-05-18',
        investor: 'Nicholas Oxford',
        route: 'Batch redemption',
      },
    ],
  },
  curator: {
    vaultStatus: 'Active',
    navDraft: '1.0432',
    contract: {
      network: 'localnet',
      rpcUrl: 'http://127.0.0.1:8899',
      programId: 'EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa',
      vaultId: '1',
      vaultPda: DEMO_VAULT,
      vaultAccountStatus: 'initialized',
      lastCheckedAt: nowIso(),
      vaultLamports: 18492384,
      vaultDataBytes: 720,
      vaultConfig: {
        exists: true,
        source: 'program',
        vault: DEMO_VAULT,
        vaultId: '1',
        authority: DEMO_CURATOR_AUTHORITY,
        complianceAuthority: DEMO_COMPLIANCE_AUTHORITY,
        stablecoinMint: DEMO_STABLECOIN_MINT,
        vtokenMint: DEMO_VTOKEN_MINT,
        stablecoinVault: '5oyjpeRWYkyXnERSLqTrhNTmNVk6RubojVa5NTdVnfzR',
        vtokenVault: '3qhYvtVVkdcL3d5zkMz4bgZT8x9zqWqXuk1TJFZp9VvK',
        feeRecipient: '2MHrvea2Go6vBsygJJibgrFB4HoJWvooZEuFxxUq2NVs',
        offboardDestination: '6uY5fqgKmduGH7amFHpzVLhBCmQqdrjM8WaBYjPfehad',
        oracleWrapperProgram: 'HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob',
        vtokenOracleWrapperConfig: '69ZqSDEnDj8pbF6pA3Vf3Q9tCnE1P2921efCMLqsf8bd',
        vtokenPriceFeed: 'X1tH8SZRws4GqdWiE337GRDADQebxpzS7tGiguW8YzP',
        stablecoinOracleWrapperConfig: 'GDudY2hMZpF7fM7TdFXAEHKEDxXnMKxmSBzGL1P2yrNZ',
        stablecoinPriceFeed: '4JzpS5Ykezs7djqTrznSqfTVxtTVqVAtz5bkELAUq3sH',
        minInvestment: '1000000000',
        entryFeeBps: 5,
        exitFeeBps: 5,
        priceToleranceBps: 100,
        depositsPaused: false,
        redemptionsPaused: false,
        emergencyStop: false,
        refreshedAt: nowIso(),
      },
    },
    vaultInfo: {
      description: 'Short-duration private credit and tokenized treasury liquidity for qualified investors, operated through Solana vault controls.',
      eligibilityRequirements: 'Qualified investor status, completed KYC/KYB, wallet screening approval, and subscription documents on file.',
      strategyManager: 'Corda Capital Markets',
      transferability: 'EPIC tokens are restricted to approved wallet addresses on the EPIC token whitelist.',
      timeline: 'Daily subscription window at 16:00 UTC with T+2 redemption processing.',
      priceUpdates: 'NAV is updated from the configured oracle wrapper and reviewed by the curator before publication.',
      risks: 'Private credit, liquidity, oracle, counterparty, and smart contract risks apply.',
      blockchain: 'Solana',
      custody: 'Fireblocks MPC workspace with curator and protocol manager approval thresholds.',
      issuer: 'Corda Capital SPC',
      strategy: 'Short-duration private credit and tokenized treasury liquidity',
      custodian: 'Fireblocks MPC workspace',
      tokenMint: 'vCORD9s...mint',
      treasury: '9Hf2pT...treasury',
      jurisdiction: 'Cayman SPC',
    },
    config: {
      subscriptionCutoff: '16:00 UTC',
      redemptionCutoff: '12:00 UTC',
      settlementCadence: 'Daily net settlement',
      minimumSubscription: 10000,
      redemptionNotice: 'T+2 liquidity window',
      navSource: 'Oracle wrapper + curator approval',
    },
    investors: [
      {
        id: 'INV-104',
        name: 'Nicholas Oxford',
        wallet: DEMO_CURATOR_AUTHORITY,
        kyc: 'Approved',
        balance: 50858.69,
        pending: 18000,
        status: 'Active',
        source: 'demo',
        totalDeposited: 52000,
        totalRedeemed: 4200,
        netPosition: 47800,
        currentValue: 50858.69,
        pnl: 3058.69,
        pnlPercent: 6.4,
        totalMintedVtokens: 48752.18,
        pendingDeposits: 18000,
        pendingRedemptions: 0,
        vtokenBalance: 48752.18,
        vtokenBalanceRaw: '48752180000',
        lastActivity: demoTimestamp(14),
      },
      {
        id: 'INV-105',
        name: 'Aurora Capital',
        wallet: '6R2pjiVMeSGu3UdSkwmjxJAK1CEGWK2ZcZniN7T9GbhH',
        kyc: 'Refresh',
        balance: 184200,
        pending: 32000,
        status: 'Review',
        source: 'demo',
        totalDeposited: 205000,
        totalRedeemed: 20800,
        netPosition: 184200,
        currentValue: 184200,
        pnl: 0,
        pnlPercent: 0,
        totalMintedVtokens: 176500,
        pendingDeposits: 32000,
        pendingRedemptions: 0,
        vtokenBalance: 176500,
        vtokenBalanceRaw: '176500000000',
        lastActivity: demoTimestamp(19),
      },
      {
        id: 'INV-106',
        name: 'Market Maker 7',
        wallet: '6cV1FRHHjbidcQfBGFUBL14pTUFXvq8bcCY4nJquWvv3',
        kyc: 'Approved',
        balance: 92200,
        pending: 7500,
        status: 'Active',
        source: 'demo',
        totalDeposited: 102000,
        totalRedeemed: 9800,
        netPosition: 92200,
        currentValue: 92200,
        pnl: 0,
        pnlPercent: 0,
        totalMintedVtokens: 88400,
        pendingDeposits: 7500,
        pendingRedemptions: 0,
        vtokenBalance: 88400,
        vtokenBalanceRaw: '88400000000',
        lastActivity: demoTimestamp(24),
      },
      {
        id: 'INV-107',
        name: 'Northbridge Fund',
        wallet: '4JzpS5Ykezs7djqTrznSqfTVxtTVqVAtz5bkELAUq3sH',
        kyc: 'Approved',
        balance: 312500,
        pending: 5000,
        status: 'Active',
        source: 'demo',
        totalDeposited: 328000,
        totalRedeemed: 15500,
        netPosition: 312500,
        currentValue: 312500,
        pnl: 0,
        pnlPercent: 0,
        totalMintedVtokens: 301200,
        pendingDeposits: 5000,
        pendingRedemptions: 0,
        vtokenBalance: 301200,
        vtokenBalanceRaw: '301200000000',
        lastActivity: demoTimestamp(31),
      },
    ],
    fees: [
      { id: 'FEE-1', label: 'Platform fee', rate: '0.5%', recipient: 'Issuer treasury', status: 'Active' },
      { id: 'FEE-2', label: 'Curator fee', rate: '0.00%', recipient: 'Issuer treasury', status: 'Waived' },
      { id: 'FEE-3', label: 'Entry fee', rate: '0.05%', recipient: 'Fee recipient PDA', status: 'Active' },
      { id: 'FEE-4', label: 'Exit fee', rate: '0.05%', recipient: 'Fee recipient PDA', status: 'Active' },
    ],
    security: [
      { id: 'SEC-1', label: 'Curator multisig', owner: 'Curator role', status: 'Active', lastRotated: '2026-05-02' },
      { id: 'SEC-2', label: 'Operator hot wallet', owner: 'Operations', status: 'Reviewing', lastRotated: '2026-04-18' },
      { id: 'SEC-3', label: 'Webhook signing secret', owner: 'Gateway', status: 'Active', lastRotated: '2026-05-21' },
      { id: 'SEC-4', label: 'Sumsub webhook secret', owner: 'Compliance', status: 'Pending', lastRotated: '2026-03-29' },
    ],
    securityActions: [
      {
        id: 'ACTN-301',
        title: 'Freeze vault',
        detail: 'Pause deposits, redemptions, settlements, treasury, fee collection, NAV updates, and program upgrades.',
        type: 'single',
        status: 'Awaiting signatures',
        signatures: '1/2',
        eta: '55m timelock remaining',
      },
      {
        id: 'ACTN-302',
        title: 'Fee change',
        detail: 'Set curator fee from 0 bps to 2 bps.',
        type: 'batch',
        status: 'Ready to execute',
        signatures: '2/2',
        eta: 'Timelock elapsed',
      },
    ],
    permissions: [
      { role: 'Curator', scope: 'NAV, settlement, order review', status: 'active' },
      { role: 'Issuer', scope: 'Vault config, disclosures', status: 'pending' },
      { role: 'Operator', scope: 'Batch execution, indexer reconciliation', status: 'active' },
    ],
    proposals: {
      loaded: true,
      total: demoProposals.length,
      openTotal: demoProposals.filter((proposal) => proposal.status === 'PENDING').length,
      items: demoProposals,
      refreshedAt: nowIso(),
    },
    investorsRead: {
      loaded: true,
      total: 4,
      refreshedAt: nowIso(),
    },
    priceEvents: {
      loaded: true,
      total: demoPriceEvents.length,
      items: demoPriceEvents,
      refreshedAt: nowIso(),
    },
    dailyNav: {
      loaded: true,
      total: demoDailyNav.length,
      items: demoDailyNav,
      refreshedAt: nowIso(),
    },
    vtokenBalances: {
      loaded: true,
      total: demoVtokenBalances.length,
      items: demoVtokenBalances,
      refreshedAt: nowIso(),
    },
    vtokenSupply: {
      mint: DEMO_VTOKEN_MINT,
      totalBalanceRaw: '611852180000',
      totalBalance: 611852.18,
      ownersCount: demoVtokenBalances.length,
      loaded: true,
      refreshedAt: nowIso(),
    },
    emergencyEvents: {
      loaded: true,
      total: demoEmergencyEvents.length,
      items: demoEmergencyEvents,
      refreshedAt: nowIso(),
    },
    queues: {
      subscriptions: [
        {
          id: 'SUB-204',
          investor: 'Nicholas Oxford',
          amount: 18000,
          status: 'Ready to Batch',
          risk: 'Low',
          source: 'demo',
          proposalType: 'DEPOSIT',
          proposalAccount: demoProposals[0].proposalAccount,
          proposalId: 204,
          vault: DEMO_VAULT,
          amountRaw: '18000000000',
          statusRaw: 'PENDING',
          submittedAt: demoProposals[0].onChainCreatedTimestamp ?? undefined,
        },
        {
          id: 'SUB-203',
          investor: 'Aurora Capital',
          amount: 32000,
          status: 'Ready to Batch',
          risk: 'Low',
          source: 'demo',
          proposalType: 'DEPOSIT',
          proposalAccount: demoProposals[1].proposalAccount,
          proposalId: 203,
          vault: DEMO_VAULT,
          amountRaw: '32000000000',
          statusRaw: 'PENDING',
          submittedAt: demoProposals[1].onChainCreatedTimestamp ?? undefined,
        },
      ],
      redemptions: [
        {
          id: 'RED-118',
          investor: 'Northbridge Fund',
          amount: 12000,
          status: 'Ready to Batch',
          risk: 'Low',
          source: 'demo',
          proposalType: 'REDEMPTION',
          proposalAccount: demoProposals[3].proposalAccount,
          proposalId: 118,
          vault: DEMO_VAULT,
          amountRaw: '11500000000',
          expectedUsdcRaw: '12000000000',
          statusRaw: 'PENDING',
          submittedAt: demoProposals[3].onChainCreatedTimestamp ?? undefined,
        },
        {
          id: 'RED-117',
          investor: 'Aurora Capital',
          amount: 5000,
          status: 'Ready to Batch',
          risk: 'Low',
          source: 'demo',
          proposalType: 'REDEMPTION',
          proposalAccount: demoProposals[4].proposalAccount,
          proposalId: 117,
          vault: DEMO_VAULT,
          amountRaw: '4800000000',
          expectedUsdcRaw: '5000000000',
          statusRaw: 'PENDING',
          submittedAt: demoProposals[4].onChainCreatedTimestamp ?? undefined,
        },
      ],
      compliance: [
        { id: 'KYC-551', investor: 'Aurora Capital', vendor: 'Sumsub', status: 'Needs Review', age: '2h' },
        { id: 'WAL-219', investor: 'Market Maker 7', vendor: 'Gateway', status: 'Attestation Expiring', age: '18m' },
      ],
    },
    batches: [
      { id: 'BATCH-88', type: 'Subscription', count: 2, amount: 50000, nav: 1.0432, status: 'Open' },
      { id: 'BATCH-88R', type: 'Redemption', count: 2, amount: 17000, nav: 1.0432, status: 'Open' },
      { id: 'BATCH-87', type: 'Redemption', count: 4, amount: 44800, nav: 1.0394, status: 'Settled' },
    ],
  },
  activity: [
    { id: 'ACT-1', actor: 'Gateway', event: 'Compliance attestation prepared', time: '09:42', status: 'ok' },
    { id: 'ACT-2', actor: 'Indexer', event: 'Batch settlement detected', time: '09:17', status: 'ok' },
    { id: 'ACT-3', actor: 'Sumsub', event: 'Applicant moved to review', time: '08:58', status: 'pending' },
    { id: 'ACT-4', actor: 'Privy', event: 'Wallet linked', time: '08:44', status: 'ok' },
  ],
};

const canUseStorage = () => typeof window !== 'undefined' && window.localStorage;
const clearLegacyDemoHandoffState = () => {
  if (!canUseStorage()) return;
  [...LEGACY_DEMO_OFFRAMP_HANDOFF_STORAGE_KEYS, ...LEGACY_DEMO_CHAINLINK_PRICE_STORAGE_KEYS].forEach((key) => window.localStorage.removeItem(key));
};
const isPlaceholderCopy = (value: unknown) => typeof value === 'string' && value.toLowerCase().includes('lorem ipsum');

export function isCuratorDemoMode(): boolean {
  const env = import.meta.env as Record<string, string | undefined>;
  return (env.VITE_CURATOR_DEMO_DATA ?? '').trim().toLowerCase() === 'true';
}

function demoSeedState(): ProductState {
  const seeded = clone(defaultState);
  seeded.session = {
    ...seeded.session,
    role: 'Curator',
    email: 'nicholas@corda.demo',
    walletAddress: DEMO_CURATOR_AUTHORITY,
    privyUserId: 'did:privy:corda-curator-demo',
    walletSignature: 'demo-curator-access-proof',
    walletSignatureMessage: 'Corda Curator local demo access proof',
    walletSignatureAt: nowIso(),
  };
  return seeded;
}

const mergeVaultInfo = (stored?: Partial<ProductState['curator']['vaultInfo']>): ProductState['curator']['vaultInfo'] => {
  const next = { ...defaultState.curator.vaultInfo, ...stored };

  (Object.keys(next) as Array<keyof ProductState['curator']['vaultInfo']>).forEach((key) => {
    if (isPlaceholderCopy(next[key])) {
      (next as Record<string, string>)[key as string] = defaultState.curator.vaultInfo[key];
    }
  });

  return next;
};

const isBatchQueueOrder = (order: ProductState['curator']['queues']['subscriptions'][number]) => {
  const status = (order.statusRaw ?? order.status ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  return status !== 'OFFRAMPED' && status !== 'OFF_RAMPED' && order.risk !== 'OFFRAMPED';
};

const mergeState = (stored: Partial<ProductState>): ProductState => ({
  ...clone(defaultState),
  ...stored,
  session: { ...defaultState.session, ...stored.session },
  fund: { ...defaultState.fund, ...stored.fund },
  access: { ...defaultState.access, ...stored.access },
  investor: { ...defaultState.investor, ...stored.investor },
  curator: {
    ...defaultState.curator,
    ...stored.curator,
    contract: { ...defaultState.curator.contract, ...stored.curator?.contract },
    vaultInfo: mergeVaultInfo(stored.curator?.vaultInfo),
    config: { ...defaultState.curator.config, ...stored.curator?.config },
    investors: stored.curator?.investors ?? defaultState.curator.investors,
    fees: stored.curator?.fees ?? defaultState.curator.fees,
    security: stored.curator?.security ?? defaultState.curator.security,
    securityActions: stored.curator?.securityActions ?? defaultState.curator.securityActions,
    queues: {
      ...defaultState.curator.queues,
      ...stored.curator?.queues,
      subscriptions: (stored.curator?.queues?.subscriptions ?? defaultState.curator.queues.subscriptions).filter(isBatchQueueOrder),
      redemptions: (stored.curator?.queues?.redemptions ?? defaultState.curator.queues.redemptions).filter(isBatchQueueOrder),
    },
  },
});

export function readProductState(): ProductState {
  if (!canUseStorage()) return clone(defaultState);
  const demoMode = isCuratorDemoMode();
  const storedDemoVersion = window.localStorage.getItem(DEMO_MODE_STORAGE_KEY);
  const stored = window.localStorage.getItem(STORAGE_KEY);
  if (!demoMode && storedDemoVersion) {
    window.localStorage.removeItem(DEMO_MODE_STORAGE_KEY);
    clearLegacyDemoHandoffState();
    const initial = clone(defaultState);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
    return initial;
  }
  if (!stored) {
    const initial = demoMode ? demoSeedState() : clone(defaultState);
    if (demoMode) window.localStorage.setItem(DEMO_MODE_STORAGE_KEY, DEMO_SEED_VERSION);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
    return initial;
  }

  try {
    const state = mergeState(JSON.parse(stored) as Partial<ProductState>);
    if (demoMode && window.localStorage.getItem(DEMO_MODE_STORAGE_KEY) !== DEMO_SEED_VERSION) {
      const seeded = demoSeedState();
      clearLegacyDemoHandoffState();
      window.localStorage.setItem(DEMO_MODE_STORAGE_KEY, DEMO_SEED_VERSION);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(seeded));
      return seeded;
    }
    return state;
  } catch {
    const initial = demoMode ? demoSeedState() : clone(defaultState);
    if (demoMode) window.localStorage.setItem(DEMO_MODE_STORAGE_KEY, DEMO_SEED_VERSION);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
    return initial;
  }
}

export function writeProductState(nextState: ProductState): ProductState {
  if (canUseStorage()) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(nextState));
  }
  return clone(nextState);
}

export function readDemoOfframpHandoffs(): DemoOfframpHandoffs {
  if (!canUseStorage()) return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(DEMO_OFFRAMP_HANDOFF_STORAGE_KEY) || '{}') as DemoOfframpHandoffs;
    if (!parsed || typeof parsed !== 'object') return {};

    // Localnet is an executable demo, so an off-ramp transfer gets deterministic
    // placeholder records automatically. Preserve any real values already
    // entered, but fill older/partial records so settlement never stops on a
    // paperwork-only screen.
    return Object.fromEntries(
      Object.entries(parsed).map(([proposalAccount, handoff]) => [
        proposalAccount,
        {
          ...LOCAL_DEMO_HANDOFF_DEFAULTS,
          ...handoff,
          providerReference: handoff.providerReference?.trim() || LOCAL_DEMO_HANDOFF_DEFAULTS.providerReference,
          cashReceiptReference: handoff.cashReceiptReference?.trim() || LOCAL_DEMO_HANDOFF_DEFAULTS.cashReceiptReference,
          settlementReference: handoff.settlementReference?.trim() || LOCAL_DEMO_HANDOFF_DEFAULTS.settlementReference,
          navPrice: handoff.navPrice?.trim() || LOCAL_DEMO_HANDOFF_DEFAULTS.navPrice,
        },
      ])
    );
  } catch {
    return {};
  }
}

export function writeDemoOfframpHandoffs(handoffs: DemoOfframpHandoffs): DemoOfframpHandoffs {
  if (canUseStorage()) {
    window.localStorage.setItem(DEMO_OFFRAMP_HANDOFF_STORAGE_KEY, JSON.stringify(handoffs));
    window.dispatchEvent(new Event(DEMO_OFFRAMP_HANDOFF_UPDATED_EVENT));
  }
  return handoffs;
}

export function readDemoChainlinkPrice(fallback: string): string {
  if (!canUseStorage()) return fallback;
  return window.localStorage.getItem(DEMO_CHAINLINK_PRICE_STORAGE_KEY)?.trim() || fallback;
}

export function writeDemoChainlinkPrice(value: string): string {
  if (canUseStorage()) {
    window.localStorage.setItem(DEMO_CHAINLINK_PRICE_STORAGE_KEY, value.trim());
  }
  return value.trim();
}

export function isDemoOfframpHandoffComplete(handoff?: Partial<DemoOfframpHandoff> | null): boolean {
  return Boolean(handoff?.providerReference?.trim() && handoff.cashReceiptReference?.trim() && handoff.settlementReference?.trim());
}

export function resetProductState(): ProductState {
  if (canUseStorage()) {
    window.localStorage.removeItem(DEMO_OFFRAMP_HANDOFF_STORAGE_KEY);
    window.localStorage.removeItem(DEMO_CHAINLINK_PRICE_STORAGE_KEY);
    clearLegacyDemoHandoffState();
  }
  return writeProductState(isCuratorDemoMode() ? demoSeedState() : clone(defaultState));
}

export function appendActivity(
  state: ProductState,
  event: Omit<Partial<ActivityItem>, 'id' | 'time'> & { actor: string; event: string; status?: ActivityStatus }
) {
  const item: ActivityItem = {
    id: `ACT-${Date.now()}`,
    time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    status: event.status ?? 'ok',
    actor: event.actor,
    event: event.event,
  };
  state.activity = [item, ...state.activity].slice(0, 12);
}

export function updateOnboardingStep(state: ProductState, id: string, status: 'pending' | 'reviewing' | 'complete') {
  state.investor.onboarding = state.investor.onboarding.map((step) => (step.id === id ? { ...step, status } : step));
}

export function updateAccessStep(state: ProductState, id: string, status: 'pending' | 'reviewing' | 'complete') {
  state.access.walletFlow = state.access.walletFlow.map((step) => (step.id === id ? { ...step, status } : step));
  state.access.standardFlow = state.access.standardFlow.map((step) => (step.id === id ? { ...step, status } : step));
  state.access.handoffFlow = state.access.handoffFlow.map((step) => (step.id === id ? { ...step, status } : step));
}

export function createOrderId(prefix: string): string {
  return `${prefix}-${Math.floor(1000 + Math.random() * 9000)}`;
}

export function toUsd(value: number | null): string {
  if (value === null) return '—';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(value || 0);
}

export function toToken(value: number): string {
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: 2,
  }).format(value || 0);
}

export function stampOrder<T extends object>(order: T): T & { date: string; route: string } {
  return {
    date: nowIso().slice(0, 10),
    route: 'Privy wallet + Sumsub + gateway attestation',
    ...order,
  };
}
