import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';

interface DisclosurePanelProps {
  badge?: string;
  children: ReactNode;
  description: string;
  id?: string;
  label: string;
  title: string;
}

export function DisclosurePanel({ badge, children, description, id, label, title }: DisclosurePanelProps) {
  return (
    <details id={id} className='group overflow-hidden rounded-[16px] border border-[#e4e4e4] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.02)]'>
      <summary className='flex cursor-pointer list-none items-center justify-between gap-5 px-5 py-5 marker:hidden md:px-6 [&::-webkit-details-marker]:hidden'>
        <div className='min-w-0'>
          <div className='flex flex-wrap items-center gap-2'>
            <span className='text-[10px] font-semibold uppercase tracking-[0.12em] text-[#ff5637]'>{label}</span>
            {badge ? <span className='rounded-full bg-[#f1f1f1] px-2 py-0.5 text-[10px] font-semibold text-[#666666]'>{badge}</span> : null}
          </div>
          <h2 className='m-0 mt-1.5 text-[16px] font-semibold leading-5 text-[#111111]'>{title}</h2>
          <p className='m-0 mt-1 max-w-[740px] text-[13px] leading-5 text-[#777777]'>{description}</p>
        </div>
        <span className='grid size-9 shrink-0 place-items-center rounded-full border border-[#e4e4e4] bg-[#fafafa] text-[#555555] transition group-open:rotate-180'>
          <ChevronDown size={17} aria-hidden='true' />
        </span>
      </summary>
      <div className='border-t border-[#eeeeee] bg-[#fbfbfb] p-4 md:p-6'>{children}</div>
    </details>
  );
}
