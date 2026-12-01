import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { DepositSidebar, maximumTokenInputValue } from '@/components/vault/DepositSidebar';
import { RedemptionModal } from '@/components/vault/RedemptionModal';
import { VaultProvider } from '@/components/providers/VaultProvider';
import { EligibilityTab } from '@/components/vault/EligibilityTab';
import { CumulativeReturnSection } from '@/components/vault/CumulativeReturnSection';
import { SecurityTab } from '@/components/vault/SecurityTab';
import { INVESTOR_ELIGIBILITY_REQUIREMENTS, INVESTOR_ELIGIBILITY_US_RESTRICTION, VAULT } from '@/lib/mock-data';

// No investor profile here, so there is no KYC subject: free text, as the real hook gives.
vi.mock('@/components/vault/transaction-flow/useSignatory', async () => {
  const { freeTextSignatory } = await import('@/lib/signatory');
  return { useSignatory: () => freeTextSignatory(null) };
});

// The sidebar's balance now comes from the live wallet-balances hook
// (real on-chain data, zero when disconnected) — mock it so the
// max-fill wiring test stays meaningful without a fabricated fallback.
vi.mock('@/components/providers/useWalletBalances', () => ({
  useWalletBalances: () => ({ usdc: 12480.5, vtoken: 12480.5 }),
}));

describe('investor vault UI updates', () => {
  it('estimates EPIC from USDC using the published NAV and USDC/USD price', () => {
    render(
      <MemoryRouter>
        <VaultProvider vault={{ ...VAULT, vtokenPrice: 1.2, usdcUsdPrice: 0.96 }}>
          <DepositSidebar />
        </VaultProvider>
      </MemoryRouter>
    );

    fireEvent.change(screen.getByLabelText('Enter USDC Amount'), {
      target: { value: '1200' },
    });

    expect((screen.getByLabelText('Estimated Receive Amount') as HTMLInputElement).value).toBe('960.000');
  });

  it('estimates USDC redemption and its percentage fee at the same converted price', () => {
    render(
      <MemoryRouter>
        <VaultProvider vault={{ ...VAULT, vtokenPrice: 1.2, usdcUsdPrice: 0.96, isRedeemable: true }}>
          <DepositSidebar defaultMode='redeem' />
        </VaultProvider>
      </MemoryRouter>
    );

    fireEvent.change(screen.getByLabelText('Enter EPIC Amount'), {
      target: { value: '80' },
    });

    // Gross: 80 × ($1.20 / $0.96) = 100 USDC; exit fee: 0.4 USDC.
    expect((screen.getByLabelText('Estimated Receive Amount') as HTMLInputElement).value).toBe('99.60');
  });

  it('uses the same oracle conversion in the standalone redemption form', () => {
    render(
      <MemoryRouter>
        <VaultProvider vault={{ ...VAULT, vtokenPrice: 1.2, usdcUsdPrice: 0.96 }}>
          <RedemptionModal open onOpenChange={() => {}} />
        </VaultProvider>
      </MemoryRouter>
    );

    fireEvent.change(screen.getByLabelText('Amount'), {
      target: { value: '80' },
    });

    expect(screen.getByText('99.60 USDC')).toBeTruthy();
  });

  it('does not offer a numeric estimate when the USDC/USD oracle is unavailable', () => {
    render(
      <MemoryRouter>
        <VaultProvider vault={{ ...VAULT, usdcUsdPrice: null }}>
          <DepositSidebar />
        </VaultProvider>
      </MemoryRouter>
    );

    fireEvent.change(screen.getByLabelText('Enter USDC Amount'), {
      target: { value: '1200' },
    });

    const estimate = screen.getByLabelText('Estimated Receive Amount') as HTMLInputElement;
    expect(estimate.value).toBe('');
    expect(estimate.placeholder).toBe('Unavailable');
    expect(screen.getByText('USDC/USD price unavailable')).toBeTruthy();
  });

  it('fills the redemption input with the maximum available EPIC balance', () => {
    render(
      <MemoryRouter>
        <DepositSidebar defaultMode='redeem' />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Use maximum available EPIC' }));

    const input = screen.getByLabelText('Enter EPIC Amount');
    expect((input as HTMLInputElement).value).toBe('12480.5');
  });

  it('floors maximum token amounts so rounding never exceeds the balance', () => {
    expect(maximumTokenInputValue(12.3456789)).toBe('12.345678');
  });

  it('shows the full investor requirements in the eligibility tab', () => {
    render(<EligibilityTab />);

    expect(screen.getByText('Investor Eligibility')).toBeTruthy();
    expect(screen.getByText(INVESTOR_ELIGIBILITY_US_RESTRICTION)).toBeTruthy();

    // Assert against the requirement list itself so copy edits don't
    // break the test — what matters is that every row is rendered.
    for (const requirement of INVESTOR_ELIGIBILITY_REQUIREMENTS) {
      expect(screen.getByText(requirement.title)).toBeTruthy();
      expect(screen.getByText(requirement.body)).toBeTruthy();
    }
  });

  it('shows Hackenproof without partner hyperlinks', () => {
    render(<SecurityTab />);

    expect(screen.getByAltText('Hackenproof').closest('a')).toBeNull();

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('https://www.bsigroup.com/');
  });

  it('shows N/A in the cumulative-return table when there are no figures yet', () => {
    render(<CumulativeReturnSection perf7d={null} perf30d={null} perfYtd={null} />);

    expect(screen.getByText('Cumulative return (not annualized)')).toBeTruthy();
    expect(screen.getByText('7 days')).toBeTruthy();
    expect(screen.getByText('30 days')).toBeTruthy();
    expect(screen.getByText('Year-to-Date')).toBeTruthy();
    expect(screen.getAllByText('N/A')).toHaveLength(3);
    expect(screen.queryByText(/^From /)).toBeNull();
  });

  it('shows the price updates each cumulative-return figure was measured between', () => {
    const from = Date.UTC(2026, 10, 16, 12);
    render(
      <CumulativeReturnSection
        perf7d={{ value: 1.5, fromMs: from, throughMs: Date.UTC(2026, 10, 23, 12) }}
        perf30d={null}
        perfYtd={{ value: 1.5, fromMs: from, throughMs: Date.UTC(2026, 10, 23, 12) }}
      />
    );

    expect(screen.getAllByText('From 16 Nov 2026 through 23 Nov 2026')).toHaveLength(2);
    expect(screen.getAllByText('+1.50%')).toHaveLength(2);
    expect(screen.getAllByText('N/A')).toHaveLength(1);
  });
});
