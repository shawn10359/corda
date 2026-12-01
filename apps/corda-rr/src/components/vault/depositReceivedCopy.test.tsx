/**
 * After the investor signs, the deposit screen must explain T+1 delivery in
 * Product's words (PROT-4057) and carry no Solana-settlement ETA, which
 * investors read as the time until EPIC arrives.
 */

import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DepositFlowModal } from '@/components/vault/DepositFlowModal';
import { DepositReceivedNotice, earlyCloseDaysLabel } from '@/components/vault/transaction-flow/DepositReceivedNotice';
import { portfolioTxToModalProps } from '@/lib/transaction-detail';
import type { PortfolioTransaction } from '@/lib/types';

// No investor profile here, so there is no KYC subject: free text, as the real hook gives.
vi.mock('@/components/vault/transaction-flow/useSignatory', async () => {
  const { freeTextSignatory } = await import('@/lib/signatory');
  return { useSignatory: () => freeTextSignatory(null) };
});

const VAULT = { stablecoinName: 'USDC', vtokenName: 'EPIC', feePercent: 0, exitFeePercent: 0.4 };

function renderConfirmed() {
  return render(
    <DepositFlowModal
      open
      onOpenChange={() => {}}
      amount={1000}
      estimatedVTokens={926.7}
      priority='normal'
      walletAddress='7Np41oeYqPefeNQEHSv1UDhYrehxin3NStELsSKCT4K2'
      onComplete={() => {}}
      resumeStep={{ type: 'confirmed', result: { txHash: '5xYz'.padEnd(88, '1'), vtokens: 926.7 } }}
    />
  );
}

describe('deposit received copy', () => {
  it('shows the T+1 wording word for word after signing', () => {
    renderConfirmed();
    const text = screen.getByRole('dialog').textContent ?? '';

    expect(screen.getByRole('heading', { name: 'Deposit received' })).toBeTruthy();
    expect(text).toContain('has been sent to the vault.');
    expect(text).toContain('arrives T+1:');
    expect(text).toContain("Before 1:00 PM ET on a business day: priced at that day's close,");
    expect(text).toContain('arrives the next business day.');
    expect(text).toContain("Later, at weekends or on US market holidays: priced at the next business day's close,");
    expect(text).toContain('arrives the business day after.');
    expect(text).toContain('Until then, your deposit shows as Awaiting');
    expect(text).toContain('Early close (27 Nov, 24 Dec): 11:00 AM ET cut-off.');
    expect(text).toContain('Large subscriptions may take up to T+3. See the offering documents.');
  });

  it('carries no settlement ETA and no NAV wording', () => {
    renderConfirmed();
    const text = screen.getByRole('dialog').textContent ?? '';

    expect(text).not.toContain('Approximately 15 minutes');
    expect(text).not.toContain('Estimated completion');
    expect(text).not.toContain('NAV');
  });

  it('names the cut-off interval instead of the daily schedule where one is set', () => {
    const { container } = render(<DepositReceivedNotice stablecoinName='USDC' vtokenName='EPIC' intervalMinutes={15} />);
    const text = container.textContent ?? '';

    expect(text).toContain('Cut-offs run every 15 minutes, so this deposit joins the batch at the next one');
    expect(text).not.toContain('business day');
    expect(text).not.toContain('1:00 PM ET');
  });

  it('lists the early-close days of the current year from the shared schedule', () => {
    expect(earlyCloseDaysLabel(new Date('2026-06-01T12:00:00Z'))).toBe('27 Nov, 24 Dec');
    expect(earlyCloseDaysLabel(new Date('2031-06-01T12:00:00Z'))).toBe('');
  });

  it('drops the ETA from the portfolio transaction detail too', () => {
    const tx = {
      id: 't1',
      type: 'deposit',
      status: 'processing',
      amount: 1000,
      timestamp: '2026-11-05T12:31:00Z',
    } as unknown as PortfolioTransaction;
    const props = portfolioTxToModalProps(tx, VAULT);

    expect(props.callout).toEqual({ label: 'EPIC arrives:', value: 'T+1 business day' });
    expect(portfolioTxToModalProps({ ...tx, status: 'completed' } as PortfolioTransaction, VAULT).callout).toEqual({
      label: 'EPIC arrives:',
      value: 'Received',
    });
  });
});
