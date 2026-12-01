import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { INVESTOR_ELIGIBILITY_REQUIREMENTS } from '@/lib/mock-data';

export interface InvestorEligibilityModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAccept: () => void;
  onDecline: () => void;
}

export function InvestorEligibilityModal({ open, onOpenChange, onAccept, onDecline }: InvestorEligibilityModalProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className='fixed inset-0 bg-black/40 backdrop-blur-sm z-50 animate-corda-overlay-fade' />
        <div className='fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none'>
          <DialogPrimitive.Content
            className='bg-white dark:bg-surface-primary-panel rounded-xl shadow-modal w-full max-w-[760px] max-h-[90vh] overflow-y-auto animate-corda-overlay-fade focus:outline-none pointer-events-auto'
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            <div className='p-8 space-y-6'>
              {/* Header */}
              <div className='flex items-center justify-between'>
                <DialogPrimitive.Title className='font-display font-medium text-xl text-text-black dark:text-text-primary'>
                  Investor Eligibility
                </DialogPrimitive.Title>
                <DialogPrimitive.Close asChild>
                  <button
                    className='p-1 rounded-md text-text-gray dark:text-text-secondary hover:text-text-black dark:hover:text-text-primary hover:bg-surface-warm-white dark:hover:bg-surface-sublabel transition-colors'
                    aria-label='Close'
                  >
                    <X className='w-5 h-5' />
                  </button>
                </DialogPrimitive.Close>
              </div>

              <p className='font-display text-sm text-text-gray dark:text-text-secondary leading-normal'>
                By proceeding with a deposit into the EPIC Yield Vault, you confirm that you have read, understood, and agree to the following requirements:
              </p>

              {/* Requirements */}
              <div className='space-y-5'>
                {INVESTOR_ELIGIBILITY_REQUIREMENTS.map((req) => (
                  <div key={req.num} className='flex gap-4'>
                    <span className='shrink-0 w-7 h-7 rounded-full bg-brand-orange/10 dark:bg-surface-sublabel flex items-center justify-center font-display font-medium text-sm text-brand-orange'>
                      {req.num}
                    </span>
                    <div className='space-y-1 pt-0.5'>
                      <h4 className='font-display font-medium text-sm text-text-black dark:text-text-primary'>{req.title}</h4>
                      <p className='font-display text-sm text-text-gray dark:text-text-secondary leading-normal'>{req.body}</p>
                    </div>
                  </div>
                ))}
              </div>

              {/* Buttons */}
              <div className='flex gap-3 pt-2'>
                <button
                  onClick={onDecline}
                  className='flex-1 h-[52px] rounded-xl font-display font-medium text-body-md border border-border-med dark:border-lines-base text-text-charcoal dark:text-text-primary hover:bg-surface-warm-white dark:hover:bg-surface-sublabel transition-colors'
                >
                  Decline
                </button>
                <button
                  onClick={onAccept}
                  className='flex-1 h-[52px] rounded-xl font-display font-medium text-label-md bg-text-charcoal text-white hover:bg-text-black transition-colors'
                >
                  Accept Terms &amp; Conditions
                </button>
              </div>
            </div>
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
