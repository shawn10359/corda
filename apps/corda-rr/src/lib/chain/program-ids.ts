/* ══════════════════════════════════════════════════════════════
   ON-CHAIN PROGRAM IDS
   ------------------------------------------------------------
   Source of truth: corda-protocol-mvp/Anchor.toml [programs.*].
   These are localnet/devnet IDs. Override per environment via
   VAULT_PROGRAM_ID / PUBLIC_VAULT_PROGRAM_ID so a redeploy doesn't
   need a code change. Keep in sync with the vendored IDL in ./idl/vault.json.
   ══════════════════════════════════════════════════════════════ */

import { PublicKey } from '@solana/web3.js';
import { runtimeEnv } from '@/lib/runtime-env';

/** Default IDs from Anchor.toml [programs.localnet]. */
export const DEFAULT_PROGRAM_IDS = {
  vault: 'EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa',
  oracleWrapper: 'HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob',
} as const;

function runtimeEnvValue(names: string[]): string | undefined {
  for (const name of names) {
    const value = runtimeEnv(name);
    if (value) return value;
  }
  return undefined;
}

function publicConfigValue(buildValue: string | undefined, runtimeNames: string[]): string {
  return (runtimeEnvValue(runtimeNames) ?? buildValue ?? '').trim();
}

/**
 * Resolve a program ID, preferring a runtime env override when present (server
 * process.env or browser window.ENV), then the client-safe Vite build-time
 * value, then the Anchor.toml default.
 */
function resolveId(envValue: string | undefined, runtimeNames: string[], fallback: string): PublicKey {
  const raw = publicConfigValue(envValue, runtimeNames);
  return new PublicKey(raw || fallback);
}

export function getVaultProgramId(): PublicKey {
  return resolveId(import.meta.env.PUBLIC_VAULT_PROGRAM_ID, ['VAULT_PROGRAM_ID', 'PUBLIC_VAULT_PROGRAM_ID'], DEFAULT_PROGRAM_IDS.vault);
}

/**
 * The vault pins the oracle wrapper to a compile-time `oracle_wrapper::ID`, so
 * this is not read from the vault account — it must match the program the vault
 * was built against.
 */
export function getOracleWrapperProgramId(): PublicKey {
  return resolveId(
    import.meta.env.PUBLIC_ORACLE_WRAPPER_PROGRAM_ID,
    ['ORACLE_WRAPPER_PROGRAM_ID', 'PUBLIC_ORACLE_WRAPPER_PROGRAM_ID'],
    DEFAULT_PROGRAM_IDS.oracleWrapper
  );
}

/**
 * The vault is a PDA seeded by a numeric vault_id (see Anchor
 * `initialize_vault`: seeds = [b"vault", vault_id.to_le_bytes()]).
 * It must be supplied by the deployment; there is no safe universal default.
 */
export function getConfiguredVaultId(): string {
  const vaultId = runtimeEnvValue(['VAULT_ID']);
  if (!vaultId) {
    throw new Error('Missing vault id config: set VAULT_ID');
  }
  return vaultId;
}

export function getVaultId(): bigint {
  return BigInt(getConfiguredVaultId());
}
