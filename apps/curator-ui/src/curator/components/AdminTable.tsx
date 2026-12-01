import * as React from 'react';
import {
  type ColumnDef,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  type PaginationState,
  type SortingState,
  useReactTable,
} from '@tanstack/react-table';
import { ArrowDown, ArrowUp, ArrowUpDown, Search, X } from 'lucide-react';

import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import TablePagination from './TablePagination';

type FilterBase<TData> = {
  id: Extract<keyof TData, string>;
  key?: string;
  label: string;
  accessor?: (row: TData) => unknown;
};

type TextFilter<TData> = FilterBase<TData> & {
  type: 'text';
  placeholder?: string;
};

type SelectFilter<TData> = FilterBase<TData> & {
  type: 'select';
  options: Array<{ label: string; value: string }>;
  allLabel?: string;
};

type NumberFilter<TData> = FilterBase<TData> & {
  type: 'number';
  placeholder?: string;
  operator?: 'gte' | 'lte' | 'eq';
};

type NumberRangeFilter<TData> = FilterBase<TData> & {
  type: 'number-range';
  minPlaceholder?: string;
  maxPlaceholder?: string;
};

type BooleanFilter<TData> = FilterBase<TData> & {
  type: 'boolean';
  activeLabel?: string;
  match?: boolean;
};

export type AdminTableFilter<TData> = TextFilter<TData> | SelectFilter<TData> | NumberFilter<TData> | NumberRangeFilter<TData> | BooleanFilter<TData>;

interface AdminTableProps<TData, TValue> {
  columns: ColumnDef<TData, TValue>[];
  data: TData[];
  filters?: AdminTableFilter<TData>[];
  emptyLabel?: string;
  pageSize?: number;
  density?: 'default' | 'compact';
  initialSorting?: SortingState;
}

