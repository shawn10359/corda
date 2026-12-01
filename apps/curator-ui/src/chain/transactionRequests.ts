// This table describes the backend API, not the on-chain instruction layout.
// Admin operations intentionally have no route: deployment scripts own those.
import type { CuratorContractSimulation } from '../app/types';

interface BackendPrepareRequest {
  endpoint: string;
  body: Record<string, unknown>;
}

type PrepareRequest = (review: CuratorContractSimulation) => BackendPrepareRequest;
type PrepareBody = (review: CuratorContractSimulation) => BackendPrepareRequest['body'];

function atEndpoint(endpoint: string, body: PrepareBody = () => ({})): PrepareRequest {
  return (review) => ({ endpoint, body: body(review) });
}

const pauseOptions: PrepareBody = (review) => ({
  deposits: optionalArgBool(review, 'deposits'),
  redemptions: optionalArgBool(review, 'redemptions'),
});
const whitelistOwner: PrepareBody = (review) => ({ ownerAddress: requiredArgValue(review, 'owner') });
const targetVtoken: PrepareBody = (review) => ({ targetVtokenAccount: requiredAccountValue(review, 'target_vtoken') });
const snapshot: PrepareBody = (review) => ({ snapshotAddress: requiredAccountValue(review, 'snapshot') });
const addToSnapshot: PrepareBody = (review) => ({
  ...snapshot(review),
  proposalAddresses: requiredPubkeyListArg(review, 'proposal_addresses'),
});
const settleFromSnapshot: PrepareBody = (review) => ({
  ...snapshot(review),
  proposalAddress: requiredAccountValue(review, 'proposal'),
});

function createSnapshot(review: CuratorContractSimulation) {
  const proposalAddresses = review.batchProposalAddresses?.filter(Boolean);
  const combined = review.operation === 'create-and-add-deposit-snapshot' || review.operation === 'create-and-add-redemption-snapshot';
  if (combined && !proposalAddresses?.length) {
    throw new Error('Select at least one request before creating the batch snapshot.');
  }
  return {
    snapshotId: requiredArgValue(review, 'snapshot_id'),
    ...(proposalAddresses?.length ? { proposalAddresses } : {}),
  };
}

