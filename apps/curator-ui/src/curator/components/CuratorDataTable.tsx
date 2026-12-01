import type * as React from 'react';
import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';

import { cn } from '@/lib/utils';
import TablePagination from './TablePagination';

export interface CuratorDataColumn<TData> {
  id: string;
  header?: React.ReactNode;
  width: number;
  className?: string;
  headerClassName?: string;
  sortable?: boolean;
  sortValue?: (row: TData) => number | string | null | undefined;
  render: (row: TData, index: number) => React.ReactNode;
}

type TableSortState = {
  id: string;
  desc: boolean;
} | null;

interface CuratorDataTableProps<TData> {
  columns: Array<CuratorDataColumn<TData>>;
  rows: TData[];
  rowKey: (row: TData, index: number) => string;
  minWidth?: number;
  pageSize?: number;
  totalRows?: number;
  className?: string;
  defaultSort?: TableSortState;
}

export default function CuratorDataTable<TData>({
  columns,
  defaultSort = null,
  rows,
  rowKey,
  minWidth = 1180,
  pageSize = 10,
  totalRows,
  className,
}: CuratorDataTableProps<TData>) {
  const [page, setPage] = useState(1);
  const [sortState, setSortState] = useState<TableSortState>(defaultSort);
  const sortedRows = useMemo(() => {
    if (!sortState) return rows;

    const column = columns.find((candidate) => candidate.id === sortState.id);
    if (!column?.sortValue) return rows;

    return [...rows].sort((a, b) => {
      const result = compareSortValues(column.sortValue?.(a), column.sortValue?.(b));
      return sortState.desc ? -result : result;
    });
  }, [columns, rows, sortState]);
  const effectiveTotal = totalRows ?? sortedRows.length;
  const pageCount = Math.max(Math.ceil(effectiveTotal / pageSize), 1);
  const rowOffset = (page - 1) * pageSize;
  const visibleRows = useMemo(
    () => (sortedRows.length > pageSize ? sortedRows.slice(rowOffset, rowOffset + pageSize) : sortedRows),
    [pageSize, rowOffset, sortedRows]
  );

  useEffect(() => {
    setPage((currentPage) => Math.min(currentPage, pageCount));
  }, [pageCount]);

  useEffect(() => {
    setPage(1);
  }, [rows, sortState]);

  const toggleSort = (column: CuratorDataColumn<TData>) => {
    if (!column.sortable || !column.sortValue) return;

    setSortState((current) => {
      if (current?.id !== column.id) return { id: column.id, desc: false };
      if (!current.desc) return { id: column.id, desc: true };
      return null;
    });
  };

  return (
    <div className={cn('overflow-hidden rounded-[14px] border border-[#e7e7e7] bg-[#fbfbfb] shadow-[0_1px_0_rgba(0,0,0,0.02)]', className)}>
      <div className='grid gap-3 p-3 md:hidden'>
        {visibleRows.length ? (
          visibleRows.map((row, rowIndex) => {
            const globalIndex = rowOffset + rowIndex;

            return (
              <article key={rowKey(row, globalIndex)} className='grid gap-3 rounded-[10px] border border-[#eeeeee] bg-white p-4'>
                {columns.map((column) => (
                  <div key={column.id} className='grid grid-cols-[120px_minmax(0,1fr)] items-start gap-3 text-[12px] leading-4'>
                    <span className='font-semibold text-[#8e8e8e]'>{column.header || (column.id === 'action' ? 'Action' : column.id)}</span>
                    <span className={cn('min-w-0 text-[#1b1a1a]', column.className)}>{column.render(row, globalIndex)}</span>
                  </div>
                ))}
              </article>
            );
          })
        ) : (
          <div className='rounded-[10px] border border-[#eeeeee] bg-white p-6 text-center text-[13px] font-semibold text-[#777777]'>No rows found.</div>
        )}
      </div>

      <div className='hidden overflow-x-auto md:block'>
        <table className='w-full table-fixed border-collapse' style={{ minWidth }}>
          <colgroup>
            {columns.map((column) => (
              <col key={column.id} style={{ width: column.width }} />
            ))}
          </colgroup>
          <thead>
            <tr className='bg-[#1b1a1a]'>
              {columns.map((column, index) => {
                const sortDirection = sortState?.id === column.id ? (sortState.desc ? 'desc' : 'asc') : false;

                return (
                  <th
                    key={column.id}
                    aria-sort={getAriaSort(sortDirection)}
                    className={cn(
                      'h-11 whitespace-nowrap px-6 text-left text-[13px] font-medium leading-4 text-[#c4c4c4]',
                      index === 0 && 'rounded-tl-[14px]',
                      index === columns.length - 1 && 'rounded-tr-[14px]',
                      column.headerClassName
                    )}
                  >
                    {column.sortable && column.sortValue ? (
                      <button
                        type='button'
                        onClick={() => toggleSort(column)}
                        className='group inline-flex max-w-full items-center gap-2 text-left transition hover:text-white'
                      >
                        <span className='truncate'>{column.header}</span>
                        <DataTableSortIcon sortState={sortDirection} />
                      </button>
                    ) : (
                      column.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visibleRows.length ? (
              visibleRows.map((row, rowIndex) => {
                const globalIndex = rowOffset + rowIndex;

                return (
                  <tr key={rowKey(row, globalIndex)} className='h-[56px] border-b border-[#eeeeee] bg-[#fbfbfb] transition hover:bg-white'>
                    {columns.map((column) => (
                      <td key={column.id} className={cn('h-[56px] px-6 align-middle text-[13px] font-normal leading-4 text-[#555555]', column.className)}>
                        {column.render(row, globalIndex)}
                      </td>
                    ))}
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={columns.length} className='h-24 px-6 text-center text-[13px] font-semibold text-[#777777]'>
                  No rows found.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <TablePagination page={page} pageCount={pageCount} pageSize={pageSize} totalRows={effectiveTotal} onPageChange={setPage} />
    </div>
  );
}

function DataTableSortIcon({ sortState }: { sortState: false | 'asc' | 'desc' }) {
  if (sortState === 'asc') return <ArrowUp size={13} aria-hidden='true' />;
  if (sortState === 'desc') return <ArrowDown size={13} aria-hidden='true' />;
  return <ArrowUpDown size={13} aria-hidden='true' className='text-[#777777] opacity-70 transition group-hover:text-white group-hover:opacity-100' />;
}

function compareSortValues(left: number | string | null | undefined, right: number | string | null | undefined) {
  if (left === right) return 0;
  if (left === null || left === undefined) return 1;
  if (right === null || right === undefined) return -1;
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  return String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: 'base' });
}

function getAriaSort(sortState: false | 'asc' | 'desc') {
  if (sortState === 'asc') return 'ascending';
  if (sortState === 'desc') return 'descending';
  return 'none';
}
