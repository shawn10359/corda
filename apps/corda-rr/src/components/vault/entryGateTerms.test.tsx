import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgreementsContextValue } from '@/components/providers/AgreementsProvider';
import { signOutAndLeave } from '@/lib/sign-out';
import { EntryGate } from '@/components/vault/EntryGate';

/* The gate's terms step: an investor who has not accepted the current
   terms, before or after signing in. Providers are replaced with plain state so each test pins
   the gate to that step; the terms-declined sign-out is mocked because it
   ends in a document navigation. */

const walletSignOut = vi.fn(async () => {});
const wallet = {
  ready: true,
  connected: false,
  connecting: false,
  disconnecting: false,
  accessDenied: false,
  clearAccessDenied: vi.fn(),
  connect: vi.fn(async () => {}),
  signOut: walletSignOut,
};

let agreements: AgreementsContextValue;
let rootData: unknown;

vi.mock('@/components/providers/WalletProvider', () => ({
  useWallet: () => wallet,
}));
vi.mock('@/components/providers/AgreementsProvider', () => ({
  useAgreements: () => agreements,
}));
vi.mock('@privy-io/react-auth', () => ({
  useUser: () => ({
    user: { id: 'did:privy:investor', email: { address: 'investor@example.com' } },
  }),
  usePrivy: () => ({ getAccessToken: vi.fn(async () => 'token') }),
}));
vi.mock('@sumsub/websdk-react', () => ({ default: () => null }));
const navigate = vi.fn();
vi.mock('react-router', () => ({
  useRouteLoaderData: () => rootData,
  useNavigate: () => navigate,
  useLocation: () => ({ pathname: '/vault', search: '', hash: '' }),
}));
vi.mock('@/lib/sign-out', () => ({ signOutAndLeave: vi.fn() }));

function signedInWithoutTerms(): AgreementsContextValue {
  return {
    ready: true,
    authenticated: true,
    hasAccepted: () => false,
    accept: vi.fn(async () => {}),
    syncing: false,
  };
}

function signedOut(accepted: boolean): AgreementsContextValue {
  return {
    ...signedInWithoutTerms(),
    authenticated: false,
    hasAccepted: () => accepted,
  };
}

function tickBothBoxes() {
  fireEvent.click(screen.getByLabelText(/Terms of Service/));
  fireEvent.click(screen.getByLabelText(/Privacy Notice/));
}

const acceptButton = () =>
  screen.getByRole('button', {
    name: 'Accept and continue',
  }) as HTMLButtonElement;

beforeEach(() => {
  agreements = signedInWithoutTerms();
  rootData = undefined;
});

afterEach(() => {
  vi.mocked(signOutAndLeave).mockReset();
  navigate.mockReset();
  walletSignOut.mockClear();
  wallet.connect.mockClear();
});

describe('EntryGate terms before sign-in', () => {
  it('shows the terms to a first-time visitor without opening the email login', () => {
    agreements = signedOut(false);
    render(<EntryGate />);

    expect(screen.getByText('Terms of Service and Privacy Notice')).toBeTruthy();
    expect(screen.queryByText('Sign in to continue')).toBeNull();
    expect(wallet.connect).not.toHaveBeenCalled();
  });

  it('moves on to the sign-in page once this browser has accepted', () => {
    agreements = signedOut(true);
    render(<EntryGate />);

    expect(screen.queryByText('Terms of Service and Privacy Notice')).toBeNull();
    expect(navigate).toHaveBeenCalledWith('/login?redirectTo=%2Fvault', {
      replace: true,
    });
  });

  it('holds on a saving card while the acceptance is copied to Privy', () => {
    agreements = { ...signedInWithoutTerms(), syncing: true };
    render(<EntryGate />);

    expect(screen.getByText('Saving your acceptance')).toBeTruthy();
    expect(screen.queryByText('Terms of Service and Privacy Notice')).toBeNull();
  });
});

