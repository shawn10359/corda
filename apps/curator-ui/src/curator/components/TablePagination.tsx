import type * as React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { cn } from '@/lib/utils';

interface TablePaginationProps {
  page: number;
  pageCount: number;
  pageSize: number;
  totalRows: number;
  onPageChange: (page: number) => void;
  className?: string;
}

export default function TablePagination({ className, onPageChange, page, pageCount, pageSize, totalRows }: TablePaginationProps) {
  const safePageCount = Math.max(pageCount, 1);
  const safePage = Math.min(Math.max(page, 1), safePageCount);
  const start = totalRows === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const end = Math.min(safePage * pageSize, totalRows);
  const pages = getVisiblePages(safePage, safePageCount);

  return (
    <div
      className={cn(
        'flex min-h-16 flex-col gap-3 border-t border-[#eeeeee] bg-[#fbfbfb] px-4 py-4 text-[14px] leading-4 sm:flex-row sm:items-center sm:justify-between sm:px-6',
        className
      )}
    >
      <p className='m-0 whitespace-nowrap'>
        <span className='font-semibold text-[#1b1a1a]'>
          {start}-{end}
        </span>
        <span className='text-[#9e9e9e]'> of {totalRows}</span>
      </p>
      <div className='flex min-w-0 flex-wrap items-center gap-2 sm:justify-end'>
        <PaginationButton ariaLabel='Previous page' disabled={safePage <= 1} onClick={() => onPageChange(safePage - 1)}>
          <ChevronLeft size={16} aria-hidden='true' />
        </PaginationButton>
        <div className='flex min-w-0 flex-wrap items-center gap-1'>
          {pages.map((pageItem, index) =>
            pageItem === 'ellipsis' ? (
              <span key={`ellipsis-${index}`} className='grid h-8 min-w-8 place-items-center rounded-[8px] px-2 text-[12px] font-medium text-[#555555]'>
                ...
              </span>
            ) : (
              <button
                key={pageItem}
                type='button'
                onClick={() => onPageChange(pageItem)}
                aria-current={pageItem === safePage ? 'page' : undefined}
                className={cn(
                  'grid h-8 min-w-8 place-items-center rounded-[8px] border border-[#eeeeee] px-3 text-[12px] font-medium text-[#555555] transition',
                  pageItem === safePage ? 'border-[#1b1a1a] bg-[#1b1a1a] text-[#fbfbfb]' : 'bg-[#eeeeee] hover:border-[#cfcfcf] hover:bg-[#e4e4e4]'
                )}
              >
                {pageItem}
              </button>
            )
          )}
        </div>
        <PaginationButton ariaLabel='Next page' disabled={safePage >= safePageCount} onClick={() => onPageChange(safePage + 1)}>
          <ChevronRight size={16} aria-hidden='true' />
        </PaginationButton>
        <button
          type='button'
          disabled={safePage >= safePageCount}
          onClick={() => onPageChange(safePageCount)}
          className='grid h-8 place-items-center rounded-[8px] border border-[#eeeeee] bg-[#eeeeee] px-4 text-[12px] font-medium text-[#555555] transition hover:border-[#cfcfcf] hover:bg-[#e4e4e4] disabled:cursor-not-allowed disabled:opacity-45'
        >
          Last
        </button>
      </div>
    </div>
  );
}

function PaginationButton({
  ariaLabel,
  children,
  disabled,
  onClick,
}: {
  ariaLabel: string;
  children: React.ReactNode;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type='button'
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onClick}
      className='grid size-8 place-items-center rounded-[8px] border border-[#eeeeee] bg-[#eeeeee] text-[#555555] transition hover:border-[#cfcfcf] hover:bg-[#e4e4e4] disabled:cursor-not-allowed disabled:opacity-45'
    >
      {children}
    </button>
  );
}

function getVisiblePages(current: number, pageCount: number) {
  if (pageCount <= 6) {
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }

  const pages = new Set([1, pageCount, current - 1, current, current + 1]);
  const sortedPages = [...pages].filter((page) => page >= 1 && page <= pageCount).sort((a, b) => a - b);

  return sortedPages.flatMap((page, index) => {
    const previous = sortedPages[index - 1];
    if (!previous || page - previous === 1) return [page];
    return ['ellipsis' as const, page];
  });
}
