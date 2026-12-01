import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { DepositSidebar } from '@/components/vault/DepositSidebar';
import { VaultProvider } from '@/components/providers/VaultProvider';
import { VAULT } from '@/lib/mock-data';
import { isBelowMinimumRedemption } from '@/lib/vault-pricing';

// No investor profile here, so there is no KYC subject: free text, as the real hook gives.
vi.mock('@/components/vault/transaction-flow/useSignatory', async () => {
  const { freeTextSignatory } = await import('@/lib/signatory');
  return { useSignatory: () => freeTextSignatory(null) };
});

vi.mock('@/components/providers/useWalletBalances', () => ({
  useWalletBalances: () => ({ usdc: 12480.5, vtoken: 12480.5 }),
}));

const MINIMUM_MESSAGE = 'Minimum redemption is 1,000 USD';

// NAV $1.25 per EPIC: 800 EPIC is exactly $1,000.
function renderRedeemTab() {
  render(
    <MemoryRouter>
      <VaultProvider vault={{ ...VAULT, vtokenPrice: 1.25, usdcUsdPrice: 1, isRedeemable: true }}>
        <DepositSidebar defaultMode='redeem' />
      </VaultProvider>
    </MemoryRouter>
  );
}

function enterEpic(value: string) {
  fireEvent.change(screen.getByLabelText('Enter EPIC Amount'), { target: { value } });
}

const redeemButton = () => screen.getByRole('button', { name: 'Redeem' }) as HTMLButtonElement;

describe('redemption minimum (PROT-3453)', () => {
  it('flags an amount worth less than $1,000 and blocks submit', () => {
    renderRedeemTab();
    enterEpic('799.99');

    expect(screen.getByText(MINIMUM_MESSAGE)).toBeTruthy();
    expect(redeemButton().disabled).toBe(true);
  });

  it('accepts an amount worth exactly $1,000', () => {
    renderRedeemTab();
    enterEpic('800');

    expect(screen.queryByText(MINIMUM_MESSAGE)).toBeNull();
    expect(redeemButton().disabled).toBe(false);
  });

  it('shows nothing before an amount is entered', () => {
    renderRedeemTab();

    expect(screen.queryByText(MINIMUM_MESSAGE)).toBeNull();
  });

  it('still reports an amount above the balance as insufficient', () => {
    renderRedeemTab();
    enterEpic('20000');

    expect(screen.queryByText(MINIMUM_MESSAGE)).toBeNull();
    expect(screen.getByText('Insufficient EPIC balance')).toBeTruthy();
  });

  it('does not apply to deposits', () => {
    render(
      <MemoryRouter>
        <VaultProvider vault={{ ...VAULT, vtokenPrice: 1.25, usdcUsdPrice: 1, minDeposit: 100 }}>
          <DepositSidebar />
        </VaultProvider>
      </MemoryRouter>
    );
    fireEvent.change(screen.getByLabelText('Enter USDC Amount'), { target: { value: '500' } });

    expect(screen.queryByText(MINIMUM_MESSAGE)).toBeNull();
  });
});

describe('isBelowMinimumRedemption', () => {
  it('compares the USD value at NAV against $1,000', () => {
    expect(isBelowMinimumRedemption(1000, 1, 1000)).toBe(false);
    expect(isBelowMinimumRedemption(999.99, 1, 1000)).toBe(true);
    expect(isBelowMinimumRedemption(800, 1.25, 1000)).toBe(false);
  });

  it('floors to the cent, so a value just under $1,000 is not rounded into range', () => {
    // 100 × 9.999999 = $999.9999
    expect(isBelowMinimumRedemption(100, 9.999999, 1000)).toBe(true);
  });
});
