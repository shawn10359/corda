export type VendorStatus = 'stubbed' | 'partial' | 'ready';
export type StepStatus = 'pending' | 'reviewing' | 'complete';
export type ActivityStatus = 'ok' | 'pending' | 'blocked';
export type OrderType = 'subscription' | 'redemption';

export interface Session {
  userName: string;
  role: string;
  email: string;
  walletAddress: string;
  privyUserId: string;
  walletSignature: string;
  walletSignatureMessage: string;
  walletSignatureAt: string;
  theme: 'light' | 'dark';
}

export interface Fund {
  name: string;
  /** Each mint's on-chain symbol, or the fallback when it has no metadata. */
  ticker: string;
  stablecoinTicker: string;
  network: string;
  status: string;
  /** null until the indexer supplies a price; never a stand-in. */
  nav: number | null;
  navChange: number | null;
  aum: number | null;
  availableLiquidity: number | null;
  subscriptionCutoff: string;
  redemptionCutoff: string;
  managementFee: string;
  performanceFee: string;
  isin: string;
}

export interface Integration {
  id: string;
  label: string;
  purpose: string;
  status: VendorStatus;
  endpoint: string;
  next: string;
}

export interface OnboardingStep {
  id: string;
  label: string;
  vendor: string;
  status: StepStatus;
  detail?: string;
}

export interface AccessState {
  selectedMode: 'wallet' | 'standard';
  walletFlow: OnboardingStep[];
  standardFlow: OnboardingStep[];
  handoffFlow: OnboardingStep[];
}

export interface InvestorOrder {
  id: string;
  type: OrderType;
  amount: number;
  asset: string;
  status: string;
  date: string;
  investor: string;
  route: string;
}

export interface InvestorState {
  applicantId: string;
  onboarding: OnboardingStep[];
  balances: {
    /** null when unavailable: a wallet's USDC is a token account, not an indexed event. */
    usdc: number | null;
    vtokens: number;
    /** null when the NAV is unavailable. */
    valueUsd: number | null;
    pendingSubscriptions: number;
    pendingRedemptions: number;
  };
  allocations: Array<{ label: string; value: number }>;
  navSeries: Array<{ label: string; value: number }>;
  documents: Array<{ id: string; name: string; status: string }>;
  orders: InvestorOrder[];
}

export interface QueueOrder {
  id: string;
  investor: string;
  amount: number;
  status: string;
  risk: string;
  source?: 'demo' | 'indexer';
  proposalType?: 'DEPOSIT' | 'REDEMPTION';
  proposalAccount?: string;
  proposalId?: number;
  vault?: string;
  amountRaw?: string;
  expectedUsdcRaw?: string;
  transactionId?: string;
  statusRaw?: string;
  submittedAt?: string;
  batchSnapshotId?: number | null;
  batchSnapshotAccount?: string | null;
  nettedUsdcRaw?: string;
  matchedUsdcRaw?: string;
}

export interface CuratorProposalState {
  id: string;
  vault: string;
  proposalType: 'DEPOSIT' | 'REDEMPTION';
  proposalAccount: string;
  proposalId: number;
  investor: string;
  status: string;
  batchSnapshotId: number | null;
  batchSnapshotAccount: string | null;
  createdSignature?: string | null;
  offrampedSignature?: string | null;
  settledSignature?: string | null;
  cancelledSignature?: string | null;
  usdcTxSignature?: string | null;
  depositUsdcAmountRaw: string | null;
  redemptionVtokenAmountRaw: string | null;
  redemptionOffsetVtokensRaw?: string | null;
  redemptionExpectedUsdcRaw: string | null;
  offrampedUsdcRaw?: string | null;
  settledUsdcRaw?: string | null;
  settledVtokensMintedRaw?: string | null;
  settledVtokensBurnedRaw?: string | null;
  settledVtokenPriceRaw?: string | null;
  nettedUsdcRaw: string;
  matchedUsdcRaw: string;
  onChainCreatedTimestamp: string | null;
  onChainOfframpedTimestamp: string | null;
  onChainSettlementTimestamp: string | null;
  onChainCancelledTimestamp: string | null;
  snapshotSealedTimestamp?: string | null;
  snapshotSealed?: boolean;
  /** RPC account presence; undefined when it could not be checked. */
  snapshotExists?: boolean;
  snapshotFinalizedTimestamp?: string | null;
  indexerCreatedAt: string | null;
  indexerOfframpedAt?: string | null;
  indexerSettledAt: string | null;
  indexerCancelledAt?: string | null;
  indexerUpdatedAt: string | null;
}