export default function AdminTable<TData, TValue>({
  columns,
  data,
  filters = [],
  emptyLabel = 'No rows found.',
  pageSize = 8,
  density = 'compact',
  initialSorting = [],
}: AdminTableProps<TData, TValue>) {
  const [sorting, setSorting] = React.useState<SortingState>(initialSorting);
  const [filterValues, setFilterValues] = React.useState<Record<string, string | boolean | [string, string]>>({});
  const [pagination, setPagination] = React.useState<PaginationState>({ pageIndex: 0, pageSize });
  const filteredData = React.useMemo(
    () => data.filter((row) => filters.every((filter) => matchesAdminFilter(row, filter, filterValues[getFilterKey(filter)]))),
    [data, filterValues, filters]
  );
  const activeFilterCount = React.useMemo(() => Object.values(filterValues).filter(isActiveFilterValue).length, [filterValues]);
  const table = useReactTable({
    data: filteredData,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    state: {
      sorting,
      pagination,
    },
  });

  React.useEffect(() => {
    setPagination((current) => (current.pageIndex === 0 ? current : { ...current, pageIndex: 0 }));
  }, [filteredData.length]);

  return (
    <div className='grid gap-4'>
      {filters.length > 0 && (
        <div className='rounded-[16px] border border-[#dddddd] bg-[#f4f4f4] p-2 shadow-[0_1px_0_rgba(0,0,0,0.02)]'>
          <div className='flex flex-wrap items-center gap-2'>
            {filters.map((filter) => (
              <AdminFilterControl
                key={getFilterKey(filter)}
                filter={filter}
                value={filterValues[getFilterKey(filter)]}
                onChange={(nextValue) => setFilterValues((current) => ({ ...current, [getFilterKey(filter)]: nextValue }))}
              />
            ))}
            <span className='ml-auto inline-flex h-10 items-center rounded-[10px] border border-[#e4e4e4] bg-[#fbfbfb] px-3 text-[12px] font-semibold text-[#777777]'>
              <strong className='mr-1 text-[#1b1a1a]'>{filteredData.length}</strong> / {data.length}
            </span>
            {activeFilterCount > 0 ? (
              <button
                type='button'
                onClick={() => setFilterValues({})}
                className='inline-flex h-10 items-center gap-2 rounded-[10px] border border-[#dddddd] bg-[#fbfbfb] px-3 text-[13px] font-semibold text-[#555555] transition hover:border-[#cfcfcf] hover:bg-white'
              >
                <X size={14} aria-hidden='true' />
                Clear {activeFilterCount}
              </button>
            ) : null}
          </div>
        </div>
      )}

      <div className='overflow-hidden rounded-[16px] border border-[#e8e8e8] bg-[#fbfbfb]'>
        <div className='overflow-x-auto'>
          <Table className='min-w-[680px]'>
            <TableHeader className='bg-[#101010]'>
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id} className='border-[#101010] hover:bg-[#101010]'>
                  {headerGroup.headers.map((header, index) => (
                    <TableHead
                      key={header.id}
                      aria-sort={getAriaSort(header.column.getIsSorted())}
                      className={`h-11 px-6 text-[13px] font-medium text-[#d8d8d8] ${index === 0 ? 'rounded-tl-[16px]' : ''} ${index === headerGroup.headers.length - 1 ? 'rounded-tr-[16px]' : ''}`}
                    >
                      {header.isPlaceholder ? null : header.column.getCanSort() ? (
                        <button
                          type='button'
                          onClick={header.column.getToggleSortingHandler()}
                          className='group inline-flex max-w-full items-center gap-2 text-left transition hover:text-white'
                        >
                          <span className='truncate'>{flexRender(header.column.columnDef.header, header.getContext())}</span>
                          <SortIcon sortState={header.column.getIsSorted()} />
                        </button>
                      ) : (
                        flexRender(header.column.columnDef.header, header.getContext())
                      )}
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.length ? (
                table.getRowModel().rows.map((row) => (
                  <TableRow key={row.id} className='h-[58px] border-[#ebebeb] bg-[#fbfbfb] transition hover:bg-white'>
                    {row.getVisibleCells().map((cell) => (
                      <TableCell key={cell.id} className={density === 'compact' ? 'border-b border-[#ebebeb] px-6 py-3 text-[13px] text-[#555555]' : undefined}>
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={columns.length} className='h-24 text-center text-slate-500'>
                    {emptyLabel}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      <TablePagination
        page={pagination.pageIndex + 1}
        pageCount={table.getPageCount()}
        pageSize={pagination.pageSize}
        totalRows={table.getFilteredRowModel().rows.length}
        onPageChange={(nextPage) => table.setPageIndex(nextPage - 1)}
      />
    </div>
  );
}

function AdminFilterControl<TData>({
  filter,
  onChange,
  value,
}: {
  filter: AdminTableFilter<TData>;
  value: string | boolean | [string, string] | undefined;
  onChange: (value: string | boolean | [string, string]) => void;
}) {
  const controlClassName =
    'h-10 rounded-[10px] border border-[#dddddd] bg-[#fbfbfb] px-3 text-[14px] font-semibold text-[#111111] outline-none transition placeholder:text-[#9e9e9e] focus:border-[#ff5637] focus:ring-2 focus:ring-[#ff5637]/20';

  if (filter.type === 'select') {
    return (
      <label className='min-w-[170px]'>
        <span className='sr-only'>{filter.label}</span>
        <select className={`${controlClassName} w-full`} value={(value as string) ?? ''} onChange={(event) => onChange(event.currentTarget.value)}>
          <option value=''>{filter.allLabel ?? 'All'}</option>
          {filter.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    );
  }

  if (filter.type === 'number') {
    return (
      <label className='min-w-[150px]'>
        <span className='sr-only'>{filter.label}</span>
        <Input
          className='h-10 rounded-[10px] bg-[#fbfbfb] font-semibold'
          inputMode='decimal'
          placeholder={filter.placeholder ?? filter.label}
          value={(value as string) ?? ''}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      </label>
    );
  }

  if (filter.type === 'number-range') {
    const [min = '', max = ''] = Array.isArray(value) ? value : [];

    return (
      <fieldset className='grid gap-1'>
        <legend className='sr-only'>{filter.label}</legend>
        <div className='grid grid-cols-2 gap-2'>
          <Input
            className='h-10 min-w-[112px] rounded-[10px] bg-[#fbfbfb] font-semibold'
            inputMode='decimal'
            placeholder={filter.minPlaceholder ?? 'Min'}
            value={min}
            onChange={(event) => onChange([event.currentTarget.value, max])}
          />
          <Input
            className='h-10 min-w-[112px] rounded-[10px] bg-[#fbfbfb] font-semibold'
            inputMode='decimal'
            placeholder={filter.maxPlaceholder ?? 'Max'}
            value={max}
            onChange={(event) => onChange([min, event.currentTarget.value])}
          />
        </div>
      </fieldset>
    );
  }

  if (filter.type === 'boolean') {
    return (
      <label className='flex h-10 items-center gap-3 rounded-[10px] border border-[#dddddd] bg-[#fbfbfb] px-4 text-[14px] font-semibold text-[#1b1a1a] transition hover:bg-white'>
        <input type='checkbox' checked={value === true} onChange={(event) => onChange(event.currentTarget.checked)} className='size-4 accent-[#ff5637]' />
        {filter.activeLabel ?? filter.label}
      </label>
    );
  }

  return (
    <label className='relative min-w-[260px] flex-1'>
      <span className='sr-only'>{filter.label}</span>
      <Search className='pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#8f8f8f]' aria-hidden='true' />
      <Input
        className='h-10 rounded-[10px] bg-[#fbfbfb] pl-9 font-semibold'
        placeholder={filter.placeholder ?? filter.label}
        value={(value as string) ?? ''}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </label>
  );
}

function SortIcon({ sortState }: { sortState: false | 'asc' | 'desc' }) {
  if (sortState === 'asc') return <ArrowUp size={14} aria-hidden='true' />;
  if (sortState === 'desc') return <ArrowDown size={14} aria-hidden='true' />;
  return <ArrowUpDown size={14} aria-hidden='true' className='text-[#777777]' />;
}

function matchesAdminFilter<TData>(row: TData, filter: AdminTableFilter<TData>, value: string | boolean | [string, string] | undefined) {
  if (!isActiveFilterValue(value)) return true;

  const rawValue = filter.accessor ? filter.accessor(row) : row[filter.id];

  if (filter.type === 'text') {
    return String(rawValue ?? '')
      .toLowerCase()
      .includes(String(value).trim().toLowerCase());
  }

  if (filter.type === 'select') {
    return String(rawValue ?? '') === String(value);
  }

  if (filter.type === 'boolean') {
    return Boolean(rawValue) === (filter.match ?? true);
  }

  const numericValue = parseAdminNumber(rawValue);

  if (filter.type === 'number') {
    const filterNumber = parseAdminNumber(value);
    if (filterNumber === null || numericValue === null) return true;

    if (filter.operator === 'lte') return numericValue <= filterNumber;
    if (filter.operator === 'eq') return numericValue === filterNumber;
    return numericValue >= filterNumber;
  }

  if (filter.type === 'number-range') {
    if (numericValue === null) return true;
    const [min, max] = Array.isArray(value) ? value : ['', ''];
    const minValue = parseAdminNumber(min);
    const maxValue = parseAdminNumber(max);

    return (minValue === null || numericValue >= minValue) && (maxValue === null || numericValue <= maxValue);
  }

  return true;
}

function parseAdminNumber(value: unknown) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(String(value).replace(/[^0-9.-]/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

function isActiveFilterValue(value: string | boolean | [string, string] | undefined) {
  if (Array.isArray(value)) return value.some((item) => item.trim() !== '');
  if (typeof value === 'boolean') return value;
  return typeof value === 'string' && value.trim() !== '';
}

function getFilterKey<TData>(filter: AdminTableFilter<TData>) {
  return filter.key ?? filter.id;
}

function getAriaSort(sortState: false | 'asc' | 'desc') {
  if (sortState === 'asc') return 'ascending';
  if (sortState === 'desc') return 'descending';
  return 'none';
}
