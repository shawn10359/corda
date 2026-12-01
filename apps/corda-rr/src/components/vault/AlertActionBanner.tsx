import { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, ChevronUp, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

export type AlertTone = 'error' | 'warning' | 'info';

export interface AlertItem {
  id: string;
  tone: AlertTone;
  title: string;
  timestamp?: string;
  /** Right-aligned label, e.g. "View Details" or "View Details/CTA". */
  ctaLabel?: string;
  onCtaClick?: () => void;
  ctaHref?: string;
}

export interface AlertActionBannerProps {
  /** When only one item is provided the banner renders a single strip;
   *  when multiple are provided it renders the collapsible parent + list. */
  items: AlertItem[];
  /** Heading shown when there are multiple items (defaults to "Multiple Priority Alerts"). */
  groupTitle?: string;
  defaultOpen?: boolean;
  className?: string;
}

export function AlertActionBanner({ items, groupTitle = 'Multiple Priority Alerts', defaultOpen = true, className }: AlertActionBannerProps) {
  const [open, setOpen] = useState(defaultOpen);
  if (items.length === 0) return null;

  if (items.length === 1) {
    return (
      <div className={cn('w-full bg-surface-primary-panel border-b border-lines-base', className)}>
        <div className='max-w-content mx-auto px-8'>
          <AlertRow item={items[0]} />
        </div>
      </div>
    );
  }

  return (
    <div className={cn('w-full bg-surface-primary-panel border-b border-lines-base', className)}>
      <div className='max-w-content mx-auto px-8'>
        <button type='button' onClick={() => setOpen((o) => !o)} aria-expanded={open} className='w-full flex items-center gap-3 py-4 text-left'>
          <span className='w-6 h-6 rounded-full bg-semantic-error flex items-center justify-center shrink-0'>
            <AlertTriangle className='w-3.5 h-3.5 text-white' />
          </span>
          <span className='flex-1 font-display font-medium text-label-md text-text-primary'>{groupTitle}</span>
          {open ? <ChevronUp className='w-4 h-4 text-text-secondary' /> : <ChevronDown className='w-4 h-4 text-text-secondary' />}
        </button>
      </div>
      {open ? (
        <ul className='border-t border-lines-base'>
          {items.map((item) => (
            <li key={item.id} className='border-b last:border-b-0 border-lines-base'>
              <div className='max-w-content mx-auto px-8'>
                <AlertRow item={item} />
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

const ICONS: Record<AlertTone, typeof XCircle> = {
  error: XCircle,
  warning: AlertTriangle,
  info: AlertTriangle,
};

const TINTS: Record<AlertTone, string> = {
  error: 'bg-semantic-error',
  warning: 'bg-status-warning',
  info: 'bg-brand-orange',
};

function AlertRow({ item }: { item: AlertItem }) {
  const Icon = ICONS[item.tone];

  const CTA = item.ctaHref ? (
    <a href={item.ctaHref} className='font-display text-label-md text-text-secondary hover:text-text-primary underline'>
      {item.ctaLabel ?? 'View Details'}
    </a>
  ) : item.onCtaClick ? (
    <button type='button' onClick={item.onCtaClick} className='font-display text-label-md text-text-secondary hover:text-text-primary underline'>
      {item.ctaLabel ?? 'View Details'}
    </button>
  ) : null;

  return (
    <div className='flex items-center gap-3 py-3.5'>
      <span className={cn('w-7 h-7 rounded-full flex items-center justify-center shrink-0', TINTS[item.tone])}>
        <Icon className='w-4 h-4 text-white' aria-hidden='true' />
      </span>
      <div className='flex-1 min-w-0'>
        <p className='font-display font-medium text-label-md text-text-primary truncate'>{item.title}</p>
        {item.timestamp ? <p className='font-display text-body-sm text-text-secondary'>{item.timestamp}</p> : null}
      </div>
      {CTA}
      <ChevronRight className='w-4 h-4 text-text-tertiary shrink-0' />
    </div>
  );
}
