import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface DropdownButtonOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface DropdownButtonProps {
  /** Prefix shown before the colon, e.g. "Status" → "Status: All" */
  labelPrefix: string;
  value: string;
  options: readonly DropdownButtonOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  className?: string;
}

export function DropdownButton({ labelPrefix, value, options, onChange, ariaLabel, className }: DropdownButtonProps) {
  const current = options.find((o) => o.value === value) ?? options[0];

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type='button'
          aria-label={ariaLabel ?? `${labelPrefix} filter`}
          className={cn(
            'group inline-flex items-center gap-1.5 bg-white dark:bg-surface-primary-panel border border-border-med dark:border-lines-base rounded-md',
            'h-9 px-3 font-display text-label-md text-text-black dark:text-text-primary',
            'hover:bg-surface-warm-white dark:hover:bg-surface-sublabel transition-colors',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-orange focus-visible:ring-offset-1',
            className
          )}
        >
          {`${labelPrefix}: ${current?.label ?? ''}`}
          <ChevronDown
            className={cn('w-3.5 h-3.5 text-text-light-gray dark:text-text-tertiary transition-transform duration-150', 'group-data-[state=open]:rotate-180')}
          />
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align='end'
          sideOffset={4}
          className={cn(
            'z-50 min-w-[160px] py-1 bg-white dark:bg-surface-primary-panel border border-border-med dark:border-lines-base rounded-md shadow-md',
            'data-[state=open]:animate-in data-[state=closed]:animate-out',
            'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
            'focus-visible:outline-none'
          )}
        >
          {options.map((opt) => {
            const isSelected = opt.value === value;
            return (
              <DropdownMenu.Item
                key={opt.value}
                disabled={opt.disabled}
                onSelect={() => onChange(opt.value)}
                className={cn(
                  'flex items-center justify-between gap-3 px-3 py-1.5',
                  'font-display text-label-md text-text-black dark:text-text-primary cursor-pointer',
                  'data-[highlighted]:bg-surface-warm-white data-[highlighted]:dark:bg-surface-sublabel',
                  'data-[disabled]:opacity-50 data-[disabled]:cursor-not-allowed',
                  'focus-visible:outline-none'
                )}
              >
                <span>{opt.label}</span>
                {isSelected ? <Check className='w-3.5 h-3.5 text-text-black dark:text-text-primary' /> : <span className='w-3.5 h-3.5' aria-hidden='true' />}
              </DropdownMenu.Item>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