describe('EntryGate terms step', () => {
  it('keeps the accept CTA locked until both agreements are ticked', () => {
    render(<EntryGate />);

    expect(acceptButton().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/Terms of Service/));
    expect(acceptButton().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/Privacy Notice/));
    expect(acceptButton().disabled).toBe(false);
  });

  it('records acceptance on the Privy user and locks the step while it saves', () => {
    agreements.accept = vi.fn(() => new Promise<void>(() => {}));
    render(<EntryGate />);

    tickBothBoxes();
    fireEvent.click(acceptButton());

    expect(agreements.accept).toHaveBeenCalledTimes(1);
    expect(agreements.accept).toHaveBeenCalledWith('terms');
    const saving = screen.getByRole('button', { name: 'Saving…' });
    expect((saving as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Decline' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('does not show the terms once they are accepted', () => {
    agreements.hasAccepted = () => true;
    render(<EntryGate />);

    expect(screen.queryByText('Terms of Service and Privacy Notice')).toBeNull();
  });

  it('lets the investor switch email from the KYC step that follows', () => {
    agreements.hasAccepted = () => true;
    render(<EntryGate />);

    expect(screen.getByText('Signed in as investor@example.com')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with a different email' }));
    expect(walletSignOut).toHaveBeenCalledTimes(1);
  });
});

describe('EntryGate terms declined', () => {
  it('shows the access-restricted card and records nothing', () => {
    render(<EntryGate />);

    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));

    expect(screen.getByRole('heading', { name: 'Access restricted' })).toBeTruthy();
    expect(screen.getByText(/declined the Corda Terms of Service and Privacy Notice/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'contact us here' }).getAttribute('href')).toBe('mailto:support@corda.xyz');
    expect(screen.queryByText('Terms of Service and Privacy Notice')).toBeNull();
    expect(agreements.accept).not.toHaveBeenCalled();
    expect(signOutAndLeave).not.toHaveBeenCalled();
  });

  it('signs out through the wallet and leaves on Back to Corda.xyz', () => {
    vi.mocked(signOutAndLeave).mockReturnValue(new Promise(() => {}));
    render(<EntryGate />);
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));

    const back = screen.getByRole('button', { name: 'Back to Corda.xyz' });
    fireEvent.click(back);

    expect(signOutAndLeave).toHaveBeenCalledTimes(1);
    expect(signOutAndLeave).toHaveBeenCalledWith({ signOut: walletSignOut });
    expect(back.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByText('Signing out…')).toBeTruthy();
  });

  it('ignores a second click while the sign-out is in flight', () => {
    vi.mocked(signOutAndLeave).mockReturnValue(new Promise(() => {}));
    render(<EntryGate />);
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));

    // Both clicks land in one act, before React re-renders the CTA as
    // disabled — the case only the in-flight ref guards against.
    const back = screen.getByRole('button', { name: 'Back to Corda.xyz' });
    act(() => {
      back.click();
      back.click();
    });

    expect(signOutAndLeave).toHaveBeenCalledTimes(1);
  });

  // The gate shows the terms before sign-in, so landing back on the app after
  // the decline means meeting them again rather than the sign-in screen.
  it('signs out and returns to /login on Sign in again', () => {
    vi.mocked(signOutAndLeave).mockReturnValue(new Promise(() => {}));
    render(<EntryGate />);
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));

    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));

    expect(signOutAndLeave).toHaveBeenCalledWith({
      signOut: walletSignOut,
      to: '/login',
    });
    // The label moves to the action that was pressed, not the other one.
    expect(screen.getByRole('button', { name: 'Signing out…' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Back to Corda.xyz' })).toBeTruthy();
  });

  it('keeps the declined card while the sign-out drops Privy authentication', () => {
    vi.mocked(signOutAndLeave).mockReturnValue(new Promise(() => {}));
    const { rerender } = render(<EntryGate />);
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back to Corda.xyz' }));

    agreements = { ...agreements, authenticated: false };
    rerender(<EntryGate />);

    expect(screen.getByRole('heading', { name: 'Access restricted' })).toBeTruthy();
    expect(screen.queryByText('Sign in to continue')).toBeNull();
  });
});
