// Read current Vault configuration, oracle prices, and whitelist markers.
import {
  configuredValue,
  getCuratorNetwork,
  getConfiguredVaultProgramId,
  getCuratorRpcUrl,
  getCuratorVaultId,
  getOracleWrapperProgramId,
  loadPublicCuratorRuntimeConfig,
} from './runtime';
import { ZERO_PUBKEY, getCuratorVaultAddress } from './addresses';
import type { CuratorContractState, CuratorVaultConfigState } from '../../app/types';
import { decodeVaultAccount, decodePriceFeed } from './accounts';
import { fetchTokenLabels } from './tokenMetadata';
import { Buffer } from 'buffer';
import { Connection, PublicKey } from '@solana/web3.js';

export interface CuratorOraclePrice {
  vtokenPriceRaw: string;
  stablecoinPriceRaw: string;
  priceRaw: string;
  vtokenPrice: number;
  stablecoinPrice: number;
  price: number;
  fetchedAt: string;
}

const PRICE_PRECISION = 1_000_000n;
const VAULT_READ_TIMEOUT_MS = 5_000;

function decodeVaultConfig(data: Buffer, vault: string): CuratorVaultConfigState {
  let account;
  try {
    account = decodeVaultAccount('vault', data);
  } catch (error) {
    throw new Error(`Unable to decode vault account ${vault}: ${error instanceof Error ? error.message : String(error)}`);
  }

  return {
    exists: true,
    source: 'program',
    vault,
    vaultId: account.vaultId.toString(),
    authority: account.authority.toBase58(),
    complianceAuthority: account.complianceAuthority.toBase58(),
    stablecoinMint: account.stablecoinMint.toBase58(),
    vtokenMint: account.vtokenMint.toBase58(),
    stablecoinVault: account.stablecoinVault.toBase58(),
    vtokenVault: account.vtokenVault.toBase58(),
    feeRecipient: account.feeRecipient.toBase58(),
    offboardDestination: account.offrampDestination.toBase58(),
    oracleWrapperProgram: getOracleWrapperProgramId(),
    vtokenOracleWrapperConfig: account.vtokenOracleWrapperConfig.toBase58(),
    vtokenPriceFeed: account.vtokenPriceFeed.toBase58(),
    stablecoinOracleWrapperConfig: account.stablecoinOracleWrapperConfig.toBase58(),
    stablecoinPriceFeed: account.stablecoinPriceFeed.toBase58(),
    minInvestment: account.minInvestment.toString(),
    entryFeeBps: account.entryFeeBps,
    exitFeeBps: account.exitFeeBps,
    priceToleranceBps: account.priceToleranceBps,
    depositsPaused: account.depositsPaused !== 0,
    redemptionsPaused: account.redemptionsPaused !== 0,
    emergencyStop: account.emergencyStop !== 0,
    refreshedAt: new Date().toISOString(),
  };
}

export type CuratorWhitelistEntryStatus = 'whitelisted' | 'not-whitelisted' | 'invalid-config' | 'rpc-offline';

export interface CuratorWhitelistEntryState {
  owner: string;
  vault: string;
  vtokenMint: string;
  whitelistEntry: string;
  status: CuratorWhitelistEntryStatus;
  message: string;
  lamports?: number;
  dataBytes?: number;
  refreshedAt: string;
}

export async function loadCuratorWhitelistEntryState(owner: string, vaultConfig?: CuratorVaultConfigState): Promise<CuratorWhitelistEntryState> {
  await loadPublicCuratorRuntimeConfig();

  const refreshedAt = new Date().toISOString();
  const vault = vaultConfig?.vault || getCuratorVaultAddress();
  const rpcUrl = getCuratorRpcUrl();
  const programId = getConfiguredVaultProgramId();
  const vtokenMint = vaultConfig?.vtokenMint || configuredValue('VITE_VTOKEN_MINT');
  const base = {
    owner,
    vault,
    vtokenMint,
    whitelistEntry: '',
    refreshedAt,
  };

  let ownerKey: PublicKey;
  let mintKey: PublicKey;
  let programKey: PublicKey;
  try {
    ownerKey = new PublicKey(owner);
    mintKey = new PublicKey(vtokenMint);
    programKey = new PublicKey(programId);
  } catch {
    return {
      ...base,
      status: 'invalid-config',
      message: 'Valid owner, EPIC token mint, and vault program addresses are required before checking whitelist status.',
    };
  }

  const whitelistEntry = PublicKey.findProgramAddressSync(
    [Buffer.from('vault_whitelist_entry'), mintKey.toBuffer(), ownerKey.toBuffer()],
    programKey
  )[0].toBase58();

  try {
    const connection = new Connection(rpcUrl, 'confirmed');
    const timeout = new Promise<'timeout'>((resolve) => {
      window.setTimeout(() => resolve('timeout'), 1200);
    });
    const info = await Promise.race([connection.getAccountInfo(new PublicKey(whitelistEntry), 'confirmed'), timeout]);

    if (info === 'timeout') {
      return {
        ...base,
        owner: ownerKey.toBase58(),
        whitelistEntry,
        status: 'rpc-offline',
        message: 'RPC did not return the whitelist marker before the status check timed out.',
      };
    }

    if (!info) {
      return {
        ...base,
        owner: ownerKey.toBase58(),
        whitelistEntry,
        status: 'not-whitelisted',
        message: 'No whitelist marker exists for this owner. Curator approval can create it.',
      };
    }

    if (!info.owner.equals(programKey)) {
      return {
        ...base,
        owner: ownerKey.toBase58(),
        whitelistEntry,
        status: 'invalid-config',
        lamports: info.lamports,
        dataBytes: info.data.length,
        message: 'The derived whitelist address exists but is not owned by the configured vault program.',
      };
    }

    return {
      ...base,
      owner: ownerKey.toBase58(),
      whitelistEntry,
      status: 'whitelisted',
      lamports: info.lamports,
      dataBytes: info.data.length,
      message: 'Whitelist marker exists on chain. No add transaction is needed for this owner.',
    };
  } catch {
    return {
      ...base,
      owner: ownerKey.toBase58(),
      whitelistEntry,
      status: 'rpc-offline',
      message: 'Unable to read the whitelist marker from the configured Solana RPC.',
    };
  }
}

