import { useEffect, useMemo, useState } from 'react';
import { useFetcher } from 'react-router';
import { useConnectWallet, useLinkAccount, usePrivy, useUser } from '@privy-io/react-auth';
import { useWallets } from '@privy-io/react-auth/solana';
import { CheckCircle2, ChevronDown, Loader2, LogOut, Unplug, WalletCards } from 'lucide-react';

import type { RouteActionResult, Session } from '../../app/types';
import {
  externalSolanaWalletConnectOptions,
  linkedSolanaWalletAddresses,
  selectActiveSolanaWallet,
  solanaWalletConnectionAction,
} from './privyWalletSelection';

interface LiveHeaderPrivyWalletButtonProps {
  session?: Session;
}

interface PrivyAccountMenuProps {
  authenticated: boolean;
  error: string | null;
  isBusy: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  onSignOut: () => void;
  privyUserId?: string;
  walletAddress: string;
}

function shortAddress(value: string) {
  if (!value) return '';
  return value.length > 18 ? `${value.slice(0, 6)}...${value.slice(-6)}` : value;
}

function readPrivyError(error: unknown) {
  return error instanceof Error ? error.message : String(error || 'Privy action failed.');
}

function PrivyAccountMenu({ authenticated, error, isBusy, onConnect, onDisconnect, onSignOut, privyUserId, walletAddress }: PrivyAccountMenuProps) {
  return (
    <div className='absolute right-0 top-10 z-50 grid w-[min(340px,calc(100vw-32px))] gap-3 rounded-[10px] border border-[#404040] bg-[#272626] p-3 text-white shadow-[0_18px_42px_rgba(0,0,0,0.28)]'>
      <div>
        <p className='m-0 text-[10px] font-black uppercase tracking-[0.08em] text-[#a7a7a7]'>Privy account</p>
        <p className='m-0 mt-1 break-all font-mono text-[12px] leading-5 text-white'>
          {privyUserId ? shortAddress(privyUserId) : authenticated ? 'Authenticated session' : 'Not signed in'}
        </p>
      </div>

      {walletAddress ? (
        <div className='rounded-[8px] bg-white/5 p-2'>
          <p className='m-0 text-[10px] font-black uppercase tracking-[0.08em] text-[#a7a7a7]'>Connected wallet</p>
          <p className='m-0 mt-1 break-all font-mono text-[12px] leading-5 text-white'>{walletAddress}</p>
        </div>
      ) : authenticated ? (
        <p className='m-0 rounded-[8px] bg-white/5 p-2 text-[12px] leading-5 text-[#cfcfcf]'>
          Your Privy identity is still signed in. Reconnect the linked Solana wallet when you are ready to approve an operation.
        </p>
      ) : null}

      {error ? (
        <p role='alert' className='m-0 rounded-[8px] border border-red-300/30 bg-red-400/10 p-2 text-[12px] leading-5 text-red-100'>
          {error}
        </p>
      ) : null}

      <div className='grid gap-2'>
        {!walletAddress && authenticated ? (
          <button
            type='button'
            onClick={onConnect}
            disabled={isBusy}
            className='inline-flex h-9 items-center justify-center gap-2 rounded-[8px] bg-white text-[12px] font-semibold text-[#111111] hover:bg-[#f0f0f0] disabled:cursor-not-allowed disabled:opacity-60'
          >
            {isBusy ? <Loader2 className='animate-spin' size={14} aria-hidden='true' /> : <WalletCards size={14} aria-hidden='true' />}
            Connect wallet
          </button>
        ) : null}
        {walletAddress ? (
          <button
            type='button'
            onClick={onDisconnect}
            disabled={isBusy}
            className='inline-flex h-9 items-center justify-center gap-2 rounded-[8px] border border-white/20 text-[12px] font-semibold text-white hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-60'
          >
            {isBusy ? <Loader2 className='animate-spin' size={14} aria-hidden='true' /> : <Unplug size={14} aria-hidden='true' />}
            Disconnect wallet
          </button>
        ) : null}
        {authenticated ? (
          <button
            type='button'
            onClick={onSignOut}
            disabled={isBusy}
            className='inline-flex h-9 items-center justify-center gap-2 rounded-[8px] border border-red-300/30 text-[12px] font-semibold text-red-100 hover:bg-red-400/10 disabled:cursor-not-allowed disabled:opacity-60'
          >
            <LogOut size={14} aria-hidden='true' />
            Sign out
          </button>
        ) : null}
      </div>
    </div>
  );
}

