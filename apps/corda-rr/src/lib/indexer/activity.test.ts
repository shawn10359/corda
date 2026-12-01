import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchInvestorHistory, fetchPendingDepositUsd, fetchVaultActivity } from '@/lib/indexer/activity';

const ORIGINAL_URL = process.env.INDEXER_URL;

afterEach(() => {
  if (ORIGINAL_URL === undefined) delete process.env.INDEXER_URL;
  else process.env.INDEXER_URL = ORIGINAL_URL;
  vi.unstubAllGlobals();
});

/** Minimal `/api/deposits` mock — only the fields the sum reads. */
function mockDeposits(items: Array<{ usdc_amount_raw: number; settled: boolean; rejected?: boolean }>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        total: items.length,
        limit: 500,
        offset: 0,
        items,
      }),
    }))
  );
}

describe('fetchPendingDepositUsd', () => {
  it('sums gross USDC of unsettled deposits and ignores settled ones', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockDeposits([
      { usdc_amount_raw: 100_000_000, settled: false }, // 100 USDC, pending
      { usdc_amount_raw: 50_000_000, settled: true }, // settled → excluded
      { usdc_amount_raw: 25_500_000, settled: false }, // 25.5 USDC, pending
    ]);
    expect(await fetchPendingDepositUsd()).toBeCloseTo(125.5, 6);
  });

  it('ignores rejected deposits', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockDeposits([
      { usdc_amount_raw: 5_000_000_000, settled: false, rejected: false }, // 5,000 USDC, pending
      { usdc_amount_raw: 1_000_000_000, settled: false, rejected: true }, // refunded → excluded
    ]);
    expect(await fetchPendingDepositUsd()).toBe(5_000);
  });

  it('returns 0 when every deposit is already settled', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockDeposits([{ usdc_amount_raw: 10_000_000, settled: true }]);
    expect(await fetchPendingDepositUsd()).toBe(0);
  });

  it('returns null when the indexer URL is unset', async () => {
    delete process.env.INDEXER_URL;
    expect(await fetchPendingDepositUsd()).toBeNull();
  });

  it('returns null when the indexer request fails (non-OK)', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, json: async () => ({}) }))
    );
    expect(await fetchPendingDepositUsd()).toBeNull();
  });
});

/** Serve `/api/deposits` and `/api/redemptions` from the given rows. */
function mockHistory(deposits: object[], redemptions: object[] = []) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const items = url.includes('/api/deposits') ? deposits : redemptions;
      return {
        ok: true,
        json: async () => ({ total: items.length, limit: 200, offset: 0, items }),
      };
    })
  );
}

