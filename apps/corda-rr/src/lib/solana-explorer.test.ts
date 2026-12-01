import { describe, expect, it } from 'vitest';
import { isSolanaTransactionSignature, solanaExplorerTransactionUrl } from '@/lib/solana-explorer';

const VALID_SIGNATURE = '1'.repeat(64);

describe('Solana Explorer transaction URLs', () => {
  it('builds a devnet URL for a 64-byte base58 transaction signature', () => {
    expect(isSolanaTransactionSignature(VALID_SIGNATURE)).toBe(true);
    expect(solanaExplorerTransactionUrl(VALID_SIGNATURE)).toBe(`https://explorer.solana.com/tx/${VALID_SIGNATURE}?cluster=devnet`);
  });

  it('follows PUBLIC_SOLANA_CLUSTER, which the chart sets per environment', () => {
    process.env.PUBLIC_SOLANA_CLUSTER = 'mainnet-beta';
    expect(solanaExplorerTransactionUrl(VALID_SIGNATURE)).toBe(`https://explorer.solana.com/tx/${VALID_SIGNATURE}`);
    process.env.PUBLIC_SOLANA_CLUSTER = 'testnet';
    expect(solanaExplorerTransactionUrl(VALID_SIGNATURE)).toBe(`https://explorer.solana.com/tx/${VALID_SIGNATURE}?cluster=testnet`);
    delete process.env.PUBLIC_SOLANA_CLUSTER;
  });

  it('does not build a transaction URL for a public key or abbreviated value', () => {
    expect(solanaExplorerTransactionUrl('5AnCXJEF93tWEUjGNe2GDDz6UHgskW1wXkVkVMWwuZCd')).toBeUndefined();
    expect(solanaExplorerTransactionUrl('5Kf7z...abc123')).toBeUndefined();
  });
});
