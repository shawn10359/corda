/* ══════════════════════════════════════════════════════════════
   VAULT WRITE INSTRUCTIONS  (pure, IDL-driven Borsh)
   ------------------------------------------------------------
   Hand-builds the two investor-facing proposal instructions from
   the IDL layout — same manual approach as vault-reads / the event
   catalog, so no Anchor client is pulled into the browser bundle.
   idl/vault.json is symlinked to the generated target/idl, and
   idl-contract.test asserts these constants against it. Layouts:

   create_large_investment_proposal  disc 241,67,208,204,42,3,131,243
     params: CreateProposalParams {
       stablecoin_amount u64, proposal_id u64,
       attestation ComplianceAttestation { expires_at i64, nonce [u8;32] } }

   create_redemption_proposal        disc 145,61,169,177,248,49,166,40
     params: CreateRedemptionParams {
       vtoken_amount u64, proposal_id u64, attestation … }

   The ed25519 attestation pre-instruction MUST sit at index 0 of
   the transaction (the program verifies it via the instructions
   sysvar); these instructions go after it.
   ══════════════════════════════════════════════════════════════ */

import { PublicKey, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY, TransactionInstruction, type AccountMeta } from '@solana/web3.js';

/** Legacy SPL Token program (the vault uses classic SPL Token). */
export const TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');

// The live corda-protocol-mvp build uses 1-byte instruction tags
// (NOT 8-byte Anchor discriminators). From idl/vault.json:
//   create_investment_proposal = [9], create_redemption_proposal = [20].
// idl-contract.test.ts asserts these against the generated IDL.
export const INVESTMENT_DISCRIMINATOR = Uint8Array.from([9]);
export const REDEMPTION_DISCRIMINATOR = Uint8Array.from([20]);

export interface ComplianceAttestation {
  /** ComplianceAttestation.expires_at (i64, unix seconds). */
  expiresAt: bigint;
  /** ComplianceAttestation.nonce ([u8;32]). */
  nonce: Uint8Array;
}

/**
 * Borsh-encode `{ amount u64, proposal_id u64, attestation { i64,
 * [u8;32] } }` prefixed with the program's instruction discriminator
 * (variable length — 1-byte tag in the current build). Exported for
 * unit tests — the byte layout is the on-chain contract.
 */
export function encodeProposalData(discriminator: Uint8Array, amount: bigint, proposalId: bigint, attestation: ComplianceAttestation): Uint8Array {
  if (attestation.nonce.length !== 32) {
    throw new Error('attestation nonce must be 32 bytes');
  }
  const d = discriminator.length;
  // disc + 8 amount + 8 proposalId + 8 expiresAt + 32 nonce
  const out = new Uint8Array(d + 56);
  out.set(discriminator, 0);
  const dv = new DataView(out.buffer);
  dv.setBigUint64(d, amount, true);
  dv.setBigUint64(d + 8, proposalId, true);
  dv.setBigInt64(d + 16, attestation.expiresAt, true);
  out.set(attestation.nonce, d + 24);
  return out;
}

function meta(pubkey: PublicKey, isSigner: boolean, isWritable: boolean): AccountMeta {
  return { pubkey, isSigner, isWritable };
}

export interface DepositAccounts {
  vault: PublicKey;
  proposal: PublicKey;
  /** Funds the proposal PDA. Not the connected wallet — the investor holds no SOL. */
  payer: PublicKey;
  investor: PublicKey;
  investorStablecoin: PublicKey;
  stablecoinVault: PublicKey;
  stablecoinMint: PublicKey;
  vtokenMint: PublicKey;
  whitelistEntry: PublicKey;
  programId: PublicKey;
}

export function buildCreateInvestmentProposalIx(
  accounts: DepositAccounts,
  stablecoinAmount: bigint,
  proposalId: bigint,
  attestation: ComplianceAttestation
): TransactionInstruction {
  const keys: AccountMeta[] = [
    meta(accounts.vault, false, true),
    meta(accounts.proposal, false, true),
    meta(accounts.payer, true, true),
    meta(accounts.investor, true, true),
    meta(accounts.investorStablecoin, false, true),
    meta(accounts.stablecoinVault, false, true),
    meta(accounts.stablecoinMint, false, false),
    meta(accounts.vtokenMint, false, false),
    meta(accounts.whitelistEntry, false, false),
    meta(SYSVAR_INSTRUCTIONS_PUBKEY, false, false),
    meta(TOKEN_PROGRAM_ID, false, false),
    meta(SystemProgram.programId, false, false),
  ];
  return new TransactionInstruction({
    programId: accounts.programId,
    keys,
    data: toNodeBuffer(encodeProposalData(INVESTMENT_DISCRIMINATOR, stablecoinAmount, proposalId, attestation)),
  });
}

export interface RedemptionAccounts {
  vault: PublicKey;
  proposal: PublicKey;
  payer: PublicKey;
  investor: PublicKey;
  vtokenMint: PublicKey;
  investorVtoken: PublicKey;
  vtokenVault: PublicKey;
  stablecoinVault: PublicKey;
  whitelistEntry: PublicKey;
  programId: PublicKey;
  /** Oracle bundle. The on-chain handler's `resolve_price` walks
   *  these as remaining_accounts to fetch the live vToken-in-USDC
   *  price. The pricing CPI reads both the vToken and USDC oracle
   *  feeds; drop either pair and trips `PriceOracleAccountMissing`
   *  (anchor 6033). */
  oracleWrapperProgram: PublicKey;
  vtokenOracleWrapperConfig: PublicKey;
  vtokenPriceFeed: PublicKey;
  stablecoinOracleWrapperConfig: PublicKey;
  stablecoinPriceFeed: PublicKey;
}

export function buildCreateRedemptionProposalIx(
  accounts: RedemptionAccounts,
  vtokenAmount: bigint,
  proposalId: bigint,
  attestation: ComplianceAttestation
): TransactionInstruction {
  const keys: AccountMeta[] = [
    meta(accounts.vault, false, true),
    meta(accounts.proposal, false, true),
    meta(accounts.payer, true, true),
    meta(accounts.investor, true, true),
    meta(accounts.vtokenMint, false, false),
    meta(accounts.investorVtoken, false, true),
    meta(accounts.vtokenVault, false, true),
    meta(accounts.stablecoinVault, false, false),
    meta(accounts.whitelistEntry, false, false),
    meta(SYSVAR_INSTRUCTIONS_PUBKEY, false, false),
    meta(TOKEN_PROGRAM_ID, false, false),
    meta(SystemProgram.programId, false, false),
    // remaining_accounts — the program's `find_account` helper scans
    // by pubkey, so order doesn't matter, but every account it looks
    // for must be present: shared oracle program + both (config, feed)
    // pairs for vToken and USDC.
    meta(accounts.oracleWrapperProgram, false, false),
    meta(accounts.vtokenOracleWrapperConfig, false, false),
    meta(accounts.vtokenPriceFeed, false, false),
    meta(accounts.stablecoinOracleWrapperConfig, false, false),
    meta(accounts.stablecoinPriceFeed, false, false),
  ];
  return new TransactionInstruction({
    programId: accounts.programId,
    keys,
    data: toNodeBuffer(encodeProposalData(REDEMPTION_DISCRIMINATOR, vtokenAmount, proposalId, attestation)),
  });
}

/** web3.js expects a Buffer; wrap without assuming a global Buffer. */
function toNodeBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes);
}
