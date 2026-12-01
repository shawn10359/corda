import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const containerVariants = cva('inline-flex items-center p-0.5 rounded-round border', {
  variants: {
    tone: {
      default: 'border-border-med bg-transparent',
      onDark: 'border-white/20 bg-transparent',
      onGradient: 'border-transparent bg-black/30',
    },
  },
  defaultVariants: {
    tone: 'default',
  },
});

const pillVariants = cva(cn('font-display rounded-round cursor-pointer', 'transition-colors duration-150'), {
  variants: {
    size: {
      xs: 'text-label-sm px-2 py-0.5',
      sm: 'text-label-sm px-3 py-1',
      md: 'text-label-md px-3.5 py-1.5',
    },
  },
  defaultVariants: {
    size: 'md',
  },
});

export interface TogglePillOption {
  label: string;
  value: string;
  /** Renders the pill dimmed and unclickable. Use when a choice exists
   *  in the design but the current data source can't serve it — a
   *  visibly-disabled pill is honest, a silently no-op one isn't. */
  disabled?: boolean;
  /** Native tooltip explaining WHY a pill is disabled. */
  title?: string;
}

export interface TogglePillsProps extends VariantProps<typeof containerVariants> {
  options: readonly TogglePillOption[];
  value: string;
  onChange: (value: string) => void;
  size?: 'xs' | 'sm' | 'md';
  tone?: 'default' | 'onDark' | 'onGradient';
  className?: string;
}

export function TogglePills({ options, value, onChange, size = 'md', tone = 'default', className }: TogglePillsProps) {
  return (
    <div className={cn(containerVariants({ tone }), className)}>
      {options.map((opt) => {
        const isActive = opt.value === value;
        const stateClasses = opt.disabled ? 'bg-transparent text-text-light-gray dark:text-text-muted' : activeClasses(tone, isActive);
        return (
          <button
            key={opt.value}
            type='button'
            disabled={opt.disabled}
            title={opt.title}
            aria-disabled={opt.disabled}
            onClick={() => onChange(opt.value)}
            className={cn(pillVariants({ size }), stateClasses, opt.disabled && 'cursor-not-allowed')}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function activeClasses(tone: 'default' | 'onDark' | 'onGradient' | null | undefined, isActive: boolean): string {
  if (tone === 'onGradient') {
    return isActive ? 'bg-white text-text-black' : 'bg-transparent text-white/70 hover:text-white';
  }
  if (tone === 'onDark') {
    return isActive ? 'bg-white/20 text-white' : 'bg-transparent text-white/60 hover:text-white';
  }
  return isActive
    ? 'bg-text-charcoal text-white dark:bg-control-toggle-active dark:text-text-primary'
    : 'bg-transparent text-text-gray hover:text-text-black dark:text-text-secondary dark:hover:text-text-primary';
}
