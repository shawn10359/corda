import { cn } from '@/lib/utils';

export interface PaginationProps {
  page: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  className?: string;
}

function getPageRange(page: number, totalPages: number): (number | 'ellipsis')[] {
  if (totalPages <= 5) return Array.from({ length: totalPages }, (_, i) => i + 1);
  const pages: (number | 'ellipsis')[] = [1, 2, 3];
  if (page > 4) pages.push('ellipsis');
  if (totalPages > 3) pages.push(totalPages);
  return pages;
}

export function Pagination({ page, totalPages, totalItems, pageSize, onPageChange, className }: PaginationProps) {
  const start = (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, totalItems);
  const pages = getPageRange(page, totalPages);

  return (
    <div className={cn('flex items-center justify-between', className)}>
      <span className='font-display text-sm text-text-gray dark:text-text-secondary'>
        <span className='text-brand-orange'>
          {start}-{end}
        </span>{' '}
        of {totalItems}
      </span>

      <div className='flex items-center gap-1'>
        <button
          type='button'
          onClick={() => onPageChange(Math.max(1, page - 1))}
          disabled={page === 1}
          className='px-2.5 py-1 rounded-md border border-border-subtle dark:border-lines-base text-xs text-text-gray dark:text-text-secondary hover:bg-surface-warm-white dark:hover:bg-surface-sublabel transition-colors disabled:opacity-40 disabled:cursor-default'
          aria-label='Previous page'
        >
          &lt;
        </button>

        {pages.map((p, i) =>
          p === 'ellipsis' ? (
            <span key={`e-${i}`} className='text-text-light-gray dark:text-text-tertiary text-xs px-1'>
              …
            </span>
          ) : (
            <button
              key={p}
              type='button'
              onClick={() => onPageChange(p)}
              className={cn(
                'px-2.5 py-1 rounded-md text-xs transition-colors',
                p === page
                  ? 'bg-brand-orange text-white'
                  : 'border border-border-subtle dark:border-lines-base text-text-gray dark:text-text-secondary hover:bg-surface-warm-white dark:hover:bg-surface-sublabel'
              )}
              aria-current={p === page ? 'page' : undefined}
            >
              {p}
            </button>
          )
        )}

        <button
          type='button'
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
          disabled={page === totalPages}
          className='px-2.5 py-1 rounded-md border border-border-subtle dark:border-lines-base text-xs text-text-gray dark:text-text-secondary hover:bg-surface-warm-white dark:hover:bg-surface-sublabel transition-colors disabled:opacity-40 disabled:cursor-default'
          aria-label='Next page'
        >
          &gt;
        </button>
        <button
          type='button'
          onClick={() => onPageChange(totalPages)}
          disabled={page === totalPages}
          className='px-2.5 py-1 rounded-md border border-border-subtle dark:border-lines-base text-xs font-medium text-text-gray dark:text-text-secondary hover:bg-surface-warm-white dark:hover:bg-surface-sublabel transition-colors disabled:opacity-40 disabled:cursor-default'
        >
          Last
        </button>
      </div>
    </div>
  );
}
