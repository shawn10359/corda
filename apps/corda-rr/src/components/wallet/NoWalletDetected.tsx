import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Wallet, X } from 'lucide-react';

export const NO_WALLET_TITLE = 'Getting a wallet';
export const NO_WALLET_DESCRIPTION =
  'Connect Wallet offers a QR code you can scan with a Solana wallet on your phone. If you would rather use your browser, install an extension such as Phantom or Solflare, then try Connect Wallet again.';

export function NoWalletModal({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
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
              <div className='flex items-start justify-between gap-3'>
                <div className='flex items-center gap-3'>
                  <div className='w-10 h-10 rounded-full bg-surface-warm-white dark:bg-surface-sublabel flex items-center justify-center shrink-0'>
                    <Wallet className='w-5 h-5 text-text-gray dark:text-text-secondary' />
                  </div>
                  <DialogPrimitive.Title className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary'>
                    {NO_WALLET_TITLE}
                  </DialogPrimitive.Title>
                </div>
                <DialogPrimitive.Close asChild>
                  <button
                    className='w-8 h-8 shrink-0 rounded-lg border border-border-subtle dark:border-lines-base flex items-center justify-center text-text-gray dark:text-text-secondary hover:text-text-black dark:hover:text-text-primary hover:bg-surface-warm-white dark:hover:bg-surface-sublabel transition-colors'
                    aria-label='Close'
                  >
                    <X className='w-4 h-4' />
                  </button>
                </DialogPrimitive.Close>
              </div>

              <DialogPrimitive.Description className='font-display text-label-md text-text-gray dark:text-text-secondary leading-normal'>
                {NO_WALLET_DESCRIPTION}
              </DialogPrimitive.Description>
            </div>
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
