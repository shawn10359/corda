import type { ColumnDef } from '@tanstack/react-table';

import type { InvestorOrder } from '../../app/types';
import AdminTable from './AdminTable';
import StatusPill from './StatusPill';

export default function OrderTable({ orders }: { orders: InvestorOrder[] }) {
  const columns: ColumnDef<InvestorOrder>[] = [
    {
      accessorKey: 'id',
      header: 'ID',
      cell: ({ row }) => <span className='font-mono text-xs text-slate-500'>{row.original.id}</span>,
    },
    { accessorKey: 'type', header: 'Type' },
    {
      accessorKey: 'amount',
      header: 'Amount',
      cell: ({ row }) => `${row.original.amount.toLocaleString()} ${row.original.asset}`,
    },
    { accessorKey: 'route', header: 'Route' },
    {
      accessorKey: 'status',
      header: 'Status',
      cell: ({ row }) => <StatusPill status={row.original.status} />,
    },
  ];

  return (
    <section className='rounded-lg border border-slate-200 bg-white p-4 shadow-[0_18px_50px_rgba(15,23,42,0.10)]'>
      <div className='mb-3 flex items-start justify-between gap-3'>
        <div>
          <p className='mb-1 text-[11px] font-black uppercase tracking-[0.08em] text-slate-500'>Orders</p>
          <h2 className='m-0 text-lg font-extrabold leading-tight text-slate-950'>Investor activity</h2>
        </div>
      </div>
      <AdminTable
        columns={columns}
        data={orders}
        filters={[
          { type: 'text', id: 'id', label: 'Order', placeholder: 'SUB-1042' },
          { type: 'number-range', id: 'amount', label: 'Amount', minPlaceholder: 'Min', maxPlaceholder: 'Max' },
          {
            type: 'select',
            id: 'type',
            label: 'Type',
            options: [
              { label: 'Subscription', value: 'subscription' },
              { label: 'Redemption', value: 'redemption' },
            ],
          },
        ]}
        initialSorting={[{ id: 'amount', desc: true }]}
      />
    </section>
  );
}
