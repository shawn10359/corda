import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const cardVariants = cva('rounded-xl', {
  variants: {
    variant: {
      elevated: 'bg-white dark:bg-surface-primary-panel shadow-card border border-border-subtle dark:border-lines-base',
      bordered: 'bg-surface-warm-white dark:bg-surface-base border border-border-med dark:border-lines-base',
      flat: 'bg-white dark:bg-surface-primary-panel border border-border-subtle dark:border-lines-base',
    },
    padding: {
      none: '',
      sm: 'p-4',
      md: 'p-6',
      lg: 'p-8',
    },
  },
  defaultVariants: {
    variant: 'elevated',
    padding: 'md',
  },
});

export interface CardProps extends React.HTMLAttributes<HTMLDivElement>, VariantProps<typeof cardVariants> {
  children: React.ReactNode;
}

export function Card({ variant, padding, className, children, ...props }: CardProps) {
  return (
    <div className={cn(cardVariants({ variant, padding }), className)} {...props}>
      {children}
    </div>
  );
}
