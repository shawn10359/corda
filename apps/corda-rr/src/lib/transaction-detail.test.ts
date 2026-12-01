import { describe, expect, it } from 'vitest';
import { portfolioTxToModalProps } from '@/lib/transaction-detail';
import type { PortfolioTransaction } from '@/lib/types';

const VAULT = { stablecoinName: 'USDC', vtokenName: 'EPIC', feePercent: 0, exitFeePercent: 0.4 };

function rows(tx: PortfolioTransaction) {
  return portfolioTxToModalProps(tx, VAULT).amountRows.map(({ label, value }) => ({ label, value }));
}

const base = { id: '1', amount: 10_000, date: '', timestamp: '2026-11-10T10:00:00Z' };

describe('portfolioTxToModalProps fee rows', () => {
  it('shows a zero deposit fee, the covered network fee and the settle price', () => {
    expect(rows({ ...base, type: 'deposit', status: 'completed', fees: 0, navRate: 1.0234, vtokenAmount: 9771.4 })).toEqual([
      { label: 'Deposit Amount', value: '10,000.00 USDC' },
      { label: 'EPIC Received', value: expect.any(String) },
      { label: 'Deposit fee', value: '$0.00' },
      { label: 'Network fee', value: 'Covered by Corda Protocol' },
      { label: 'Price update used', value: '$1.023 per EPIC' },
    ]);
  });

  it('estimates the redemption fee on the gross value before settlement', () => {
    expect(rows({ ...base, type: 'redeem', status: 'processing', vtokenAmount: 9771.4 })).toContainEqual({
      label: 'Estimated redemption fee (0.40%)',
      value: '40.00 USDC',
    });
  });

  it('shows the exit fee actually deducted after settlement', () => {
    expect(rows({ ...base, type: 'redeem', status: 'completed', fees: 38.5, navRate: 1.0234 })).toEqual(
      expect.arrayContaining([
        { label: 'Redemption fee (0.40%)', value: '38.50 USDC' },
        { label: 'Price update used', value: '$1.023 per EPIC' },
      ])
    );
  });
});

describe('portfolioTxToModalProps detail rows', () => {
  const labels = (tx: PortfolioTransaction) => portfolioTxToModalProps(tx, VAULT).detailRows.map(({ label }) => label);

  it('shows when a completed deposit settled', () => {
    const props = portfolioTxToModalProps({ ...base, type: 'deposit', status: 'completed', settledDate: '2026-11-11T10:00:00Z' }, VAULT);
    expect(props.detailRows).toContainEqual({ label: 'Settled on', value: expect.stringContaining('November 11, 2026') });
  });

  it('omits the settled date while a deposit is pending', () => {
    expect(labels({ ...base, type: 'deposit', status: 'processing' })).not.toContain('Settled on');
  });

  // PROT-4192/4193/4194: a completed redemption keeps the request's date and
  // Transaction ID, and shows the settlement as its own rows.
  const completedRedemption: PortfolioTransaction = {
    ...base,
    type: 'redeem',
    status: 'completed',
    timestamp: '2026-11-22T10:22:05Z',
    // Real-shaped signatures: the Explorer link needs a 64-byte base58 value.
    txHash: '23zC1kbwekv5ugY1SQMLTRqMF2xykgd9KMf2wU1ZhCxqppydHXWeTVoptcy1EApBfHYfF9ALu1s1mNHxEXsWaWQ5',
    settledDate: '2026-11-22T11:51:18Z',
    settledTxHash: '5qVH56r6Edhgg5tYspWqmQSvaGMAYXA4jRY6oxaMxrmikpQqZsm5bf678aw4uGrpTC6QaNmGCFdsiTHS6bZfeSKm',
  };

  it('shows when a completed redemption was requested and when it settled', () => {
    const { detailRows } = portfolioTxToModalProps(completedRedemption, VAULT);
    expect(detailRows).toContainEqual({ label: 'Requested on', value: expect.stringContaining('November 22, 2026') });
    expect(detailRows).toContainEqual({ label: 'Settled on', value: expect.stringContaining('November 22, 2026') });
    expect(detailRows.map((r) => r.label)).not.toContain('Received on');
  });

  it("shows both the request's and the settlement's Transaction IDs, each with an Explorer link", () => {
    const { detailRows } = portfolioTxToModalProps(completedRedemption, VAULT);
    expect(detailRows).toContainEqual(expect.objectContaining({ label: 'Transaction ID', copyable: completedRedemption.txHash }));
    expect(detailRows).toContainEqual(expect.objectContaining({ label: 'Settlement Transaction ID', copyable: completedRedemption.settledTxHash }));
    const links = detailRows.filter((r) => r.externalLink).map((r) => r.externalLink);
    expect(links).toEqual([expect.stringContaining(completedRedemption.txHash!), expect.stringContaining(completedRedemption.settledTxHash!)]);
  });

  it('omits the settlement rows while a redemption is pending', () => {
    const pending = { ...completedRedemption, status: 'processing' as const, settledDate: undefined, settledTxHash: undefined };
    expect(labels(pending)).not.toContain('Settled on');
    expect(labels(pending)).not.toContain('Settlement Transaction ID');
  });

  it("shows the investor's own wallet address", () => {
    const wallet = '62kZBCmH8Zr2dTKxBgsHPNHPsLriNBvcMhM5jaWzMZrF';
    const { detailRows } = portfolioTxToModalProps(completedRedemption, VAULT, wallet);
    expect(detailRows).toContainEqual({ label: 'Address', value: '62kZBCmH...MZrF', copyable: wallet });
  });

  it('omits the address without a connected wallet rather than showing a placeholder', () => {
    expect(labels(completedRedemption)).not.toContain('Address');
  });
});
