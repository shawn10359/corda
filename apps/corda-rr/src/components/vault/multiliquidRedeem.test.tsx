import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DepositSidebar, type VaultLifecycleState } from '@/components/vault/DepositSidebar';
import { RedeemRoutePicker } from '@/components/vault/MultiliquidRedeemOption';
import { VaultProvider } from '@/components/providers/VaultProvider';
import { VAULT } from '@/lib/mock-data';

// No investor profile here, so there is no KYC subject: free text, as the real hook gives.
vi.mock('@/components/vault/transaction-flow/useSignatory', async () => {
  const { freeTextSignatory } = await import('@/lib/signatory');
  return { useSignatory: () => freeTextSignatory(null) };
});

vi.mock('@/components/providers/useWalletBalances', () => ({
  useWalletBalances: () => ({ usdc: 1000, vtoken: 1000 }),
}));

// Only the KYC flag matters here; the rest of the wallet is unused when the
// sidebar renders without opening a flow.
let kycApproved = true;
vi.mock('@/components/providers/WalletProvider', () => ({
  useOptionalWallet: () => ({ publicKey: null, kycApproved }),
}));

const MULTILIQUID_BUTTON = 'Redeem instantly via Multiliquid';

function renderSidebar({ mode = 'redeem', vaultState = 'open' }: { mode?: 'deposit' | 'redeem'; vaultState?: VaultLifecycleState } = {}) {
  return render(
    <MemoryRouter>
      <VaultProvider vault={{ ...VAULT, isRedeemable: true }}>
        <DepositSidebar defaultMode={mode} vaultState={vaultState} />
      </VaultProvider>
    </MemoryRouter>
  );
}

const standardRoute = () => screen.getByRole('radio', { name: /^Standard/ });
const multiliquidRoute = () => screen.getByRole('radio', { name: /^Multiliquid/ });

function pickMultiliquid() {
  fireEvent.click(multiliquidRoute());
}

beforeEach(() => {
  kycApproved = true;
  window.ENV = { PUBLIC_MULTILIQUID_ENABLED: '1' };
});

afterEach(() => {
  delete window.ENV;
  vi.useRealTimers();
});

describe('Redeem routes in the Redeem box', () => {
  it('are hidden when the Multiliquid link is switched off', () => {
    window.ENV = {};
    renderSidebar();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByText(/multiliquid/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Redeem' })).toBeTruthy();
  });

  it('default to the standard route, with the standard Redeem button', () => {
    renderSidebar();
    expect(standardRoute().getAttribute('aria-checked')).toBe('true');
    expect(multiliquidRoute().getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('button', { name: 'Redeem' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: MULTILIQUID_BUTTON })).toBeNull();
  });

  it("swap the Redeem button for Multiliquid's when that route is picked, and back", () => {
    renderSidebar();
    pickMultiliquid();
    expect(multiliquidRoute().getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('button', { name: MULTILIQUID_BUTTON })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Redeem' })).toBeNull();

    fireEvent.click(standardRoute());
    expect(screen.getByRole('button', { name: 'Redeem' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: MULTILIQUID_BUTTON })).toBeNull();
  });

  it('switch with the arrow keys, like a radio group', () => {
    renderSidebar();
    fireEvent.keyDown(standardRoute(), { key: 'ArrowRight' });
    expect(multiliquidRoute().getAttribute('aria-checked')).toBe('true');
    fireEvent.keyDown(multiliquidRoute(), { key: 'ArrowLeft' });
    expect(standardRoute().getAttribute('aria-checked')).toBe('true');
  });

  it('go back to standard after switching to deposit and back', () => {
    renderSidebar();
    pickMultiliquid();
    fireEvent.click(screen.getByRole('tab', { name: 'Deposit' }));
    expect(screen.queryByRole('radiogroup')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Redeem' }));
    expect(standardRoute().getAttribute('aria-checked')).toBe('true');
  });

  it('are hidden for a wallet that is not KYC-approved for the vault', () => {
    kycApproved = false;
    renderSidebar();
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it.each<VaultLifecycleState>(['closed', 'disconnected'])('are hidden when the vault is %s', (vaultState) => {
    renderSidebar({ vaultState });
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it("can't pick Multiliquid when it's paused, and keep the standard route", () => {
    window.ENV = { PUBLIC_MULTILIQUID_ENABLED: 'paused' };
    renderSidebar();
    const route = multiliquidRoute() as HTMLButtonElement;
    expect(route.disabled).toBe(true);
    expect(route.textContent).toContain('Paused');

    fireEvent.click(route);
    expect(standardRoute().getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('button', { name: 'Redeem' })).toBeTruthy();
  });

  it('show what the standard route would pay once an amount is entered', () => {
    const { rerender } = render(<RedeemRoutePicker value='standard' onChange={() => {}} fee='0.40' />);
    expect(standardRoute().textContent).toContain('In the Corda app');

    rerender(<RedeemRoutePicker value='standard' onChange={() => {}} fee='0.40' standardReceiveUsdc={1234.5} />);
    expect(standardRoute().textContent).toContain('≈ 1,234.50 USDC');
    expect(multiliquidRoute().textContent).toContain('Quoted on Multiliquid');
  });

  it('asks before leaving, then links out in a new tab without a referrer', () => {
    window.ENV = {
      PUBLIC_MULTILIQUID_ENABLED: '1',
      PUBLIC_MULTILIQUID_SWAP_URL: 'https://swap.multiliquid.xyz/?from=EPIC&to=USDC',
    };
    renderSidebar();
    pickMultiliquid();
    expect(screen.queryByRole('link', { name: /continue to multiliquid/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: MULTILIQUID_BUTTON }));

    const dialog = screen.getByRole('dialog', { name: "You're leaving Corda" });
    expect(dialog.textContent).toContain('not the counterparty');
    expect(dialog.textContent).toContain('discount to NAV');
    expect(dialog.textContent).toContain('liquidity is limited');
    expect(screen.getByTestId('leave-site-destination').textContent).toContain('swap.multiliquid.xyz');

    const link = screen.getByRole('link', { name: /continue to multiliquid/i });
    expect(link.getAttribute('href')).toBe('https://swap.multiliquid.xyz/?from=EPIC&to=USDC');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');

    fireEvent.click(link);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Cancel returns to the Redeem box without leaving', () => {
    renderSidebar();
    pickMultiliquid();
    fireEvent.click(screen.getByRole('button', { name: MULTILIQUID_BUTTON }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: MULTILIQUID_BUTTON })).toBeTruthy();
  });

  it.each([
    ['before', '2026-10-07T15:00:00Z', /before the .*cut-off/],
    ['after', '2026-10-07T19:00:00Z', /cut-off has passed/],
  ])('states the cut-off %s 2 PM ET', (_, now, expected) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    renderSidebar();
    pickMultiliquid();
    fireEvent.click(screen.getByRole('button', { name: MULTILIQUID_BUTTON }));
    expect(screen.getByRole('dialog').textContent).toMatch(expected);
  });
});
