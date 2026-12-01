import * as Popover from '@radix-ui/react-popover';
import { Info } from 'lucide-react';

export function InfoPopover({ infoText, ariaLabel }: { infoText: string; ariaLabel: string }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type='button'
          aria-label={ariaLabel}
          className='inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-white/25 bg-white/10 text-white transition-colors hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white'
        >
          <Info className='h-3.5 w-3.5' aria-hidden='true' />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side='bottom'
          align='start'
          sideOffset={10}
          collisionPadding={16}
          className='z-50 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-border-subtle bg-white px-4 py-3 font-display text-body-sm leading-relaxed text-text-black shadow-xl outline-none dark:border-lines-base dark:bg-surface-popup dark:text-text-primary'
        >
          {infoText}
          <Popover.Arrow className='fill-white dark:fill-surface-popup' />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
