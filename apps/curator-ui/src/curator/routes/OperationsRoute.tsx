import { AlertTriangle, CheckCircle2, PlugZap } from 'lucide-react';
import { useLoaderData } from 'react-router';
import type { ColumnDef } from '@tanstack/react-table';

import type { Integration, OperationsLoaderData } from '../../app/types';
import AdminTable from '../components/AdminTable';
import StatusPill from '../components/StatusPill';

export default function OperationsRoute() {
  const { fund, integrations, missingBackend } = useLoaderData() as OperationsLoaderData;
  const integrationColumns: ColumnDef<Integration>[] = [
    {
      accessorKey: 'label',
      header: 'Vendor',
      cell: ({ row }) => (
        <div className='grid grid-cols-[30px_minmax(0,1fr)] items-center gap-2'>
          <div className='grid size-[30px] place-items-center rounded-lg bg-blue-50 text-blue-600'>
            <PlugZap size={16} aria-hidden='true' />
          </div>
          <div>
            <strong className='block text-sm text-slate-950'>{row.original.label}</strong>
            <span className='block text-xs text-slate-500'>{row.original.purpose}</span>
          </div>
        </div>
      ),
    },
    {
      accessorKey: 'endpoint',
      header: 'Contract',
      cell: ({ row }) => <span className='font-mono text-xs text-slate-500'>{row.original.endpoint}</span>,
    },
    {
      accessorKey: 'status',
      header: 'Readiness',
      cell: ({ row }) => (
        <div className='grid gap-1'>
          <div>
            <StatusPill status={row.original.status} />
          </div>
          <span className='text-xs leading-5 text-slate-600'>{row.original.next}</span>
        </div>
      ),
    },
  ];

  return (
    <div className='grid gap-4'>
      <section className='grid gap-5 rounded-lg bg-[#090B0F] p-5 text-white md:grid-cols-[minmax(0,1fr)_auto] md:items-center'>
        <div>
          <p className='mb-1 text-[11px] font-black uppercase tracking-[0.08em] text-slate-400'>{fund.ticker} integration map</p>
          <h2 className='m-0 text-4xl font-black leading-none md:text-5xl'>Backend readiness</h2>
        </div>
        <div className='min-w-48 rounded-lg border border-slate-700 p-4'>
          <strong className='block text-4xl font-black'>{integrations.filter((item) => item.status !== 'ready').length}</strong>
          <span className='block text-xs text-slate-400'>open integration tracks</span>
        </div>
      </section>

      <section className='rounded-lg border border-slate-200 bg-white p-4 shadow-[0_18px_50px_rgba(15,23,42,0.10)]'>
        <div className='mb-3 flex items-start justify-between gap-3'>
          <div>
            <p className='mb-1 text-[11px] font-black uppercase tracking-[0.08em] text-slate-500'>Vendors</p>
            <h2 className='m-0 text-lg font-extrabold leading-tight text-slate-950'>Integration contracts</h2>
          </div>
        </div>
        <AdminTable
          columns={integrationColumns}
          data={integrations}
          filters={[
            { type: 'text', id: 'label', label: 'Vendor', placeholder: 'Privy' },
            {
              type: 'select',
              id: 'status',
              label: 'Status',
              options: [
                { label: 'Stubbed', value: 'stubbed' },
                { label: 'Partial', value: 'partial' },
                { label: 'Ready', value: 'ready' },
              ],
            },
          ]}
          initialSorting={[{ id: 'label', desc: false }]}
          pageSize={5}
        />
      </section>

      <section className='rounded-lg border border-slate-200 bg-white p-4 shadow-[0_18px_50px_rgba(15,23,42,0.10)]'>
        <div className='mb-3 flex items-start justify-between gap-3'>
          <div>
            <p className='mb-1 text-[11px] font-black uppercase tracking-[0.08em] text-slate-500'>Critical gaps</p>
            <h2 className='m-0 text-lg font-extrabold leading-tight text-slate-950'>Major missing pieces</h2>
          </div>
        </div>
        <div className='grid gap-2'>
          {missingBackend.map((gap, index) => (
            <article key={gap} className='flex min-h-12 items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3'>
              {index < 2 ? (
                <AlertTriangle className='shrink-0 text-orange-700' size={18} aria-hidden='true' />
              ) : (
                <CheckCircle2 className='shrink-0 text-emerald-700' size={18} aria-hidden='true' />
              )}
              <span className='text-sm text-slate-700'>{gap}</span>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