describe('fetchInvestorHistory', () => {
  const INVESTOR = 'Inv1';

  it('maps vToken amount, price, fees and signature for settled rows', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockHistory(
      [
        {
          investor: INVESTOR,
          proposal_id: '1',
          usdc_amount_raw: 1_000_000_000, // 1000 USDC
          settled_vtokens_minted_raw: 800_000_000, // 800 vTokens
          investment_settled_fee_profit_raw: 20_000_000, // 20 USDC entry fee
          created_signature: 'createdSig',
          settled_signature: 'settledSig',
          on_chain_settlement_timestamp: '2026-10-01T00:00:00Z',
          settled: true,
        },
      ],
      [
        {
          investor: INVESTOR,
          proposal_id: '2',
          vtoken_amount_raw: 100_000_000,
          usdc_expected_raw: 120_000_000,
          settled_vtokens_burned_raw: 100_000_000,
          settled_usdc_paid_raw: 119_000_000,
          settled_vtoken_price_raw: 1_200_000,
          redemption_settled_exit_fee_raw: 1_000_000,
          created_signature: 'redeemSig',
          settled_signature: null,
          on_chain_created_timestamp: '2026-10-01T00:00:00Z',
          on_chain_settled_timestamp: '2026-10-02T00:00:00Z',
          settled: true,
        },
      ]
    );

    const rows = await fetchInvestorHistory(INVESTOR);
    const deposit = rows?.find((r) => r.id === 'deposit-1');
    const redeem = rows?.find((r) => r.id === 'redeem-2');

    expect(deposit).toMatchObject({ txHash: 'createdSig', vtokenAmount: 800, fees: 20 });
    expect(deposit?.vtokenPrice).toBeCloseTo(1.225, 6);
    expect(redeem).toMatchObject({
      txHash: 'redeemSig',
      requestedDate: '2026-10-01T00:00:00Z',
      settledDate: '2026-10-02T00:00:00Z',
      vtokenAmount: 100,
      vtokenPrice: 1.2,
      navRate: 1.2,
      fees: 1,
    });
  });

  // PROT-4192/4193/4194: a completed redemption kept switching to the
  // settlement's date and signature, so the request the investor signed
  // disappeared. Values from the ticket.
  const REQUEST_SIG = '31T4EcreateRedemptionProposalzTUCS';
  const SETTLE_SIG = '2pNvS7Sy1ybsettleFromSnapshotGiTu1826f';
  const settledRedemption = {
    investor: INVESTOR,
    proposal_id: '7',
    vtoken_amount_raw: 1_000_000_000,
    usdc_expected_raw: 1_033_800_000,
    settled_vtokens_burned_raw: 1_000_000_000,
    settled_usdc_paid_raw: 1_029_510_000,
    settled_vtoken_price_raw: 1_033_640,
    redemption_settled_exit_fee_raw: 4_130_000,
    created_signature: REQUEST_SIG,
    settled_signature: SETTLE_SIG,
    on_chain_created_timestamp: '2026-11-22T10:22:05Z',
    on_chain_settled_timestamp: '2026-11-22T11:51:18Z',
    indexer_created_timestamp: '2026-11-22T10:22:09Z',
    indexer_settled_timestamp: '2026-11-22T11:51:20Z',
    settled: true,
  };

  it("keeps a completed redemption's request date and signature, with the settlement alongside", async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockHistory([], [settledRedemption]);

    const [redeem] = (await fetchInvestorHistory(INVESTOR)) ?? [];

    expect(redeem).toMatchObject({
      txHash: REQUEST_SIG,
      timestamp: '2026-11-22T10:22:05Z',
      date: '2026-11-22T10:22:05Z',
      requestedDate: '2026-11-22T10:22:05Z',
      settledTxHash: SETTLE_SIG,
      settledDate: '2026-11-22T11:51:18Z',
    });
  });

  it('gives a pending redemption no settlement date or signature', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockHistory(
      [],
      [
        {
          ...settledRedemption,
          settled_vtokens_burned_raw: null,
          settled_usdc_paid_raw: null,
          settled_vtoken_price_raw: null,
          redemption_settled_exit_fee_raw: null,
          settled_signature: null,
          on_chain_settled_timestamp: null,
          indexer_settled_timestamp: null,
          settled: false,
        },
      ]
    );

    const [redeem] = (await fetchInvestorHistory(INVESTOR)) ?? [];

    expect(redeem).toMatchObject({ txHash: REQUEST_SIG, timestamp: '2026-11-22T10:22:05Z', status: 'processing' });
    expect(redeem?.settledTxHash).toBeUndefined();
    expect(redeem?.settledDate).toBeUndefined();
  });

  it("dates a vault-wide redemption row by the request and uses the request's signature", async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockHistory([], [settledRedemption]);

    const [row] = (await fetchVaultActivity()) ?? [];

    expect(row).toMatchObject({ txHash: REQUEST_SIG, timestamp: '2026-11-22T10:22:05Z' });
  });

  it('leaves price undefined for a pending deposit', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockHistory(
      [
        {
          investor: INVESTOR,
          proposal_id: '3',
          usdc_amount_raw: 1_000_000,
          settled_vtokens_minted_raw: null,
          investment_settled_fee_profit_raw: null,
          created_signature: 'pendingSig',
          settled_signature: null,
          settled: false,
        },
      ],
      []
    );

    const [row] = (await fetchInvestorHistory(INVESTOR)) ?? [];
    expect(row).toMatchObject({ txHash: 'pendingSig', status: 'processing' });
    expect(row.vtokenAmount).toBeUndefined();
    expect(row.vtokenPrice).toBeUndefined();
  });
});

