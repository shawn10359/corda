import { Download, FileText } from 'lucide-react';
import { cn } from '@/lib/utils';
import { track } from '@/lib/analytics';
import { EPIC_FACTSHEET_FILENAME, EPIC_FACTSHEET_TITLE, vtokenFactsheetUrl } from '@/lib/factsheet';

export interface FactsheetCardProps {
  className?: string;
}

/// "New to EPIC?" card above the deposit panel. Renders nothing when this
/// environment has no factsheet URL configured.
export function FactsheetCard({ className }: FactsheetCardProps) {
  const url = vtokenFactsheetUrl();
  if (!url) return null;

  return (
    <section
      className={cn('rounded-xl border bg-white dark:bg-surface-base border-border-med dark:border-lines-base', 'p-5 flex items-center gap-4', className)}
    >
      <span className='w-12 h-12 rounded-md flex items-center justify-center shrink-0 bg-brand-orange/10 text-brand-orange'>
        <FileText className='w-6 h-6' />
      </span>
      <div className='min-w-0 flex-1 flex flex-col gap-0.5'>
        <span className='font-display text-label-sm text-text-light-gray dark:text-text-tertiary'>New to EPIC?</span>
        <h3 className='font-display font-medium text-label-lg text-text-black dark:text-text-primary'>{EPIC_FACTSHEET_TITLE}</h3>
        <p className='font-display text-body-sm text-text-gray dark:text-text-secondary'>Strategy, fees, liquidity and key risks</p>
      </div>
      <a
        href={url}
        target='_blank'
        rel='noreferrer'
        download={EPIC_FACTSHEET_FILENAME}
        aria-label={`Download ${EPIC_FACTSHEET_TITLE} (PDF)`}
        onClick={() => track('document_opened', { document: EPIC_FACTSHEET_TITLE, action: 'download', source: 'factsheet_card' })}
        className='shrink-0 inline-flex items-center gap-1.5 h-9 px-4 rounded-full border border-brand-orange text-brand-orange font-display font-medium text-label-md hover:bg-brand-orange/10 transition-colors'
      >
        <Download className='w-4 h-4' />
        PDF
      </a>
    </section>
  );
}