export interface CuratorProposalReadStatus {
  loaded: boolean;
  total: number;
  openTotal?: number;
  items?: CuratorProposalState[];
  error?: string;
  refreshedAt?: string;
}

export interface CuratorIndexerReadStatus {
  loaded: boolean;
  total: number;
  error?: string;
  refreshedAt?: string;
}

export interface CuratorVTokenPriceEvent {
  id: string;
  mint: string;
  priceRaw: string;
  price: number;
  sourceEventType: string;
  signature: string;
  slot: number | null;
  onChainTimestamp: string | null;
  indexerUpdatedAt: string | null;
}

/**
 * One UTC day's official NAV of the vToken, from the indexer's `/api/vtoken/nav`: the day's last
 * oracle price when the oracle priced the day, otherwise the day's last settlement price.
 */
export interface CuratorVTokenDailyNav {
  /** The UTC day, `YYYY-MM-DD`. */
  date: string;
  priceRaw: string;
  price: number;
  /** `UpdateChainlinkStreamCache` when the oracle priced the day, else the settlement's event type. */
  sourceEventType: string;
  /** When the day's last price of any kind was recorded, ISO 8601 in UTC. */
  timestamp: string;
}

export interface CuratorVTokenBalance {
  owner: string;
  postBalanceRaw: string;
  balance: number;
  signature: string;
  slot: number | null;
  onChainTimestamp: string | null;
  indexerUpdatedAt: string | null;
}

export interface CuratorVTokenTotalSupply {
  mint: string;
  totalBalanceRaw: string;
  totalBalance: number;
  ownersCount: number;
  loaded: boolean;
  error?: string;
  refreshedAt?: string;
}

export interface CuratorEmergencyEvent {
  id: string;
  signature: string;
  slot: number | null;
  vault: string;
  eventType: string;
  deposits: boolean | null;
  redemptions: boolean | null;
  engagedBy: string | null;
  liftedBy: string | null;
  onChainTimestamp: string | null;
  indexerUpdatedAt: string | null;
}

export interface CuratorConfig {
  subscriptionCutoff: string;
  redemptionCutoff: string;
  settlementCadence: string;
  minimumSubscription: number;
  redemptionNotice: string;
  navSource: string;
}

export interface CuratorInvestor {
  id: string;
  name: string;
  wallet: string;
  kyc: string;
  balance: number;
  pending: number;
  status: string;
  source?: 'demo' | 'indexer';
  totalDeposited?: number;
  totalRedeemed?: number;
  netPosition?: number;
  currentValue?: number;
  pnl?: number;
  pnlPercent?: number;
  totalMintedVtokens?: number;
  pendingDeposits?: number;
  pendingRedemptions?: number;
  vtokenBalance?: number;
  vtokenBalanceRaw?: string;
  lastActivity?: string;
}

export interface CuratorFee {
  id: string;
  label: string;
  rate: string;
  recipient: string;
  status: string;
}

export interface SecurityControl {
  id: string;
  label: string;
  owner: string;
  status: string;
  lastRotated: string;
}

export interface SecurityAction {
  id: string;
  title: string;
  detail: string;
  type: 'single' | 'batch' | 'timelock';
  status: string;
  signatures: string;
  eta: string;
}

export interface CuratorContractArg {
  name: string;
  type: string;
  value: string;
  source: string;
}

export interface CuratorContractAccount {
  index: number;
  name: string;
  address: string;
  signer: boolean;
  writable: boolean;
  optional: boolean;
  source: string;
  actor: string;
  notes: string[];
}

export interface CuratorContractApproval {
  role: string;
  wallet: string;
  status: 'required' | 'queued' | 'approved';
}

export interface CuratorContractAuthorization {
  mode: 'bootstrap-signer' | 'rbac-pda';
  authority: string;
  executor: string;
  threshold: string;
  timelock: string;
  approvals: CuratorContractApproval[];
  notes: string[];
}

