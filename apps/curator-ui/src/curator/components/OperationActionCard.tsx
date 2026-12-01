import { ArrowUpRight, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

interface OperationActionCardProps {
  buttonLabel?: string;
  children?: ReactNode;
  description: string;
  disabled?: boolean;
  disabledHint?: string;
  icon: LucideIcon;
  label: string;
  onReview: () => void;
  title: string;
  tone?: 'neutral' | 'warning' | 'danger';
}

export function OperationActionCard({
  buttonLabel = 'Review',
  children,
  description,
  disabled = false,
  disabledHint,
  icon: Icon,
  label,
  onReview,
  title,
  tone = 'neutral',
}: OperationActionCardProps) {
  const iconClass = tone === 'danger' ? 'bg-red-50 text-red-600' : tone === 'warning' ? 'bg-amber-50 text-amber-700' : 'bg-[#eeeeee] text-[#333333]';

  return (
    <article className='flex min-h-[210px] flex-col rounded-[16px] border border-[#e4e4e4] bg-[#fbfbfb] p-5 shadow-[0_1px_2px_rgba(0,0,0,0.02)]'>
      <div className='flex items-start justify-between gap-4'>
        <span className={`grid size-10 place-items-center rounded-[10px] ${iconClass}`}>
          <Icon size={18} aria-hidden='true' />
        </span>
        <span className='rounded-full border border-[#e4e4e4] bg-white px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.1em] text-[#777777]'>
          {label}
        </span>
      </div>

      <div className='mt-5 min-w-0'>
        <h3 className='m-0 text-[16px] font-semibold leading-5 text-[#111111]'>{title}</h3>
        <p className='m-0 mt-2 text-[13px] leading-5 text-[#777777]'>{description}</p>
      </div>

      {children ? <div className='mt-4'>{children}</div> : null}

      <div className='mt-auto pt-5'>
        <button
          type='button'
          onClick={onReview}
          disabled={disabled}
          className='inline-flex h-10 w-full items-center justify-center gap-2 rounded-[8px] bg-[#1b1a1a] px-4 text-[13px] font-semibold text-white transition hover:bg-[#333333] disabled:cursor-not-allowed disabled:bg-[#e7e7e7] disabled:text-[#999999]'
        >
          {buttonLabel}
          <ArrowUpRight size={15} aria-hidden='true' />
        </button>
        {disabled && disabledHint ? <p className='m-0 mt-2 text-[11px] leading-4 text-[#8a5a00]'>{disabledHint}</p> : null}
      </div>
    </article>
  );
}
