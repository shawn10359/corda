/* ══════════════════════════════════════════════════════════════
   VAULT ON-CHAIN READS  (server-side, loader-only)
   ------------------------------------------------------------
   Decodes the `Vault` zero-copy account (repr(C), bytemuck) at
   fixed byte offsets. Offsets are derived from the vendored
   src/lib/chain/idl/vault.json (the live corda-protocol-mvp
   build — Vault is 1160 bytes incl. the 8-byte discriminator).

   NOTE: neither price is in the Vault account. Each lives in an
   oracle price-feed account whose pubkey the Vault stores — at
   `vtoken_price_feed` and `stablecoin_price_feed`. We read both
   (Anchor `PriceFeed { price: u64, decimals: u8 }` in local-test mode,
   or the Pyth receiver's `PriceUpdateV2` in pyth mode):
   the vToken's is the NAV, the stablecoin's is the USDC/USD rate the
   portfolio's pending figures are estimated at.

   TVL / target yield still have no on-chain source — they stay mock
   (see INTEGRATION_PLAN.md).

   RPC/read failures and undeployed vaults return null. Conversion
   estimates then remain unavailable rather than using a mock price.
   Deployment config errors, such as
   a missing VAULT_ID, are allowed to throw.
   ══════════════════════════════════════════════════════════════ */

import { createHash } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import type { VaultInfo } from '@/lib/types';
import { getConnection } from '@/lib/chain/connection';
import { deriveVaultPda } from '@/lib/chain/pdas';
import { getOracleWrapperProgramId } from '@/lib/chain/program-ids';
import { fetchTokenLabels } from '@/lib/chain/token-metadata';

// Byte offsets within Vault account data. Every value is the on-chain
// `Vault` field offset + 8 for the Anchor discriminator. Source of truth:
// idl/vault.json `Vault` struct, cross-checked by idl-contract.test.ts
// against packages/vault-core/src/state/vault.rs offset asserts.
export const OFF = {
  minInvestment: 40, // u64, USDC atomic (1e6)
  entryFeeBps: 240, // u16
  exitFeeBps: 242, // u16
  depositsPaused: 261, // u8 (0 = open)
  redemptionsPaused: 262, // u8 (0 = open)
  emergencyStop: 263, // u8 (0 = active)
  complianceAuthority: 312, // pubkey
  stablecoinMint: 344,
  vtokenMint: 376,
  stablecoinVault: 408,
  vtokenVault: 440,
  // Oracle bundle — the program's `resolve_price` walks both (config, feed)
  // pairs as remaining_accounts when no DepositSnapshot is supplied. Needed
  // by `create_redemption_proposal` (which prices vTokens at proposal time)
  // and `settle_investment` (the single-tx settle path used by curate.mjs).
  vtokenOracleWrapperConfig: 536,
  vtokenPriceFeed: 568,
  stablecoinOracleWrapperConfig: 600,
  stablecoinPriceFeed: 632,
} as const;

// Oracle PriceFeed account: 8-byte Anchor disc + price(u64) + decimals(u8).
const PF = { price: 8, decimals: 16 } as const;

const USDC_ATOMIC = 1_000_000;
const PUBKEY_LEN = 32;
/** The highest byte we read is OFF.stablecoinPriceFeed + PUBKEY_LEN. */
const MIN_VAULT_LEN = OFF.stablecoinPriceFeed + PUBKEY_LEN;
const MIN_FEED_LEN = 17;

// Anchor's account discriminator, derived rather than transcribed. The
// oracle accounts a vault points at are all owned by the same program and
// several are larger than a PriceFeed, so a length check alone will happily
// decode the wrong one into a plausible-looking u64 price.
const PRICE_FEED_DISC = createHash('sha256').update('account:PriceFeed').digest().subarray(0, 8);

