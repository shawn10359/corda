import { useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X, ChevronRight, ChevronDown, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useWallet } from '@/components/providers/WalletProvider';

export interface ConnectWalletModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnected: (address: string) => void;
}

export function ConnectWalletModal({ open, onOpenChange, onConnected }: ConnectWalletModalProps) {
  const { wallets, connect } = useWallet();
  const [connectingIdx, setConnectingIdx] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleConnect = async (idx: number) => {
    setConnectingIdx(idx);
    setError(null);
    try {
      await connect(wallets[idx].name);
      // The provider has now set publicKey; pull it from the next render's
      // useWallet, but we already know we succeeded — surface a sentinel.
      onConnected(wallets[idx].name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection failed');
      setConnectingIdx(null);
    }
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className='fixed inset-0 bg-black/40 backdrop-blur-sm z-50 animate-corda-overlay-fade' />
        <div className='fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none'>
          <DialogPrimitive.Content
            className='bg-white dark:bg-surface-primary-panel rounded-xl shadow-modal w-[380px] max-h-[90vh] overflow-y-auto pointer-events-auto animate-corda-overlay-fade focus:outline-none'
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            <div className='p-7 space-y-5'>
              {/* Header */}
              <div className='flex items-center justify-between'>
                <DialogPrimitive.Title className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary'>
                  Connect Wallet
                </DialogPrimitive.Title>
                <DialogPrimitive.Close asChild>
                  <button
                    className='w-8 h-8 rounded-lg border border-border-subtle dark:border-lines-base flex items-center justify-center text-text-gray dark:text-text-secondary hover:text-text-black dark:hover:text-text-primary hover:bg-surface-warm-white dark:hover:bg-surface-sublabel transition-colors'
                    aria-label='Close'
                  >
                    <X className='w-4 h-4' />
                  </button>
                </DialogPrimitive.Close>
              </div>

              <p className='font-display text-label-md text-text-gray dark:text-text-secondary'>Choose a wallet to connect to the Solana network.</p>

              {error && <p className='font-display text-label-sm text-semantic-error dark:text-semantic-error'>{error}</p>}

              {/* Wallet list */}
              <div className='space-y-0'>
                {wallets.map((wallet, i) => (
                  <button
                    key={wallet.name}
                    onClick={() => handleConnect(i)}
                    disabled={connectingIdx !== null}
                    className={cn(
                      'w-full flex items-center gap-3 px-4 h-[56px] rounded-lg transition-colors',
                      connectingIdx === i ? 'bg-surface-warm-white dark:bg-surface-sublabel' : 'hover:bg-surface-warm-white dark:hover:bg-surface-sublabel'
                    )}
                  >
                    <img src={wallet.icon} alt={wallet.name} width={32} height={32} className='w-8 h-8 shrink-0 rounded-lg' />
                    <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary flex-1 text-left'>{wallet.name}</span>
                    {wallet.tag && (
                      <span className='font-display text-label-sm text-text-gray dark:text-text-secondary bg-surface-warm-white dark:bg-surface-sublabel border border-border-subtle dark:border-lines-base rounded-round px-2 py-0.5'>
                        {wallet.tag}
                      </span>
                    )}
                    {connectingIdx === i ? (
                      <Loader2 className='w-4 h-4 text-brand-orange animate-corda-spin' />
                    ) : (
                      <ChevronRight className='w-4 h-4 text-text-light-gray dark:text-text-tertiary' />
                    )}
                  </button>
                ))}
              </div>

              {/* Show more */}
              <button className='w-full flex items-center justify-center gap-1 font-display text-label-md text-text-gray dark:text-text-secondary hover:text-text-charcoal dark:hover:text-text-primary transition-colors py-2'>
                Show uninstalled wallets
                <ChevronDown className='w-3 h-3' />
              </button>

              {/* Terms */}
              <p className='font-display text-label-sm text-text-gray dark:text-text-secondary text-center leading-normal'>
                By connecting a wallet, you agree to our{' '}
                <a href='/terms-of-service' target='_blank' rel='noreferrer' className='text-brand-orange hover:underline'>
                  Terms of Service
                </a>
              </p>
            </div>
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
