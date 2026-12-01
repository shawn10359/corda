import type { ActivityItem } from '../../app/types';
import StatusPill from './StatusPill';

export default function ActivityRail({ activity }: { activity: ActivityItem[] }) {
  return (
    <aside className='rounded-lg border border-slate-200 bg-white p-4 shadow-[0_18px_50px_rgba(15,23,42,0.10)] xl:sticky xl:top-5' aria-label='Recent activity'>
      <div className='mb-3 flex items-start justify-between gap-3'>
        <div>
          <p className='mb-1 text-[11px] font-black uppercase tracking-[0.08em] text-slate-500'>Live operations</p>
          <h2 className='m-0 text-lg font-extrabold leading-tight text-slate-950'>Activity</h2>
        </div>
      </div>
      <div className='grid gap-2'>
        {activity.map((item) => (
          <article key={item.id} className='grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3'>
            <div>
              <strong className='block text-sm text-slate-950'>{item.actor}</strong>
              <span className='block text-xs text-slate-500'>{item.event}</span>
            </div>
            <div className='flex items-center justify-between gap-2'>
              <time className='text-xs text-slate-400'>{item.time}</time>
              <StatusPill status={item.status} />
            </div>
          </article>
        ))}
      </div>
    </aside>
  );
}