// In pyth mode the vault points straight at the Pyth receiver's
// PriceUpdateV2 account. Layout after the disc (as pyth_min decodes it):
// write_authority(32), verification_level (1 byte if Full = 0x01, else 2),
// then feed_id(32), price(i64), conf(u64), exponent(i32).
const PYTH_PRICE_UPDATE_DISC = createHash('sha256').update('account:PriceUpdateV2').digest().subarray(0, 8);
const PYTH_VERIFICATION_LEVEL = 8 + 32;
const PYTH_FULL = 0x01;

export interface VaultChainState {
  /** Vault PDA on chain — `[vault, vault_id]` under VAULT_PROGRAM_ID. */
  vaultAddress: string;
  /** From the oracle price feed; null when the feed is unreadable. */
  vtokenPrice: number | null;
  /** USDC/USD from the stablecoin oracle feed; null when that feed is
   *  unreadable. Callers that show a USD figure estimated at this rate should
   *  fall back to the unconverted amount rather than to nothing. */
  stablecoinPrice: number | null;
  /** Each mint's Metaplex symbol, or its name when it has none; null when the
   *  mint has no metadata account, which leaves the caller's label in place. */
  vtokenLabel: string | null;
  stablecoinLabel: string | null;
  minDeposit: number;
  entryFeeBps: number;
  exitFeeBps: number;
  depositsPaused: boolean;
  redemptionsPaused: boolean;
  emergencyStop: boolean;
  /** base58 pubkeys needed to build deposit/redemption instructions. */
  complianceAuthority: string;
  stablecoinMint: string;
  vtokenMint: string;
  stablecoinVault: string;
  vtokenVault: string;
  /** Oracle accounts the program needs as remaining_accounts on
   *  the price-resolving instructions. */
  oracleWrapperProgram: string;
  vtokenOracleWrapperConfig: string;
  vtokenPriceFeed: string;
  stablecoinOracleWrapperConfig: string;
  stablecoinPriceFeed: string;
}

function dataView(buf: Buffer): DataView {
  return new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
}

/** Decode a Pyth PriceUpdateV2 account → UI price, or null on any issue. */
function decodePythPriceUpdate(data: Buffer): number | null {
  const message = PYTH_VERIFICATION_LEVEL + (data[PYTH_VERIFICATION_LEVEL] === PYTH_FULL ? 1 : 2);
  const priceOff = message + 32;
  const exponentOff = priceOff + 8 + 8;
  if (data.length < exponentOff + 4) return null;
  const dv = dataView(data);
  const price = Number(dv.getBigInt64(priceOff, true));
  const exponent = dv.getInt32(exponentOff, true);
  if (price <= 0) return null;
  return price * 10 ** exponent;
}

/** Decode an oracle price account (wrapper PriceFeed or Pyth
 *  PriceUpdateV2) → UI price, or null when it is neither. */
export function decodePriceAccount(data: Buffer): number | null {
  if (data.length < MIN_FEED_LEN) return null;
  const disc = data.subarray(0, 8);
  if (disc.equals(PYTH_PRICE_UPDATE_DISC)) return decodePythPriceUpdate(data);
  if (!disc.equals(PRICE_FEED_DISC)) return null;
  const dv = dataView(data);
  const price = Number(dv.getBigUint64(PF.price, true));
  const decimals = dv.getUint8(PF.decimals);
  if (price <= 0) return null;
  return price / 10 ** decimals;
}

/** Read an oracle price account → UI price, or null on any issue. */
async function fetchPriceFeed(connection: ReturnType<typeof getConnection>, priceFeed: PublicKey): Promise<number | null> {
  try {
    const info = await connection.getAccountInfo(priceFeed, 'confirmed');
    if (!info) return null;
    return decodePriceAccount(info.data);
  } catch {
    return null;
  }
}

/**
 * Fetch + decode the vault account (+ its oracle price feed).
 * Returns null on RPC/account-read failures so callers can fall back
 * to mock data. Config errors from deriving the vault PDA throw.
 */
