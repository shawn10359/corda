import type { ReactNode } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface RightPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  closeLabel?: string;
  className?: string;
  headerClassName?: string;
  children: ReactNode;
}

export function RightPanel({ open, onOpenChange, title, closeLabel = 'Close', className, headerClassName, children }: RightPanelProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className={cn(
            'fixed inset-0 z-40 bg-black/40 backdrop-blur-sm',
            'data-[state=open]:animate-corda-overlay-fade data-[state=closed]:animate-[corda-overlay-fade_0.2s_ease-in_reverse]'
          )}
        />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className={cn(
            'fixed top-0 right-0 z-50 h-screen w-[400px] max-w-[92vw]',
            'bg-white dark:bg-surface-primary-panel',
            'border-l border-border-subtle dark:border-lines-base',
            'shadow-modal flex flex-col focus:outline-none',
            // The reversed keyframe plays on close; Radix waits for it before unmounting.
            'data-[state=open]:animate-corda-slide-in-right data-[state=closed]:animate-[corda-slide-in-right_0.25s_ease-in_reverse]',
            className
          )}
        >
          <header className={cn('flex items-center justify-between px-6 py-4', headerClassName)}>
            <DialogPrimitive.Title className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary'>{title}</DialogPrimitive.Title>
            <DialogPrimitive.Close
              className='w-8 h-8 rounded-full text-text-gray dark:text-text-secondary hover:text-text-black dark:hover:text-text-primary flex items-center justify-center'
              aria-label={closeLabel}
            >
              <X className='w-4 h-4' />
            </DialogPrimitive.Close>
          </header>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