// Each supported operation has one endpoint and one request builder. The endpoint
// names are an API contract; several intentionally differ from the program names.
const PREPARE_REQUESTS: Record<string, PrepareRequest> = {
  pause: atEndpoint('proxy/pause', pauseOptions),
  resume: atEndpoint('proxy/resume', pauseOptions),
  update_vault_config: atEndpoint('proxy/update-vault-config', (review) => ({
    complianceAuthority: optionalConfigArgValue(review, 'compliance_authority'),
    minInvestment: optionalConfigArgValue(review, 'min_investment'),
    entryFeeBps: optionalConfigArgU16(review, 'entry_fee_bps'),
    exitFeeBps: optionalConfigArgU16(review, 'exit_fee_bps'),
    priceToleranceBps: optionalConfigArgU16(review, 'price_tolerance_bps'),
    feeRecipient: optionalOverriddenAccountValue(review, 'fee_recipient'),
    offrampDestination: optionalOverriddenAccountValue(review, 'offramp_destination'),
    oracleWrapper: optionalOracleWrapperUpdate(review),
  })),
  add_to_vtoken_whitelist: atEndpoint('proxy/add-to-vtoken-whitelist', whitelistOwner),
  remove_from_vtoken_whitelist: atEndpoint('proxy/remove-from-vtoken-whitelist', whitelistOwner),
  freeze_vtoken_account: atEndpoint('proxy/freeze-vtoken-account', targetVtoken),
  thaw_vtoken_account: atEndpoint('proxy/thaw-vtoken-account', targetVtoken),
  transfer_to_tokenizer: (review) => {
    const proposals = review.batchProposalAddresses;
    return proposals && proposals.length > 1
      ? { endpoint: 'proxy/transfer-to-tokenizer-batch', body: { proposalAddresses: proposals } }
      : { endpoint: 'proxy/transfer-to-tokenizer', body: { proposalAddress: requiredAccountValue(review, 'proposal') } };
  },
  reject_investment: atEndpoint('proxy/reject-investment', (review) => ({
    proposalAddress: requiredAccountValue(review, 'proposal'),
    investorAddress: requiredAccountValue(review, 'investor'),
    investorUsdcAccount: requiredAccountValue(review, 'investor_stablecoin'),
  })),
  settle_investment: atEndpoint('proxy/settle-investment', (review) => ({
    proposalAddress: requiredAccountValue(review, 'proposal'),
    investorVtokens: optionalArgU64(review, 'investor_vtokens', { overridesOnly: true }),
    depositSnapshotAddress: optionalOverriddenAccountValue(review, 'deposit_snapshot'),
  })),
  settle_redemption: atEndpoint('proxy/settle-redemption', (review) => ({
    proposalAddress: requiredAccountValue(review, 'proposal'),
    grossStablecoin: optionalArgU64(review, 'gross_stablecoin', { overridesOnly: true }),
    redemptionSnapshotAddress: optionalOverriddenAccountValue(review, 'redemption_snapshot'),
  })),
  cancel_redemption_proposal: atEndpoint('proxy/cancel-redemption-proposal', (review) => ({
    proposalAddress: requiredAccountValue(review, 'proposal'),
    investorAddress: requiredAccountValue(review, 'investor'),
    investorVtokenAccount: requiredAccountValue(review, 'investor_vtoken'),
  })),
  offset_deposit_redemption: atEndpoint('proxy/match-deposit-redemption', (review) => ({
    depositProposalAddress: requiredAccountValue(review, 'deposit_proposal'),
    redemptionProposalAddress: requiredAccountValue(review, 'redemption_proposal'),
    depositorAddress: requiredAccountValue(review, 'depositor'),
    redeemerAddress: requiredAccountValue(review, 'redeemer'),
    depositorVtokenAccount: requiredAccountValue(review, 'depositor_vtoken'),
    redeemerUsdcAccount: requiredAccountValue(review, 'redeemer_stablecoin'),
    stablecoinAmount: requiredArgValue(review, 'stablecoin_amount'),
    depositSnapshotAddress: optionalOverriddenAccountValue(review, 'deposit_snapshot'),
    redemptionSnapshotAddress: optionalOverriddenAccountValue(review, 'redemption_snapshot'),
  })),
  create_deposit_snapshot: atEndpoint('proxy/create-deposit-snapshot', createSnapshot),
  create_redemption_snapshot: atEndpoint('proxy/create-redemption-snapshot', createSnapshot),
  add_to_deposit_snapshot: atEndpoint('proxy/add-to-deposit-snapshot', addToSnapshot),
  add_to_redemption_snapshot: atEndpoint('proxy/add-to-redemption-snapshot', addToSnapshot),
  seal_deposit_snapshot: atEndpoint('proxy/seal-deposit-snapshot', snapshot),
  seal_snapshot: atEndpoint('proxy/seal-redemption-snapshot', snapshot),
  set_deposit_snapshot_totals: atEndpoint('proxy/price-deposit-snapshot', (review) => ({
    ...snapshot(review),
    totalVtokensToMint: requiredArgValue(review, 'total_vtokens_to_mint'),
  })),
  set_redemption_snapshot_totals: atEndpoint('proxy/price-redemption-snapshot', (review) => ({
    ...snapshot(review),
    totalGrossStablecoin: requiredArgValue(review, 'total_gross_stablecoin'),
  })),
  settle_from_deposit_snapshot: atEndpoint('proxy/settle-deposit-snapshot', settleFromSnapshot),
  settle_from_snapshot: atEndpoint('proxy/settle-redemption-snapshot', settleFromSnapshot),
  finalize_deposit_snapshot: atEndpoint('proxy/finalize-deposit-snapshot', snapshot),
  finalize_redemption_snapshot: atEndpoint('proxy/finalize-redemption-snapshot', snapshot),
  discard_deposit_snapshot: atEndpoint('proxy/discard-deposit-snapshot', snapshot),
  discard_redemption_snapshot: atEndpoint('proxy/discard-redemption-snapshot', snapshot),
  engage_emergency_stop: atEndpoint('proxy/engage-emergency-stop'),
  lift_emergency_stop: atEndpoint('proxy/lift-emergency-stop'),
};

export function supportsCuratorOperation(instructionName: string): boolean {
  return Object.prototype.hasOwnProperty.call(PREPARE_REQUESTS, instructionName);
}