export async function fetchVaultChainState(): Promise<VaultChainState | null> {
  const pda = deriveVaultPda();
  try {
    const connection = getConnection();
    const info = await connection.getAccountInfo(pda, 'confirmed');
    if (!info || info.data.length < MIN_VAULT_LEN) return null;

    const data = info.data;
    const dv = dataView(data);
    const pk = (off: number) => new PublicKey(data.subarray(off, off + 32)).toBase58();

    const vtokenMint = new PublicKey(data.subarray(OFF.vtokenMint, OFF.vtokenMint + 32));
    const stablecoinMint = new PublicKey(data.subarray(OFF.stablecoinMint, OFF.stablecoinMint + 32));

    // Both feeds in one round trip — the vault points at each of them, and a
    // page that shows a USD figure needs the pair, not one and then the other.
    const [vtokenPrice, stablecoinPrice, [vtokenLabel, stablecoinLabel]] = await Promise.all([
      fetchPriceFeed(connection, new PublicKey(data.subarray(OFF.vtokenPriceFeed, OFF.vtokenPriceFeed + 32))),
      fetchPriceFeed(connection, new PublicKey(data.subarray(OFF.stablecoinPriceFeed, OFF.stablecoinPriceFeed + 32))),
      fetchTokenLabels(connection, [vtokenMint, stablecoinMint]),
    ]);

    return {
      vaultAddress: pda.toBase58(),
      vtokenPrice,
      stablecoinPrice,
      vtokenLabel,
      stablecoinLabel,
      minDeposit: Number(dv.getBigUint64(OFF.minInvestment, true)) / USDC_ATOMIC,
      entryFeeBps: dv.getUint16(OFF.entryFeeBps, true),
      exitFeeBps: dv.getUint16(OFF.exitFeeBps, true),
      depositsPaused: dv.getUint8(OFF.depositsPaused) !== 0,
      redemptionsPaused: dv.getUint8(OFF.redemptionsPaused) !== 0,
      emergencyStop: dv.getUint8(OFF.emergencyStop) !== 0,
      complianceAuthority: pk(OFF.complianceAuthority),
      stablecoinMint: stablecoinMint.toBase58(),
      vtokenMint: vtokenMint.toBase58(),
      stablecoinVault: pk(OFF.stablecoinVault),
      vtokenVault: pk(OFF.vtokenVault),
      oracleWrapperProgram: getOracleWrapperProgramId().toBase58(),
      vtokenOracleWrapperConfig: pk(OFF.vtokenOracleWrapperConfig),
      vtokenPriceFeed: pk(OFF.vtokenPriceFeed),
      stablecoinOracleWrapperConfig: pk(OFF.stablecoinOracleWrapperConfig),
      stablecoinPriceFeed: pk(OFF.stablecoinPriceFeed),
    };
  } catch {
    return null;
  }
}

/**
 * Overlay chain-derived fields onto a base VaultInfo (the mock).
 * Fields with no on-chain source (name, targetYield, tvl, …) keep the base
 * value. vToken price is only overridden when the oracle feed was
 * readable. Unreadable price feeds leave conversion estimates unavailable.
 */
export function applyChainStateToVault(base: VaultInfo, chain: VaultChainState | null): VaultInfo {
  if (!chain) return { ...base, usdcUsdPrice: null };
  const status: VaultInfo['status'] = chain.emergencyStop ? 'Closed' : chain.depositsPaused || chain.redemptionsPaused ? 'Paused' : 'Active';
  return {
    ...base,
    address: chain.vaultAddress,
    vtokenPrice: chain.vtokenPrice,
    usdcUsdPrice: chain.vtokenPrice === null ? null : chain.stablecoinPrice,
    vtokenName: chain.vtokenLabel ?? base.vtokenName,
    stablecoinName: chain.stablecoinLabel ?? base.stablecoinName,
    minDeposit: chain.minDeposit,
    feePercent: chain.entryFeeBps / 100,
    exitFeePercent: chain.exitFeeBps / 100,
    isRedeemable: !chain.redemptionsPaused && !chain.emergencyStop,
    status,
  };
}
