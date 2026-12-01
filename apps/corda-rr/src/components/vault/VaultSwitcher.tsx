import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface VaultOption {
  id: string;
  name: string;
  logoUrl?: string;
}

export interface VaultSwitcherProps {
  value: string;
  options: VaultOption[];
  onChange?: (id: string) => void;
  className?: string;
  /**
   * When true the trigger renders as a small bordered square with only a
   * chevron icon. Use this variant inside VaultHeader where the vault name
   * and token-type badge are already displayed separately.
   */
  compact?: boolean;
}

export function VaultSwitcher({ value, options, onChange, className, compact = false }: VaultSwitcherProps) {
  const current = options.find((o) => o.id === value) ?? options[0];
  if (!current) return null;

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        className={cn(
          compact
            ? [
                'w-7 h-7 rounded-md border border-lines-base',
                'text-text-secondary hover:text-text-primary hover:border-text-tertiary',
                'inline-flex items-center justify-center',
                'transition-colors outline-none',
                'focus-visible:ring-2 focus-visible:ring-brand-orange focus-visible:ring-offset-1',
              ]
            : [
                'inline-flex items-center gap-2 h-8 px-3 rounded-md',
                'bg-white/15 backdrop-blur-sm text-white',
                'hover:bg-white/25 transition-colors outline-none',
                'focus-visible:ring-2 focus-visible:ring-white/30',
              ],
          className
        )}
      >
        {compact ? (
          <ChevronDown className='w-3.5 h-3.5' />
        ) : (
          <>
            <VaultIcon option={current} className='w-4 h-4' />
            <span className='font-display font-medium text-label-sm'>{current.name}</span>
            <ChevronDown className='w-3.5 h-3.5 text-white/85' />
          </>
        )}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align='start'
          sideOffset={6}
          className={cn(
            'min-w-[240px] z-50 rounded-md py-1 shadow-modal overflow-hidden',
            'bg-white border border-border-subtle',
            'dark:bg-surface-popup dark:border-lines-base'
          )}
        >
          {options.map((opt) => (
            <DropdownMenu.Item
              key={opt.id}
              onSelect={() => onChange?.(opt.id)}
              className={cn(
                'flex items-center gap-2 px-3 h-10 cursor-pointer outline-none',
                'font-display text-label-md text-text-black dark:text-text-primary',
                'data-[highlighted]:bg-surface-warm-white dark:data-[highlighted]:bg-surface-sublabel'
              )}
            >
              <VaultIcon option={opt} className='w-5 h-5' />
              <span className='flex-1 truncate'>{opt.name}</span>
              {opt.id === value ? <Check className='w-4 h-4 text-brand-orange' /> : null}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function VaultIcon({ option, className }: { option: VaultOption; className?: string }) {
  if (option.logoUrl) {
    return <img src={option.logoUrl} alt='' className={cn('rounded-sm object-cover', className)} />;
  }
  const initial = option.name.charAt(0).toUpperCase();
  return (
    <span className={cn('rounded-sm bg-brand-orange text-white inline-flex items-center justify-center font-display font-medium text-label-sm', className)}>
      {initial}
    </span>
  );
}
