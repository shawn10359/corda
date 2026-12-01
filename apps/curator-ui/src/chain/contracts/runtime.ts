// Public deployment configuration and the single cached backend config request.

export function envValue(name: string): string {
  const env = import.meta.env as Record<string, string | undefined>;
  return (env[name] ?? '').trim();
}

interface PublicCuratorRuntimeConfig {
  solanaRpcUrl: string;
  vaultProgramId: string;
  rbacProgramId: string;
  oracleWrapperProgramId: string;
  vaultAddress: string;
  vaultId: string;
  backendSigningWhitelistAddress: string;
  /**
   * The multisig each operation is proposed to, keyed by instruction name
   * (snake_case, as `CuratorContractSimulation.instructionName` carries it).
   * Empty where this deployment signs curator operations directly.
   */
  squads: Record<string, SquadsRuntimeConfig>;
  /** Minutes between settlement cut-offs, or null for the daily schedule. */
  cutoffIntervalMinutes: number | null;
}

/**
 * The multisig one curator operation is proposed to.
 *
 * `vault` is the address rbac authorizes and `proposer` the wallet that signs the
 * proposal — two different things, and the reason this is reported rather than
 * derived: the UI has to ask the proposer for a signature while checking the
 * permission against the vault.
 */
export interface SquadsRuntimeConfig {
  multisig: string;
  vaultIndex: number;
  vault: string;
  proposer: string;
  /**
   * Approvals a proposal needs, as the multisig held it when this config was
   * fetched. The fallback for anything without a live read behind it — a single
   * proposal carries its own threshold from the API. Null when the backend could
   * not read it; the signing flow works without it, only the "ready to execute"
   * distinction is lost.
   */
  threshold: number | null;
}

let publicRuntimeConfig: PublicCuratorRuntimeConfig | null = null;

let publicRuntimeConfigRequest: Promise<PublicCuratorRuntimeConfig | null> | null = null;

function cleanConfigValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function publicRuntimeConfigValue(name: string): string {
  if (!publicRuntimeConfig) return '';
  if (name === 'VITE_SOLANA_RPC_URL') return publicRuntimeConfig.solanaRpcUrl;
  if (name === 'VITE_VAULT_PROGRAM_ID') return publicRuntimeConfig.vaultProgramId;
  if (name === 'VITE_RBAC_PROGRAM_ID') return publicRuntimeConfig.rbacProgramId;
  if (name === 'VITE_ORACLE_WRAPPER_PROGRAM_ID') return publicRuntimeConfig.oracleWrapperProgramId;
  if (name === 'VITE_VAULT_ADDRESS') return publicRuntimeConfig.vaultAddress;
  if (name === 'VITE_VAULT_ID') return publicRuntimeConfig.vaultId;
  return '';
}

export function configuredValue(name: string, fallback = ''): string {
  return publicRuntimeConfigValue(name) || envValue(name) || fallback;
}

/**
 * The multisig, or null where operations are signed directly.
 *
 * Null is the normal case and every caller has to handle it: an operation is routed
 * through a multisig one instruction at a time, so a deployment that proposes its
 * `pause` may still sign its config changes with a custody wallet.
 */
export function getSquadsConfig(instructionName: string): SquadsRuntimeConfig | null {
  return publicRuntimeConfig?.squads?.[instructionName] ?? null;
}

export function parseSquadsConfigMap(value: unknown): Record<string, SquadsRuntimeConfig> {
  if (!value || typeof value !== 'object') return {};
  const entries = Object.entries(value as Record<string, unknown>)
    .map(([instruction, entry]) => [instruction, parseSquadsEntry(entry)] as const)
    .filter((pair): pair is readonly [string, SquadsRuntimeConfig] => pair[1] !== null);
  return Object.fromEntries(entries);
}

function parseSquadsEntry(value: unknown): SquadsRuntimeConfig | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const multisig = cleanConfigValue(raw.multisig);
  const vault = cleanConfigValue(raw.vault);
  const proposer = cleanConfigValue(raw.proposer);
  // A partial entry is a misconfigured backend, and treating it as "no multisig"
  // would quietly send the operation down the direct-signing path instead.
  if (!multisig || !vault || !proposer) return null;
  return {
    multisig,
    vaultIndex: typeof raw.vaultIndex === 'number' ? raw.vaultIndex : 0,
    vault,
    proposer,
    threshold: typeof raw.threshold === 'number' ? raw.threshold : null,
  };
}

