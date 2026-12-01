import * as Tooltip from '@radix-ui/react-tooltip';
import { Info } from 'lucide-react';
import { cn } from '@/lib/utils';

const InfoIcon = ({
  infoText,
  tone = 'dark',
  align = 'right',
  side = 'bottom',
  isFocusable = true,
}: {
  infoText?: string;
  tone?: 'dark' | 'light';
  /** Edge of the icon the tooltip lines up with; "left" opens it rightwards. */
  align?: 'left' | 'right';
  side?: 'top' | 'bottom';
  isFocusable?: boolean;
}) => {
  const icon = <Info className={cn('w-4 h-4', tone === 'light' ? 'text-white/80' : 'text-text-light-gray dark:text-text-tertiary')} />;
  if (!infoText) {
    return <span className='inline-flex'>{icon}</span>;
  }
  return (
    <Tooltip.Provider delayDuration={0}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <span className='inline-flex cursor-help' tabIndex={isFocusable ? 0 : undefined}>
            {icon}
          </span>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            side={side}
            align={align === 'left' ? 'start' : 'end'}
            sideOffset={8}
            collisionPadding={16}
            className='z-[60] w-56 rounded-md border border-border-subtle bg-white px-3 py-2 font-display text-label-sm leading-snug text-text-black shadow-lg dark:border-lines-base dark:bg-surface-popup dark:text-text-primary'
          >
            {infoText}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
};
export default InfoIcon;