const INVESTOR = 'Inv3stor111111111111111111111111111111111111';
const DEPOSIT_SIG = '4TnTcMaNBRoK6MFNF7r6KqG6KvzqVRrGmEci4HDz7rijjyzTkCnFfRbH6QSwVvmTYZeKCM2ytXptdzeTjhHqRnDu';
const SETTLE_SIG = '3U6jA6ZWLx6uDP9SosUGSJ3UXTFqvbV2W6AcPmC1UBVahvddGStWoofBkhNvBhxW2baPaGxCrjP7CPgZFgNJng3b';

/** A deposit the curator has since settled (and minted against). */
const settledDeposit = {
  id: '11',
  investor: INVESTOR,
  proposal_id: '7',
  batch_snapshot_id: 3,
  usdc_amount_raw: 250_000_000,
  settled_vtokens_minted_raw: 231_000_000,
  investment_settled_fee_profit_raw: 0,
  created_activity_id: 'a1',
  settled_activity_id: 'a2',
  created_signature: DEPOSIT_SIG,
  settled_signature: SETTLE_SIG,
  on_chain_deposit_timestamp: '2026-10-31T17:34:38Z',
  on_chain_settlement_timestamp: '2026-11-04T11:51:00Z',
  indexer_deposit_timestamp: '2026-10-31T17:34:40Z',
  indexer_settlement_timestamp: '2026-11-04T11:51:02Z',
  indexer_updated_at: '2026-11-04T11:51:02Z',
  settled: true,
};

describe('settled deposits keep their own date and transaction', () => {
  it('fetchInvestorHistory shows the deposit, not the settlement', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockHistory([settledDeposit]);

    const rows = await fetchInvestorHistory(INVESTOR);

    expect(rows).toHaveLength(1);
    expect(rows![0]).toMatchObject({
      id: 'deposit-7',
      status: 'completed',
      txHash: DEPOSIT_SIG,
      timestamp: '2026-10-31T17:34:38Z',
      date: '2026-10-31T17:34:38Z',
      requestedDate: '2026-10-31T17:34:38Z',
      settledDate: '2026-11-04T11:51:00Z',
    });
  });

  it('has no settled date while the deposit is pending', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockHistory([
      {
        ...settledDeposit,
        settled: false,
        settled_signature: null,
        on_chain_settlement_timestamp: null,
        indexer_settlement_timestamp: null,
      },
    ]);

    const rows = await fetchInvestorHistory(INVESTOR);

    expect(rows![0].settledDate).toBeUndefined();
  });

  it('fetchVaultActivity shows the deposit, not the settlement', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockHistory([settledDeposit]);

    const rows = await fetchVaultActivity();

    expect(rows![0]).toMatchObject({
      type: 'deposit',
      status: 'confirmed',
      txHash: DEPOSIT_SIG,
      timestamp: '2026-10-31T17:34:38Z',
    });
  });

  it("falls back to the indexer's deposit time, never the settlement time", async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockHistory([{ ...settledDeposit, on_chain_deposit_timestamp: null }]);

    const rows = await fetchInvestorHistory(INVESTOR);

    expect(rows![0].timestamp).toBe('2026-10-31T17:34:40Z');
  });

  it('shows no transaction rather than the settlement when the deposit signature is missing', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockHistory([{ ...settledDeposit, created_signature: null }]);

    const rows = await fetchInvestorHistory(INVESTOR);

    expect(rows![0].txHash).toBe('');
  });
});