export function getBackendSigningConfig() {
  return {
    whitelistAddress: publicRuntimeConfig?.backendSigningWhitelistAddress ?? '',
  };
}

/** Minutes between settlement cut-offs, or null for the daily schedule or before the config loads. */
export function getCutoffIntervalMinutes(): number | null {
  return publicRuntimeConfig?.cutoffIntervalMinutes ?? null;
}

export function isPublicCuratorRuntimeConfigLoaded(): boolean {
  return publicRuntimeConfig !== null;
}

export function isLocalSolanaRpc(rpcUrl: string): boolean {
  return rpcUrl.includes('127.0.0.1') || rpcUrl.includes('localhost');
}

export function getCuratorBackendUrl(): string {
  return envValue('VITE_CURATOR_BACKEND_URL').replace(/\/$/, '');
}

export function curatorBackendPath(path: string): string {
  return `${getCuratorBackendUrl()}${path}`;
}

export async function loadPublicCuratorRuntimeConfig(): Promise<PublicCuratorRuntimeConfig | null> {
  if (publicRuntimeConfig) return publicRuntimeConfig;
  if (publicRuntimeConfigRequest) return publicRuntimeConfigRequest;

  publicRuntimeConfigRequest = fetch(curatorBackendPath('/api/curator/config'), {
    headers: { Accept: 'application/json' },
  })
    .then(async (response) => {
      if (!response.ok) throw new Error(`Curator config unavailable (${response.status})`);
      const payload = (await response.json()) as Record<string, unknown>;
      const next = {
        solanaRpcUrl: cleanConfigValue(payload.solanaRpcUrl),
        vaultProgramId: cleanConfigValue(payload.vaultProgramId),
        rbacProgramId: cleanConfigValue(payload.rbacProgramId),
        oracleWrapperProgramId: cleanConfigValue(payload.oracleWrapperProgramId),
        vaultAddress: cleanConfigValue(payload.vaultAddress),
        vaultId: cleanConfigValue(payload.vaultId),
        backendSigningWhitelistAddress: cleanConfigValue(payload.backendSigningWhitelistAddress),
        squads: parseSquadsConfigMap(payload.squads),
        // The backend only reports a positive whole number.
        cutoffIntervalMinutes: typeof payload.cutoffIntervalMinutes === 'number' ? payload.cutoffIntervalMinutes : null,
      };
      if (!next.solanaRpcUrl || !next.vaultProgramId || !next.rbacProgramId || !next.oracleWrapperProgramId || !next.vaultAddress) {
        throw new Error('Curator config response is missing required fields.');
      }
      publicRuntimeConfig = next;
      return publicRuntimeConfig;
    })
    .catch(() => null)
    .finally(() => {
      publicRuntimeConfigRequest = null;
    });

  return publicRuntimeConfigRequest;
}

export function getCuratorRpcUrl(): string {
  return configuredValue('VITE_SOLANA_RPC_URL', envValue('PUBLIC_SOLANA_RPC_URL') || 'http://127.0.0.1:8899');
}

export function getCuratorNetwork(): string {
  const rpcUrl = getCuratorRpcUrl();
  if (rpcUrl.includes('devnet')) return 'devnet';
  if (rpcUrl.includes('mainnet')) return 'mainnet';
  return 'localnet';
}

export function getConfiguredVaultProgramId(): string {
  return configuredValue('VITE_VAULT_PROGRAM_ID', envValue('PUBLIC_VAULT_PROGRAM_ID'));
}

export function getCuratorVaultId(): bigint {
  const raw = configuredValue('VITE_VAULT_ID', envValue('PUBLIC_VAULT_ID') || '1');
  try {
    return BigInt(raw);
  } catch {
    return 1n;
  }
}

export function getRbacProgramId(): string {
  return configuredValue('VITE_RBAC_PROGRAM_ID', envValue('PUBLIC_RBAC_PROGRAM_ID'));
}

export function getOracleWrapperProgramId(): string {
  return configuredValue('VITE_ORACLE_WRAPPER_PROGRAM_ID', envValue('PUBLIC_ORACLE_WRAPPER_PROGRAM_ID'));
}
