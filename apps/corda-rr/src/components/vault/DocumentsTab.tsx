import { Download } from 'lucide-react';
import { cn } from '@/lib/utils';
import { track } from '@/lib/analytics';
import { LEGAL_DOCUMENTS, REQUIRED_DOCUMENTS } from '@/lib/legal-documents';
import { EPIC_FACTSHEET_FILENAME, EPIC_FACTSHEET_TITLE, vtokenFactsheetUrl } from '@/lib/factsheet';

export interface DocumentsTabProps {
  className?: string;
}

interface DocumentRow {
  title: string;
  href: string;
  downloadHref: string;
  /** Filename for the `download` attribute; unset for the legal routes, which send their own. */
  downloadName?: string;
}

export function DocumentsTab({ className }: DocumentsTabProps) {
  const factsheetUrl = vtokenFactsheetUrl();
  const rows: DocumentRow[] = [
    ...REQUIRED_DOCUMENTS.map((key) => LEGAL_DOCUMENTS[key]),
    ...(factsheetUrl ? [{ title: EPIC_FACTSHEET_TITLE, href: factsheetUrl, downloadHref: factsheetUrl, downloadName: EPIC_FACTSHEET_FILENAME }] : []),
  ];

  return (
    <div className={cn(className)}>
      <div className='border border-border-subtle dark:border-lines-base rounded-xl overflow-hidden'>
        {/* Title header */}
        <div className='bg-text-charcoal rounded-t-xl px-6 py-4'>
          <h4 className='font-display font-medium text-body-md text-white'>Documents</h4>
        </div>

        {/* Column headers */}
        <div className='grid grid-cols-2 gap-4 px-6 py-2.5 bg-white dark:bg-surface-primary-panel border-b border-border-subtle dark:border-lines-base'>
          {['Name', ''].map((col) => (
            <span key={col || 'action'} className='font-display text-label-sm text-text-gray dark:text-text-secondary'>
              {col}
            </span>
          ))}
        </div>

        {/* Rows */}
        <div className='bg-white dark:bg-surface-primary-panel'>
          {rows.map((doc, i) => (
            <div
              key={`${doc.title}-${i}`}
              className='grid grid-cols-2 gap-4 px-6 py-3.5 border-b border-border-subtle dark:border-lines-base last:border-b-0 hover:bg-surface-warm-white/50 dark:hover:bg-surface-sublabel transition-colors'
            >
              <span className='font-display font-medium text-sm text-text-black dark:text-text-primary'>
                <a
                  href={doc.href}
                  target='_blank'
                  rel='noreferrer'
                  className='text-brand-orange hover:underline'
                  onClick={(e) => {
                    e.stopPropagation();
                    track('document_opened', { document: doc.title, action: 'view', source: 'documents_tab' });
                  }}
                >
                  {doc.title}
                </a>
              </span>
              <span className='font-display font-medium text-sm text-text-black dark:text-text-primary'>
                <a
                  href={doc.downloadHref}
                  target='_blank'
                  rel='noreferrer'
                  download={doc.downloadName}
                  aria-label={`Download ${doc.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    track('document_opened', { document: doc.title, action: 'download', source: 'documents_tab' });
                  }}
                >
                  <Download className='inline-block w-4 h-4' />
                </a>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
