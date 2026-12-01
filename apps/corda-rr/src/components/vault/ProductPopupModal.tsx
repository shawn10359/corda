import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Image as ImageIcon, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface ProductPopupModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  description?: string;
  /** Hero image at the top of the modal. */
  imageUrl?: string;
  imageAlt?: string;
  /** Bottom CTA label and click handler. */
  cta?: { label: string; onClick?: () => void };
}

export function ProductPopupModal({
  open,
  onOpenChange,
  title = 'This is a product ad pop up',
  description = 'Learn more about this product and how it fits into your portfolio.',
  imageUrl,
  imageAlt = '',
  cta = { label: 'View' },
}: ProductPopupModalProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className='fixed inset-0 bg-black/40 backdrop-blur-sm z-50 animate-corda-overlay-fade' />
        <div className='fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none'>
          <DialogPrimitive.Content
            className={cn(
              'bg-white dark:bg-surface-primary-panel',
              'border border-border-subtle dark:border-lines-base',
              'rounded-xl shadow-modal',
              'w-[440px] max-w-full pointer-events-auto overflow-hidden',
              'animate-corda-overlay-fade focus:outline-none',
              'flex flex-col'
            )}
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            <div className='relative'>
              {imageUrl ? (
                <img src={imageUrl} alt={imageAlt} className='w-full aspect-[16/9] object-cover' />
              ) : (
                <div className='w-full aspect-[16/9] bg-surface-sublabel flex items-center justify-center'>
                  <ImageIcon className='w-10 h-10 text-text-tertiary' aria-hidden='true' />
                </div>
              )}
              <DialogPrimitive.Close asChild>
                <button
                  type='button'
                  className='absolute top-3 right-3 w-8 h-8 rounded-md bg-black/40 text-white hover:bg-black/60 flex items-center justify-center'
                  aria-label='Close'
                >
                  <X className='w-4 h-4' />
                </button>
              </DialogPrimitive.Close>
            </div>

            <div className='px-8 pt-6 pb-7 flex flex-col items-center gap-3 text-center'>
              <DialogPrimitive.Title className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary text-balance'>
                {title}
              </DialogPrimitive.Title>
              <p className='font-display text-body-md text-text-gray dark:text-text-secondary text-balance'>{description}</p>
              <button
                type='button'
                onClick={() => {
                  cta.onClick?.();
                  onOpenChange(false);
                }}
                className='mt-2 h-11 px-8 rounded-md bg-text-black text-white font-display font-medium text-label-md hover:bg-text-charcoal transition-colors'
              >
                {cta.label}
              </button>
            </div>
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
