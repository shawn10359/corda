// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LoginPage from '~/routes/login';

const connect = vi.fn();
const navigate = vi.fn();
const syncSessionCookie = vi.fn();
let authenticated = false;
let locationKey = 'first';

vi.mock('@/components/providers/WalletProvider', () => ({
  useWallet: () => ({
    ready: true,
    connecting: false,
    disconnecting: false,
    accessDenied: false,
    clearAccessDenied: vi.fn(),
    connect,
    signOut: vi.fn(),
  }),
}));
vi.mock('@/components/providers/AgreementsProvider', () => ({
  useAgreements: () => ({ ready: true, authenticated }),
}));
const getAccessToken = vi.fn();
vi.mock('@privy-io/react-auth', () => ({
  usePrivy: () => ({ getAccessToken }),
}));
vi.mock('@/lib/session-sync', () => ({
  syncSessionCookie: (...args: unknown[]) => syncSessionCookie(...args),
}));
vi.mock('react-router', () => ({
  useLocation: () => ({ key: locationKey }),
  useNavigate: () => navigate,
  useRouteLoaderData: () => ({ publicConfig: { privyAppId: 'app' } }),
  useSearchParams: () => [new URLSearchParams()],
}));

afterEach(() => {
  cleanup();
  connect.mockReset();
  navigate.mockReset();
  syncSessionCookie.mockReset();
  authenticated = false;
  locationKey = 'first';
  vi.useRealTimers();
});

describe('LoginPage', () => {
  it('shows no error when the Privy modal is closed', async () => {
    connect.mockRejectedValue('exited_auth_flow');
    render(<LoginPage />);

    await waitFor(() => expect(connect).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(screen.queryByText('Sign-in failed')).toBeNull();
    expect(screen.getByRole('button', { name: /Continue with email/ })).toBeTruthy();
  });

  it('still reports a genuine sign-in failure', async () => {
    connect.mockRejectedValue('unknown_auth_error');
    render(<LoginPage />);

    expect(await screen.findByText('Sign-in failed')).toBeTruthy();
  });

  describe('once signed in', () => {
    it('retries a refused session cookie before it leaves', async () => {
      vi.useFakeTimers();
      authenticated = true;
      syncSessionCookie.mockResolvedValueOnce(null).mockResolvedValueOnce(123);
      render(<LoginPage />);

      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(syncSessionCookie).toHaveBeenCalledTimes(2);
      expect(navigate).toHaveBeenCalledWith('/vault', { replace: true });
    });

    it('shows the refresh card after the last retry is refused', async () => {
      vi.useFakeTimers();
      authenticated = true;
      syncSessionCookie.mockResolvedValue(null);
      render(<LoginPage />);

      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(syncSessionCookie).toHaveBeenCalledTimes(3);
      expect(navigate).not.toHaveBeenCalled();
      expect(screen.getByText('We could not sign you in')).toBeTruthy();
    });

    it('syncs again when a protected page sends the investor back', async () => {
      authenticated = true;
      syncSessionCookie.mockResolvedValue(123);
      const { rerender } = render(<LoginPage />);
      await waitFor(() => expect(navigate).toHaveBeenCalledOnce());

      locationKey = 'second';
      rerender(<LoginPage />);
      await waitFor(() => expect(navigate).toHaveBeenCalledTimes(2));
      expect(syncSessionCookie).toHaveBeenCalledTimes(2);
    });

    it('offers a refresh instead of a spinner that never ends', async () => {
      vi.useFakeTimers();
      authenticated = true;
      syncSessionCookie.mockReturnValue(new Promise(() => {}));
      render(<LoginPage />);

      await act(() => vi.advanceTimersByTimeAsync(14_999));
      expect(screen.queryByText('We could not sign you in')).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(screen.getByText('We could not sign you in')).toBeTruthy();
      expect(navigate).not.toHaveBeenCalled();
    });
  });
});
