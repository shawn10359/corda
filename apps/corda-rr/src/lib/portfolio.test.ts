import { describe, expect, it } from 'vitest';

import { computePortfolio, heldPosition, sumPendingRedemptionVtokens } from './portfolio';
import type { PortfolioTransaction } from './types';

// Figures from PROT-4190 / PROT-4191: 1,000 EPIC redeemed out of a 1,868.81
// EPIC position, with Pending Redemptions showing $1,033.50.
const PRICE = 1.0335;

function tx(over: Partial<PortfolioTransaction>): PortfolioTransaction {
  return {
    id: 'tx',
    type: 'deposit',
    amount: 0,
    status: 'completed',
    date: '20/11/2026 12:00',
    timestamp: '2026-11-20T12:00:00Z',
    ...over,
  };
}

describe('sumPendingRedemptionVtokens', () => {
  it('counts only redemptions that have neither settled nor been cancelled', () => {
    const total = sumPendingRedemptionVtokens([
      { settled: false, cancelled: false, vtokensRequested: 1_000 },
      { settled: true, cancelled: false, vtokensRequested: 250 },
      { settled: false, cancelled: true, vtokensRequested: 400 },
    ]);
    expect(total).toBe(1_000);
  });

  it('is 0 with no redemptions', () => {
    expect(sumPendingRedemptionVtokens([])).toBe(0);
  });
});

describe('heldPosition', () => {
  it('takes escrowed vTokens out of the FIFO position', () => {
    const held = heldPosition(1_868.81, 1_000, PRICE);
    expect(held.vtokens).toBeCloseTo(868.81, 6);
    expect(held.valueUsd).toBeCloseTo(868.81 * PRICE, 6);
  });

  it('adds back to the full position with Pending Redemptions', () => {
    const held = heldPosition(1_868.81, 1_000, PRICE);
    expect(held.valueUsd + 1_000 * PRICE).toBeCloseTo(1_868.81 * PRICE, 6);
  });

  it('never goes below 0 when the pending row is ahead of the position', () => {
    expect(heldPosition(500, 1_000, PRICE)).toEqual({ vtokens: 0, valueUsd: 0 });
  });
});

describe('computePortfolio', () => {
  // Wallet after the redemption: 878.81 EPIC. The pending row's amount is the
  // expected USDC for 1,000 EPIC.
  const txs = [tx({ id: 'd1', type: 'deposit', amount: 1_900, status: 'completed' }), tx({ id: 'r1', type: 'redeem', amount: 1_033.5, status: 'processing' })];

  it('values only the wallet balance while a redemption is pending', () => {
    const { metrics } = computePortfolio(txs, 878.81, PRICE);
    expect(metrics.totalValue).toBeCloseTo(878.81 * PRICE, 6);
    expect(metrics.activeRedemptions).toBe(1_033.5);
  });

  it('still counts the escrowed value toward the return', () => {
    const { metrics } = computePortfolio(txs, 878.81, PRICE);
    expect(metrics.yieldEarned).toBeCloseTo(878.81 * PRICE + 1_033.5 - 1_900, 6);
  });

  it('has no value without a price', () => {
    const { metrics } = computePortfolio(txs, 878.81, null);
    expect(metrics.totalValue).toBeNull();
    expect(metrics.yieldEarned).toBeNull();
  });
});
