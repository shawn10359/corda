import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const cardVariants = cva('bg-white dark:bg-surface-primary-panel rounded-xl shadow-modal p-7 flex flex-col items-center text-center', {
  variants: {
    width: {
      sm: 'w-[380px]',
      md: 'w-[560px]',
    },
  },
  defaultVariants: {
    width: 'sm',
  },
});

/* "hero" is the terminal-state treatment (access restricted, terms declined):
   a larger title and wider body block for a card that owns the whole screen
   rather than sitting mid-flow. */
const titleVariants = cva('font-display font-medium text-text-black dark:text-text-primary', {
  variants: {
    emphasis: {
      default: 'text-body-lg mb-1',
      hero: 'text-heading-md mb-3',
    },
  },
  defaultVariants: {
    emphasis: 'default',
  },
});

const descriptionVariants = cva('font-display text-text-gray dark:text-text-secondary leading-normal', {
  variants: {
    emphasis: {
      default: 'text-label-md max-w-[320px] mb-5',
      hero: 'text-body-lg max-w-[440px] mb-2',
    },
  },
  defaultVariants: {
    emphasis: 'default',
  },
});

export interface EntryFlowCardProps extends VariantProps<typeof cardVariants>, VariantProps<typeof titleVariants> {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  children?: React.ReactNode;
  className?: string;
}

export function EntryFlowCard({ icon, title, description, children, width, emphasis, className }: EntryFlowCardProps) {
  return (
    <div className={cn(cardVariants({ width }), className)}>
      {icon && <div className='mb-5'>{icon}</div>}
      <h2 className={titleVariants({ emphasis })}>{title}</h2>
      {description && <p className={descriptionVariants({ emphasis })}>{description}</p>}
      {children}
    </div>
  );
}
