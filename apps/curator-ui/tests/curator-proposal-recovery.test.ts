import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Connection, Keypair } from '@solana/web3.js';
import { loadCuratorProposals } from '../src/chain/contracts/proposals';

const vault = Keypair.generate().publicKey;
const program = Keypair.generate().publicKey;
const investor = Keypair.generate().publicKey;
const proposal = Keypair.generate().publicKey;
// Wire format from the indexer's CuratorProposalStateDto, forwarded by the backend.
const indexed = {
  id: 'indexed-proposal',
  vault: vault.toBase58(),
  proposal_account: proposal.toBase58(),
  proposal_id: 1,
  investor: investor.toBase58(),
  proposal_type: 'DEPOSIT',
  status: 'OFFRAMPED',
  batch_snapshot_id: 7,
  batch_snapshot_account: null,
  created_signature: 'created-signature',
  offramped_signature: 'offramped-signature',
  settled_signature: null,
  cancelled_signature: null,
  usdc_tx_signature: null,
  deposit_usdc_amount_raw: 150000000,
  redemption_vtoken_amount_raw: null,
  redemption_expected_usdc_raw: null,
  offramped_usdc_raw: 150000000,
  settled_usdc_raw: null,
  settled_vtokens_minted_raw: 123456789,
  settled_vtokens_burned_raw: null,
  settled_vtoken_price_raw: null,
  netted_usdc_raw: 0,
  matched_usdc_raw: 0,
  on_chain_created_timestamp: null,
  on_chain_offramped_timestamp: null,
  on_chain_settlement_timestamp: null,
  on_chain_cancelled_timestamp: null,
  snapshot_sealed_timestamp: null,
  snapshot_finalized_timestamp: null,
  indexer_created_at: null,
  indexer_offramped_at: null,
  indexer_settled_at: null,
  indexer_cancelled_at: null,
  indexer_updated_at: null,
};

function account(data: Buffer) {
  return { data, executable: false, lamports: 1, owner: program };
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (url: string) =>
        new Response(
          JSON.stringify(
            url.endsWith('/config')
              ? {
                  solanaRpcUrl: 'https://api.devnet.solana.com',
                  vaultAddress: vault.toBase58(),
                  vaultProgramId: program.toBase58(),
                  rbacProgramId: program.toBase58(),
                  oracleWrapperProgramId: program.toBase58(),
                  vaultId: '1',
                }
              : { items: [indexed] }
          )
        )
    )
  );
  // InvestmentProposal: settled status with membership in snapshot 7. The
  // indexer still reports OFFRAMPED, as it can immediately after a mint lands.
  const data = Buffer.alloc(143); // Complete account, including fee fields and reserved Vec length.
  data.set([70, 175, 231, 206, 215, 126, 205, 46]);
  data.set(vault.toBytes(), 9);
  data.set(investor.toBytes(), 41);
  data.writeBigUInt64LE(150000000n, 73);
  data[97] = 3;
  data.writeBigUInt64LE(1n, 98);
  data[114] = 1;
  data.writeBigUInt64LE(7n, 115);
  vi.spyOn(Connection.prototype, 'getProgramAccounts')
    .mockResolvedValueOnce([{ pubkey: proposal, account: account(data) }])
    .mockResolvedValueOnce([]);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('proposal recovery from RPC and indexer', () => {
  it('restores a confirmed mint and retains the open batch when the indexer lags', async () => {
    const snapshot = Buffer.alloc(97);
    snapshot.set([88, 217, 239, 126, 37, 16, 190, 197]);
    snapshot[95] = 1;
    vi.spyOn(Connection.prototype, 'getMultipleAccountsInfo').mockResolvedValue([account(snapshot)]);
    const { items } = await loadCuratorProposals();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ status: 'SETTLED', snapshotExists: true, snapshotSealed: true, batchSnapshotId: 7, settledVtokensMintedRaw: '123456789' });
  });

  it('retains authoritative snapshot closure through the indexer merge', async () => {
    vi.spyOn(Connection.prototype, 'getMultipleAccountsInfo').mockResolvedValue([null]);
    const { items } = await loadCuratorProposals();
    expect(items[0]).toMatchObject({ status: 'SETTLED', snapshotExists: false, batchSnapshotId: 7 });
  });

  it('leaves closure unknown when the RPC read fails', async () => {
    vi.spyOn(Connection.prototype, 'getMultipleAccountsInfo').mockRejectedValue(new Error('RPC unavailable'));
    const { items } = await loadCuratorProposals();
    expect(items[0].snapshotExists).toBeUndefined();
    expect(items[0]).toMatchObject({
      proposalType: 'DEPOSIT',
      proposalAccount: proposal.toBase58(),
      proposalId: 1,
      status: 'OFFRAMPED',
      batchSnapshotId: 7,
      batchSnapshotAccount: null,
      createdSignature: 'created-signature',
      offrampedSignature: 'offramped-signature',
      depositUsdcAmountRaw: '150000000',
      redemptionVtokenAmountRaw: null,
      settledVtokensMintedRaw: '123456789',
      nettedUsdcRaw: '0',
      matchedUsdcRaw: '0',
    });
  });

  it('rejects an unknown indexed proposal type when RPC recovery is unavailable', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(
        JSON.stringify({
          items: [{ ...indexed, proposal_type: 'UNKNOWN' }],
        })
      )
    );
    vi.mocked(Connection.prototype.getProgramAccounts).mockReset().mockRejectedValue(new Error('RPC unavailable'));
    await expect(loadCuratorProposals()).rejects.toThrow('Unexpected indexed proposal type: UNKNOWN');
  });
});