export async function loadCuratorContractState(previous?: CuratorContractState): Promise<CuratorContractState> {
  await loadPublicCuratorRuntimeConfig();

  const programId = getConfiguredVaultProgramId();
  const vaultId = getCuratorVaultId().toString();
  const vaultPda = getCuratorVaultAddress();
  const rpcUrl = getCuratorRpcUrl();
  const vaultKey = new PublicKey(vaultPda);
  const programKey = new PublicKey(programId);
  const base: CuratorContractState = {
    network: getCuratorNetwork(),
    rpcUrl,
    programId,
    vaultId,
    vaultPda,
    vaultAccountStatus: 'checking',
    lastCheckedAt: new Date().toISOString(),
    lastSimulation: previous?.lastSimulation,
  };

  const connection = new Connection(rpcUrl, 'confirmed');
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error(`Timed out reading vault account ${vaultPda}.`)), VAULT_READ_TIMEOUT_MS);
    });
    const info = await Promise.race([connection.getAccountInfo(vaultKey, 'confirmed'), timeout]);
    if (!info) {
      throw new Error(`Vault account ${vaultPda} was not found on the configured Solana RPC.`);
    }
    if (!info.owner.equals(programKey)) {
      throw new Error(`Vault account ${vaultPda} is not owned by the configured vault program ${programId}.`);
    }
    const vaultConfig = decodeVaultConfig(Buffer.from(info.data), vaultPda);
    const [vtokenLabel, stablecoinLabel] = await fetchTokenLabels(connection, [
      new PublicKey(vaultConfig.vtokenMint),
      new PublicKey(vaultConfig.stablecoinMint),
    ]);
    return {
      ...base,
      vaultAccountStatus: 'initialized',
      vaultLamports: info.lamports,
      vaultDataBytes: info.data.length,
      vaultConfig: { ...vaultConfig, vtokenLabel, stablecoinLabel },
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Read the two oracle-wrapper price-feed accounts pinned in the live vault.
 * Settlement uses this same ratio on-chain, so the curator flow should show
 * the value that the transaction will validate against instead of relying on
 * an indexed price event or demo state.
 */
export async function loadCuratorOraclePrice(vaultConfig?: CuratorVaultConfigState): Promise<CuratorOraclePrice | null> {
  const vtokenFeed = vaultConfig?.vtokenPriceFeed?.trim();
  const stablecoinFeed = vaultConfig?.stablecoinPriceFeed?.trim();
  if (!vtokenFeed || !stablecoinFeed || vtokenFeed === ZERO_PUBKEY || stablecoinFeed === ZERO_PUBKEY) return null;

  try {
    const connection = new Connection(getCuratorRpcUrl(), 'confirmed');
    const accounts = await connection.getMultipleAccountsInfo([new PublicKey(vtokenFeed), new PublicKey(stablecoinFeed)], 'confirmed');
    const readPrice = (data: Buffer | Uint8Array | null | undefined): bigint | null => {
      if (!data) return null;
      const price = BigInt(decodePriceFeed(Buffer.from(data)).price.toString());
      return price > 0n ? price : null;
    };
    const vtokenPriceRaw = readPrice(accounts[0]?.data);
    const stablecoinPriceRaw = readPrice(accounts[1]?.data);
    if (!vtokenPriceRaw || !stablecoinPriceRaw) return null;

    const priceRaw = (vtokenPriceRaw * PRICE_PRECISION) / stablecoinPriceRaw;
    if (priceRaw <= 0n) return null;

    return {
      vtokenPriceRaw: vtokenPriceRaw.toString(),
      stablecoinPriceRaw: stablecoinPriceRaw.toString(),
      priceRaw: priceRaw.toString(),
      vtokenPrice: Number(vtokenPriceRaw) / Number(PRICE_PRECISION),
      stablecoinPrice: Number(stablecoinPriceRaw) / Number(PRICE_PRECISION),
      price: Number(priceRaw) / Number(PRICE_PRECISION),
      fetchedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}
