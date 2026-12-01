import type { LucideIcon } from 'lucide-react';

import { cn } from '@/lib/utils';

interface MetricCardProps {
  icon: LucideIcon;
  label: string;
  value: string;
  detail: string;
  tone?: 'blue' | 'green' | 'orange' | 'red';
  dark?: boolean;
}

const toneClasses = {
  blue: 'bg-[#eeeeee] text-[#111111]',
  green: 'bg-emerald-50 text-emerald-700',
  orange: 'bg-[#ff5637]/10 text-[#e8462b]',
  red: 'bg-rose-50 text-rose-700',
};

export default function MetricCard({ icon: Icon, label, value, detail, tone = 'blue', dark = false }: MetricCardProps) {
  return (
    <section
      className={cn(
        'grid min-h-[156px] grid-cols-[38px_minmax(0,1fr)] items-start gap-4 rounded-[22px] border p-6',
        dark ? 'border-white/10 bg-[#161616] text-white' : 'border-[#dddddd] bg-[#fbfbfb] text-[#111111] shadow-[0_1px_0_rgba(0,0,0,0.02)]'
      )}
    >
      <div className={cn('grid size-[38px] place-items-center rounded-[10px]', toneClasses[tone])}>
        <Icon size={18} aria-hidden='true' />
      </div>
      <div>
        <p className={cn('m-0 mb-4 text-[15px] font-medium', dark ? 'text-slate-400' : 'text-[#969696]')}>{label}</p>
        <strong className='block break-words text-[28px] font-semibold leading-none'>{value}</strong>
        <span
          className={cn(
            'mt-4 inline-flex min-h-[28px] items-center rounded-[10px] bg-[#eeeeee] px-3 text-[13px] font-medium',
            dark ? 'text-slate-400' : 'text-[#8b8b8b]'
          )}
        >
          {detail}
        </span>
      </div>
    </section>
  );
}