export function backendPrepareRequest(walletAddress: string, review: CuratorContractSimulation): BackendPrepareRequest {
  if (!supportsCuratorOperation(review.instructionName)) {
    throw new Error('This operation is not yet supported by the backend transaction builder.');
  }
  const request = PREPARE_REQUESTS[review.instructionName](review);
  return { endpoint: request.endpoint, body: { walletAddress, ...request.body } };
}

function optionalArgValue(simulation: CuratorContractSimulation, name: string, options: { overridesOnly?: boolean } = {}) {
  const arg = simulation.args.find((candidate) => candidate.name === name || candidate.name === `params.${name}`);
  if (!arg || (options.overridesOnly && arg.source !== 'override')) return undefined;

  const value = arg.value.trim();
  if (!value || value === 'sample') return undefined;
  return value;
}

function requiredArgValue(simulation: CuratorContractSimulation, name: string) {
  const value = optionalArgValue(simulation, name);
  if (!value) throw new Error(`${name} is required before preparing this transaction.`);
  return value;
}

function requiredPubkeyListArg(simulation: CuratorContractSimulation, name: string) {
  const value = requiredArgValue(simulation, name);
  const addresses = value
    .split(/[\s,]+/)
    .map((address) => address.trim())
    .filter(Boolean);
  if (!addresses.length) throw new Error(`${name} must include at least one account.`);
  return addresses;
}

function requiredAccountValue(simulation: CuratorContractSimulation, name: string) {
  const account = simulation.accounts.find((candidate) => candidate.name === name);
  const value = account?.address.trim();
  if (
    !value ||
    value.includes('required') ||
    value.includes('requires selected') ||
    value.includes('from vault/proposal context') ||
    account?.source.includes('requires selected') ||
    account?.source.includes('runtime account') ||
    account?.source.includes('operator input')
  ) {
    throw new Error(`${name} account is required before preparing this transaction.`);
  }
  return value;
}

function optionalOverriddenAccountValue(simulation: CuratorContractSimulation, name: string) {
  const account = simulation.accounts.find((candidate) => candidate.name === name);
  if (!account || account.source !== 'override') return undefined;
  return requiredAccountValue(simulation, name);
}

function optionalConfigArgValue(simulation: CuratorContractSimulation, name: string) {
  return optionalArgValue(simulation, name, { overridesOnly: true });
}

function optionalOracleWrapperUpdate(simulation: CuratorContractSimulation) {
  const oracleWrapperConfig = optionalConfigArgValue(simulation, 'oracle_wrapper.oracle_wrapper_config');
  const priceFeed = optionalConfigArgValue(simulation, 'oracle_wrapper.price_feed');
  const assetType = optionalConfigArgValue(simulation, 'oracle_wrapper.asset_type');
  const account = optionalOverriddenAccountValue(simulation, 'oracle_wrapper_config');
  if ([oracleWrapperConfig, priceFeed, assetType, account].every((value) => value === undefined)) {
    return undefined;
  }
  if (!oracleWrapperConfig || !priceFeed || !assetType || !account) {
    throw new Error('Oracle updates require a wrapper config, price feed, and asset together.');
  }
  if (account !== oracleWrapperConfig) {
    throw new Error('The oracle wrapper account must match the new wrapper config.');
  }
  if (assetType !== 'VToken' && assetType !== 'StableCoin') {
    throw new Error('Oracle asset must be VToken or StableCoin.');
  }
  return { oracleWrapperConfig, priceFeed, assetType: assetType === 'VToken' ? 'vtoken' : 'stablecoin' };
}

function optionalConfigArgU16(simulation: CuratorContractSimulation, name: string) {
  const value = optionalConfigArgValue(simulation, name);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65_535) {
    throw new Error(`${name} must be an unsigned 16-bit integer.`);
  }
  return parsed;
}

function optionalArgU64(simulation: CuratorContractSimulation, name: string, options: { overridesOnly?: boolean } = {}) {
  const value = optionalArgValue(simulation, name, options);
  if (value === undefined) return undefined;
  try {
    const parsed = BigInt(value);
    if (parsed < 0n || parsed > 18_446_744_073_709_551_615n) throw new Error();
  } catch {
    throw new Error(`${name} must be an unsigned 64-bit integer.`);
  }
  return value;
}

function optionalArgBool(simulation: CuratorContractSimulation, name: string) {
  const value = optionalArgValue(simulation, name);
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`${name} must be true or false.`);
}
