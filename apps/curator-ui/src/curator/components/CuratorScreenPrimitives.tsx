import type * as React from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';

import { cn } from '@/lib/utils';
import CuratorPanel, { CuratorFieldCard } from './CuratorPanel';
import StatusPill from './StatusPill';

export function DetailGrid({ items }: { items: Array<[string, React.ReactNode]> }) {
  return (
    <div className='grid gap-3 md:grid-cols-2'>
      {items.map(([label, value]) => (
        <CuratorFieldCard key={label} label={label} value={value} />
      ))}
    </div>
  );
}

export function FieldRows({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <div className='grid gap-1'>
      {rows.map(([label, value]) => (
        <div key={label} className='flex min-h-10 items-center justify-between gap-4 border-b border-[#e8e8e8] py-2 text-[13px]'>
          <span className='font-semibold uppercase text-[#999999]'>{label}</span>
          <strong className='max-w-[62%] break-words text-right font-semibold text-[#111111]'>{value}</strong>
        </div>
      ))}
    </div>
  );
}

export function SoftCard({ children, className }: { children: React.ReactNode; className?: string }) {
  return <article className={cn('rounded-[14px] border border-[#e1e1e1] bg-[#fbfbfb] p-4', className)}>{children}</article>;
}

export function ChangeBand({
  beforeLabel,
  beforeValue,
  afterLabel,
  afterValue,
}: {
  beforeLabel: string;
  beforeValue: string;
  afterLabel: string;
  afterValue: string;
}) {
  return (
    <div className='grid gap-3 md:grid-cols-[1fr_48px_1fr] md:items-center'>
      <SoftCard className='bg-[#171717] text-white'>
        <span className='block text-[11px] font-semibold uppercase text-zinc-500'>{beforeLabel}</span>
        <strong className='mt-2 block text-[22px] font-semibold'>{beforeValue}</strong>
      </SoftCard>
      <span className='hidden size-9 place-items-center justify-self-center rounded-full bg-[#ff5637] text-sm font-semibold text-white md:grid'>v</span>
      <SoftCard className='border-[#ff5637] bg-[#ff5637] text-white'>
        <span className='block text-[11px] font-semibold uppercase text-white/70'>{afterLabel}</span>
        <strong className='mt-2 block text-[22px] font-semibold'>{afterValue}</strong>
      </SoftCard>
    </div>
  );
}

export function ToastList({ title, items }: { title: string; items: Array<[string, string, string]> }) {
  return (
    <CuratorPanel eyebrow='Feedback' title={title}>
      <div className='grid gap-2'>
        {items.map(([heading, detail, status]) => (
          <article key={heading} className='grid grid-cols-[34px_minmax(0,1fr)_auto] items-center gap-3 rounded-[14px] border border-[#e1e1e1] bg-white p-3'>
            <span className='grid size-[34px] place-items-center rounded-[10px] bg-[#111111] text-white'>
              {status === 'blocked' ? <AlertTriangle size={16} aria-hidden='true' /> : <CheckCircle2 size={16} aria-hidden='true' />}
            </span>
            <span className='min-w-0'>
              <strong className='block truncate text-[14px] font-semibold text-[#111111]'>{heading}</strong>
              <span className='block truncate text-[12px] text-[#777777]'>{detail}</span>
            </span>
            <StatusPill status={status} />
          </article>
        ))}
      </div>
    </CuratorPanel>
  );
}