export default function LiveHeaderPrivyWalletButton({ session }: LiveHeaderPrivyWalletButtonProps) {
  const walletFetcher = useFetcher<RouteActionResult>();
  const { authenticated, connectWallet, logout, ready } = usePrivy();
  const { user, refreshUser } = useUser();
  const { ready: walletsReady, wallets } = useWallets();
  const [menuOpen, setMenuOpen] = useState(false);
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  const [syncedWalletAddress, setSyncedWalletAddress] = useState(session?.walletAddress ?? '');
  const [walletSyncSuppressed, setWalletSyncSuppressed] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isActionRunning, setIsActionRunning] = useState(false);

  const linkedAddresses = useMemo(() => linkedSolanaWalletAddresses(user?.linkedAccounts), [user?.linkedAccounts]);
  const selectedWallet = authenticated ? selectActiveSolanaWallet(wallets, linkedAddresses) : (wallets[0] ?? null);
  const walletAddress = selectedWallet?.address ?? '';
  const isIdentityReady = !authenticated || user !== null;
  const isBusy = walletFetcher.state !== 'idle' || isActionRunning;

  const handlePrivyError = (error: unknown) => {
    setActionError(readPrivyError(error));
    setIsActionRunning(false);
  };

  const { connectWallet: connectExternalWallet } = useConnectWallet({
    onSuccess: () => {
      setActionError(null);
      setIsActionRunning(false);
    },
    onError: handlePrivyError,
  });
  const { linkWallet } = useLinkAccount({
    onSuccess: () => {
      setActionError(null);
      setIsActionRunning(false);
      void refreshUser().catch((error: unknown) => {
        setActionError(readPrivyError(error));
      });
    },
    onError: handlePrivyError,
  });

  useEffect(() => {
    if (ready && walletsReady && isIdentityReady) {
      setLoadTimedOut(false);
      return undefined;
    }

    const timeout = window.setTimeout(() => setLoadTimedOut(true), 8_000);
    return () => window.clearTimeout(timeout);
  }, [isIdentityReady, ready, walletsReady]);

  useEffect(() => {
    if (walletSyncSuppressed) {
      if (!walletAddress) setWalletSyncSuppressed(false);
      return;
    }

    if (!ready || !authenticated || !walletAddress || walletAddress === syncedWalletAddress) {
      return;
    }

    setSyncedWalletAddress(walletAddress);
    walletFetcher.submit(
      {
        _intent: 'wallet-login',
        walletAddress,
        privyUserId: user?.id ?? '',
      },
      { method: 'post', action: '/access' }
    );
  }, [authenticated, ready, syncedWalletAddress, user?.id, walletAddress, walletFetcher, walletSyncSuppressed]);

  const connect = () => {
    if (walletAddress || isActionRunning) return;

    setActionError(null);
    setMenuOpen(false);
    const options = externalSolanaWalletConnectOptions();
    const action = solanaWalletConnectionAction(authenticated, Boolean(selectedWallet), linkedAddresses.size);

    try {
      if (action === 'reconnect') {
        setIsActionRunning(true);
        connectExternalWallet(options);
      } else if (action === 'link') {
        setIsActionRunning(true);
        linkWallet(options);
      } else {
        connectWallet(options);
      }
    } catch (error) {
      handlePrivyError(error);
    }
  };

  const disconnect = async (signOutAfter = false) => {
    setMenuOpen(false);
    setActionError(null);
    setIsActionRunning(true);

    try {
      try {
        await selectedWallet?.disconnect();
      } catch (error) {
        if (!signOutAfter) throw error;
      }

      setWalletSyncSuppressed(true);
      setSyncedWalletAddress('');
      if (signOutAfter) {
        await logout();
      }
    } catch (error) {
      setActionError(readPrivyError(error));
    } finally {
      setIsActionRunning(false);
    }
  };

  if (!ready || !walletsReady || !isIdentityReady) {
    if (loadTimedOut) {
      return (
        <button
          type='button'
          onClick={() => window.location.reload()}
          className='inline-flex h-8 items-center gap-2 rounded-full border border-amber-300/40 bg-amber-400/15 px-4 text-[12px] font-semibold text-amber-50 hover:bg-amber-400/20'
          title='Privy did not finish loading. Check that this curator host is allowed on the configured Privy app.'
        >
          <WalletCards size={15} aria-hidden='true' />
          Wallet unavailable
        </button>
      );
    }

    return (
      <button type='button' disabled className='inline-flex h-8 items-center gap-2 rounded-full bg-[#333333] px-4 text-[12px] font-semibold text-[#fbfbfb]'>
        <Loader2 className='animate-spin' size={14} aria-hidden='true' />
        Wallet
      </button>
    );
  }

  if (!walletAddress && !authenticated) {
    return (
      <button
        type='button'
        onClick={connect}
        disabled={isBusy}
        className='inline-flex h-8 items-center gap-2 rounded-full border border-white/55 bg-white px-4 text-[12px] font-semibold text-[#111111] hover:bg-[#f0f0f0] disabled:cursor-not-allowed disabled:opacity-70'
      >
        {isBusy ? <Loader2 className='animate-spin' size={14} aria-hidden='true' /> : <WalletCards size={15} aria-hidden='true' />}
        Connect wallet
      </button>
    );
  }

  return (
    <div className='relative'>
      <button
        type='button'
        onClick={() => setMenuOpen((open) => !open)}
        className='inline-flex h-8 items-center gap-2 rounded-full border border-emerald-400/35 bg-emerald-400/10 px-4 font-mono text-[12px] font-semibold text-emerald-50 hover:bg-emerald-400/15'
      >
        <CheckCircle2 size={14} aria-hidden='true' />
        {walletAddress ? shortAddress(walletAddress) : 'Privy account'}
        <ChevronDown size={14} aria-hidden='true' />
      </button>

      {menuOpen ? (
        <PrivyAccountMenu
          authenticated={authenticated}
          error={actionError}
          isBusy={isBusy}
          onConnect={connect}
          onDisconnect={() => void disconnect()}
          onSignOut={() => void disconnect(true)}
          privyUserId={user?.id}
          walletAddress={walletAddress}
        />
      ) : null}
    </div>
  );
}
