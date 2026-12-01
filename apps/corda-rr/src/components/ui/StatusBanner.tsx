import { cva, type VariantProps } from 'class-variance-authority';
import { AlertTriangle, CheckCircle, Info, Lock, XCircle } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

const bannerVariants = cva('rounded-md px-[14px] py-3 space-y-1', {
  variants: {
    variant: {
      warning: 'bg-semantic-warning-bg border border-semantic-warning-border dark:bg-surface-sublabel dark:border-lines-base',
      error: 'bg-semantic-error-bg border border-semantic-error-border dark:bg-surface-sublabel dark:border-lines-base',
      success: 'bg-semantic-success-bg border border-semantic-success-border dark:bg-surface-sublabel dark:border-lines-base',
      info: 'bg-semantic-info-bg border border-semantic-info-border dark:bg-surface-sublabel dark:border-lines-base',
    },
  },
  defaultVariants: {
    variant: 'warning',
  },
});

const iconMap: Record<string, LucideIcon> = {
  warning: AlertTriangle,
  error: XCircle,
  success: CheckCircle,
  info: Info,
};

const titleColorMap: Record<string, string> = {
  warning: 'text-semantic-warning-text dark:text-status-warning',
  error: 'text-semantic-error dark:text-semantic-error',
  success: 'text-semantic-success dark:text-status-success',
  info: 'text-semantic-info dark:text-text-primary',
};

const subColorMap: Record<string, string> = {
  warning: 'text-semantic-warning-subtle dark:text-text-secondary',
  error: 'text-semantic-error/70 dark:text-text-secondary',
  success: 'text-semantic-success/70 dark:text-text-secondary',
  info: 'text-semantic-info/70 dark:text-text-secondary',
};

export interface StatusBannerProps extends VariantProps<typeof bannerVariants> {
  title: string;
  subtitle?: string;
  icon?: LucideIcon;
  className?: string;
}

export function StatusBanner({ variant = 'warning', title, subtitle, icon, className }: StatusBannerProps) {
  const v = variant ?? 'warning';
  const Icon = icon ?? iconMap[v];
  return (
    <div className={cn(bannerVariants({ variant }), className)}>
      <div className='flex items-center gap-2'>
        <Icon className={cn('w-4 h-4 shrink-0', titleColorMap[v])} />
        <span className={cn('font-display font-medium text-label-md', titleColorMap[v])}>{title}</span>
      </div>
      {subtitle && <p className={cn('font-display text-body-sm pl-6', subColorMap[v])}>{subtitle}</p>}
    </div>
  );
}
