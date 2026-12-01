import { CheckCircle2, Clock3 } from 'lucide-react';

import { formatSettlementCutoff, isEarlyCloseCutoff, settlementCountdown, settlementCutoffLabel, type SettlementCycle } from './settlementCycle';

export default function SettlementCycleIndicator({
  cycle,
  now,
  readyCount,
  waitingCount,
  unavailable = false,
  waitingReason,
}: {
  cycle: SettlementCycle;
  now: number;
  readyCount: number;
  waitingCount: number;
  unavailable?: boolean;
  waitingReason?: string;
}) {
  const ready = !unavailable && readyCount > 0 && !waitingReason;
  return (
    <section aria-label='Subscription cycle' className='grid gap-4 rounded-[12px] border border-[#dedede] bg-white p-5 lg:grid-cols-3'>
      <div>
        <span className='block text-[11px] font-semibold uppercase tracking-[0.08em] text-[#777777]'>Cycle cutoff</span>
        <div className='mt-2 flex flex-wrap items-center gap-2'>
          <strong className='text-[18px] font-semibold text-[#111111]'>{settlementCutoffLabel(cycle.nextCutoff)}</strong>
          {isEarlyCloseCutoff(cycle) ? (
            <span className='rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800'>Early close</span>
          ) : null}
        </div>
        <p className='m-0 mt-1 text-[12px] leading-5 text-[#777777]'>
          {cycle.intervalMinutes === null ? 'Monday–Friday' : `Cutoff every ${cycle.intervalMinutes} minutes`} · New York time
        </p>
        <p className='m-0 mt-1 text-[12px] leading-5 text-[#777777]'>Last cutoff: {formatSettlementCutoff(cycle.lastCutoff)}</p>
      </div>
      <div>
        <span className='block text-[11px] font-semibold uppercase tracking-[0.08em] text-[#777777]'>Deployment status</span>
        <div
          role='status'
          className={`mt-2 inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[13px] font-semibold ${ready ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'}`}
        >
          {ready ? <CheckCircle2 size={15} aria-hidden='true' /> : <Clock3 size={15} aria-hidden='true' />}
          {unavailable ? 'Status unavailable' : ready ? 'Ready to approve' : 'Waiting'}
        </div>
        <p className='m-0 mt-2 text-[12px] leading-5 text-[#666666]'>
          {unavailable
            ? 'Refresh the queue to check deployment readiness.'
            : waitingReason ||
              (ready ? `Deployment time now · ${readyCount} subscription${readyCount === 1 ? '' : 's'} ready.` : 'No subscriptions ready for deployment.')}
        </p>
      </div>
      <div>
        <span className='block text-[11px] font-semibold uppercase tracking-[0.08em] text-[#777777]'>Next window opens</span>
        <time dateTime={new Date(cycle.nextCutoff).toISOString()} className='mt-2 block text-[14px] font-semibold leading-6 text-[#111111]'>
          {formatSettlementCutoff(cycle.nextCutoff)}
        </time>
        <p className='m-0 mt-1 text-[12px] leading-5 text-[#777777]'>In {settlementCountdown(cycle.nextCutoff, now)}</p>
        {!unavailable ? (
          <p className='m-0 mt-1 text-[12px] leading-5 text-[#777777]'>
            {waitingCount} subscription{waitingCount === 1 ? '' : 's'} waiting for cutoff
          </p>
        ) : null}
      </div>
    </section>
  );
}