export interface CuratorVaultConfigState {
  exists: boolean;
  source: 'program' | 'not-found' | 'rpc-offline' | 'invalid';
  vault: string;
  vaultId: string;
  authority: string;
  complianceAuthority: string;
  stablecoinMint: string;
  vtokenMint: string;
  /** Each mint's Metaplex symbol, or its name when it has none. Null when the
   *  mint has no metadata account, which leaves the fallback label in place. */
  vtokenLabel?: string | null;
  stablecoinLabel?: string | null;
  stablecoinVault: string;
  vtokenVault: string;
  feeRecipient: string;
  offboardDestination: string;
  oracleWrapperProgram: string;
  vtokenOracleWrapperConfig: string;
  vtokenPriceFeed: string;
  stablecoinOracleWrapperConfig: string;
  stablecoinPriceFeed: string;
  minInvestment: string;
  entryFeeBps: number;
  exitFeeBps: number;
  priceToleranceBps: number;
  depositsPaused: boolean;
  redemptionsPaused: boolean;
  emergencyStop: boolean;
  refreshedAt: string;
}

export interface CuratorContractSimulation {
  id: string;
  createdAt: string;
  operation: string;
  instructionName: string;
  label: string;
  status: 'ready' | 'warning' | 'blocked';
  network: string;
  rpcUrl: string;
  programId: string;
  vaultId: string;
  vaultPda: string;
  discriminator: number[];
  accounts: CuratorContractAccount[];
  args: CuratorContractArg[];
  /**
   * Proposal accounts used by the guided create/add/seal batch action. They
   * are kept separate from the create instruction's IDL args because the add
   * instruction carries them as writable remaining accounts.
   */
  batchProposalAddresses?: string[];
  steps: string[];
  warnings: string[];
  authorization: CuratorContractAuthorization;
  backendStatus?: 'accepted' | 'offline' | 'error';
  backendMessage?: string;
  backendOperationId?: string;
}

export interface CuratorContractState {
  network: string;
  rpcUrl: string;
  programId: string;
  vaultId: string;
  vaultPda: string;
  vaultAccountStatus: 'checking' | 'initialized' | 'not-found' | 'rpc-offline';
  lastCheckedAt: string;
  vaultLamports?: number;
  vaultDataBytes?: number;
  vaultConfig?: CuratorVaultConfigState;
  lastSimulation?: CuratorContractSimulation;
}

export interface CuratorState {
  vaultStatus: string;
  navDraft: string;
  contract: CuratorContractState;
  vaultInfo: {
    description: string;
    eligibilityRequirements: string;
    strategyManager: string;
    transferability: string;
    timeline: string;
    priceUpdates: string;
    risks: string;
    blockchain: string;
    custody: string;
    issuer: string;
    strategy: string;
    custodian: string;
    tokenMint: string;
    treasury: string;
    jurisdiction: string;
  };
  config: CuratorConfig;
  investors: CuratorInvestor[];
  fees: CuratorFee[];
  security: SecurityControl[];
  securityActions: SecurityAction[];
  permissions: Array<{ role: string; scope: string; status: string }>;
  proposals?: CuratorProposalReadStatus;
  investorsRead?: CuratorIndexerReadStatus;
  priceEvents?: CuratorIndexerReadStatus & { items: CuratorVTokenPriceEvent[] };
  /** Newest day first. */
  dailyNav?: CuratorIndexerReadStatus & { items: CuratorVTokenDailyNav[] };
  vtokenBalances?: CuratorIndexerReadStatus & { items: CuratorVTokenBalance[] };
  vtokenSupply?: CuratorVTokenTotalSupply;
  emergencyEvents?: CuratorIndexerReadStatus & { items: CuratorEmergencyEvent[] };
  queues: {
    subscriptions: QueueOrder[];
    redemptions: QueueOrder[];
    compliance: Array<{ id: string; investor: string; vendor: string; status: string; age: string }>;
  };
  batches: Array<{ id: string; type: string; count: number; amount: number; nav: number; status: string }>;
}

export interface ActivityItem {
  id: string;
  actor: string;
  event: string;
  time: string;
  status: ActivityStatus;
}

export interface ProductState {
  session: Session;
  fund: Fund;
  integrations: Integration[];
  access: AccessState;
  investor: InvestorState;
  curator: CuratorState;
  activity: ActivityItem[];
}

export interface RootLoaderData {
  session: Session;
  fund: Fund;
  integrations: Integration[];
  activity: ActivityItem[];
}

export interface InvestorLoaderData extends RootLoaderData {
  investor: InvestorState;
}

export interface AccessLoaderData extends RootLoaderData {
  access: AccessState;
  investor: InvestorState;
}

export interface CuratorLoaderData extends RootLoaderData {
  curator: CuratorState;
}

export interface OperationsLoaderData {
  fund: Fund;
  integrations: Integration[];
  activity: ActivityItem[];
  missingBackend: string[];
}

export interface RouteActionResult {
  intent: string;
  status: 'success' | 'error';
  message: string;
}
