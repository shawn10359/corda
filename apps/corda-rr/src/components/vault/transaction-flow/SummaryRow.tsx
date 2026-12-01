import { Copy, Info } from 'lucide-react';
import { cn } from '@/lib/utils';
import InfoIcon from '@/components/ui/InfoIcon';

export interface SummaryRowProps {
  label: string;
  value: string;
  mono?: boolean;
  hasInfo?: boolean;
  info?: string;
  copyable?: boolean;
}

export function SummaryRow({ label, value, mono = false, hasInfo = false, info, copyable = false }: SummaryRowProps) {
  return (
    <div className='flex items-center justify-between py-3 border-b border-border-subtle dark:border-lines-base last:border-b-0'>
      <span className='flex items-center gap-1 font-display text-label-md text-text-gray dark:text-text-secondary'>
        {label}
        {info ? <InfoIcon infoText={info} align='left' /> : hasInfo && <Info className='w-3 h-3 text-text-light-gray dark:text-text-tertiary' />}
      </span>
      <div className='flex items-center gap-1.5'>
        <span className={cn('text-label-md font-medium text-text-row-value dark:text-text-primary', mono ? 'font-mono' : 'font-display')}>{value}</span>
        {copyable && (
          <button
            className='text-text-light-gray dark:text-text-tertiary hover:text-text-dark-gray dark:hover:text-text-secondary transition-colors'
            aria-label={`Copy ${label}`}
          >
            <Copy className='w-3.5 h-3.5' />
          </button>
        )}
      </div>
    </div>
  );
}
