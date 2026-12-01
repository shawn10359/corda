import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoopscaleVaultLink } from '@/components/vault/LoopscaleVaultLink';

let kycApproved = true;
vi.mock('@/components/providers/WalletProvider', () => ({
  useOptionalWallet: () => ({ publicKey: null, kycApproved }),
}));

const VAULT_URL = 'https://app.loopscale.com/vault/epic';
const BUTTON = 'Open the EPIC vault on Loopscale';

beforeEach(() => {
  kycApproved = true;
  window.ENV = { PUBLIC_LOOPSCALE_ENABLED: '1', PUBLIC_LOOPSCALE_VAULT_URL: VAULT_URL };
});

afterEach(() => {
  delete window.ENV;
});

describe('Loopscale vault link', () => {
  it('is hidden when switched off', () => {
    window.ENV = { PUBLIC_LOOPSCALE_VAULT_URL: VAULT_URL };
    render(<LoopscaleVaultLink vtokenName='EPIC' />);
    expect(screen.queryByText(/loopscale/i)).toBeNull();
  });

  it('is hidden for a wallet that is not KYC-approved for the vault', () => {
    kycApproved = false;
    render(<LoopscaleVaultLink vtokenName='EPIC' />);
    expect(screen.queryByRole('button', { name: BUTTON })).toBeNull();
  });

  it('explains the vault before anyone leaves', () => {
    render(<LoopscaleVaultLink vtokenName='EPIC' />);
    const card = screen.getByRole('region', { name: 'Leveraged EPIC vault' });
    expect(card.textContent).toContain('Curated by Loopscale');
    expect(card.textContent).toContain('T+2');
    expect(card.textContent).toContain('Your wallet is whitelisted');
    expect(card.textContent?.toLowerCase()).not.toContain('loop ');
  });

  it('asks before leaving, then links out in a new tab without a referrer', () => {
    render(<LoopscaleVaultLink vtokenName='EPIC' />);
    expect(screen.queryByRole('link', { name: /continue to loopscale/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: BUTTON }));

    const dialog = screen.getByRole('dialog', { name: "You're leaving Corda" });
    expect(screen.getByTestId('leave-site-destination').textContent).toContain('app.loopscale.com/vault/epic');
    expect(dialog.textContent).toContain('leveraged');
    expect(dialog.textContent).toContain('T+2');

    const link = screen.getByRole('link', { name: /continue to loopscale/i });
    expect(link.getAttribute('href')).toBe(VAULT_URL);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');

    fireEvent.click(link);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Cancel closes the notice without leaving', () => {
    render(<LoopscaleVaultLink vtokenName='EPIC' />);
    fireEvent.click(screen.getByRole('button', { name: BUTTON }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: BUTTON })).toBeTruthy();
  });
});
