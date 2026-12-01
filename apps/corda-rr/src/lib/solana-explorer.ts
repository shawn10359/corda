import { runtimeEnv } from '@/lib/runtime-env';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_INDEX = new Map([...BASE58_ALPHABET].map((character, index) => [character, index]));

type SolanaExplorerCluster = 'mainnet-beta' | 'devnet' | 'testnet';

/**
 * Solana transaction signatures are 64-byte values encoded with base58. We
 * validate that shape before offering an explorer link so internal database
 * IDs and abbreviated demo values cannot produce broken Explorer pages.
 */
export function isSolanaTransactionSignature(value: string): boolean {
  if (!value) return false;

  const bytes = [0];
  for (const character of value) {
    let carry = BASE58_INDEX.get(character);
    if (carry === undefined) return false;

    for (let index = 0; index < bytes.length; index += 1) {
      carry += bytes[index] * 58;
      bytes[index] = carry & 0xff;
      carry >>>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>>= 8;
    }
  }

  let encodedZeroes = 0;
  while (value[encodedZeroes] === '1') encodedZeroes += 1;

  let decodedLength = bytes.length;
  while (decodedLength > 0 && bytes[decodedLength - 1] === 0) {
    decodedLength -= 1;
  }
  return decodedLength + encodedZeroes === 64;
}

function explorerCluster(): SolanaExplorerCluster {
  const configured = runtimeEnv('PUBLIC_SOLANA_CLUSTER');
  if (configured === 'mainnet-beta' || configured === 'testnet') {
    return configured;
  }
  return 'devnet';
}

export function solanaExplorerTransactionUrl(signature: string | null | undefined): string | undefined {
  if (!signature || !isSolanaTransactionSignature(signature)) return undefined;

  const cluster = explorerCluster();
  const query = cluster === 'mainnet-beta' ? '' : `?cluster=${cluster}`;
  return `https://explorer.solana.com/tx/${signature}${query}`;
}
