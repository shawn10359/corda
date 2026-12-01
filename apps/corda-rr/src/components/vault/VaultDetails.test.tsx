// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VaultDetails } from '@/components/vault/VaultDetails';

vi.mock('app/routes/vault', () => ({ default: () => null }));
vi.mock('@/components/providers/VaultProvider', () => ({
  useVault: () => ({
    stablecoinName: 'USDC',
    vtokenName: 'EPIC',
    network: 'Solana',
    minDeposit: 1000,
    mintPercent: 0,
    redeemPercent: 0.4,
    platformFeePercent: 0.5,
  }),
}));

afterEach(cleanup);

describe('VaultDetails', () => {
  it('names the issuer and the index sponsor', () => {
    render(<VaultDetails />);
    expect(screen.getByText('Issuer')).toBeTruthy();
    expect(screen.getByText('R3 SPC, Segregated Portfolio 1')).toBeTruthy();
    expect(screen.getByText('Index sponsor')).toBeTruthy();
    expect(screen.getByText('MerQube, Inc.')).toBeTruthy();
  });

  it('links the index sponsor to merqube.com in a new tab (PROT-4114)', () => {
    render(<VaultDetails />);
    const link = screen.getByRole('link', { name: 'MerQube, Inc.' });
    expect(link.getAttribute('href')).toBe('https://merqube.com/');
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('shows the Fenwick-approved summary rows (PROT-4016)', () => {
    render(<VaultDetails />);
    expect(
      screen.getByText(
        'Stablecoin deposits buy a note linked to a continuously issued ladder of five-year autocallables on a volatility-targeted US large-cap equity index.'
      )
    ).toBeTruthy();
    expect(screen.getByText('T+1 (T+2 after the 1:00 PM ET cut-off)')).toBeTruthy();
    expect(screen.getByText('Daily requests, settled T+2. T+3 for redemptions of $500M+')).toBeTruthy();
    expect(screen.getByText('Price updates')).toBeTruthy();
    expect(screen.getByText('0.50% p.a. platform · 0.40% redemption · no mint fee')).toBeTruthy();
    expect(screen.getByText('1,000 USDC')).toBeTruthy();
    expect(screen.getByText('Blockchain availability')).toBeTruthy();
  });

  it('drops the rows Fenwick removed', () => {
    const { container } = render(<VaultDetails />);
    expect(container.textContent).not.toContain('Instant Liquidity');
    expect(container.textContent).not.toContain('Risks');
    expect(container.textContent).not.toContain('Network Availability');
  });

  it('no longer shows a strategy manager', () => {
    const { container } = render(<VaultDetails />);
    expect(container.textContent).not.toContain('Strategy Manager');
    expect(container.textContent).not.toContain('Corda Foundation');
  });
});
