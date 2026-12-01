import type * as React from 'react';

import { cn } from '@/lib/utils';

interface CuratorPanelProps extends React.HTMLAttributes<HTMLElement> {
  eyebrow?: string;
  title?: string;
  description?: string;
  action?: React.ReactNode;
  bodyClassName?: string;
  headerClassName?: string;
  chrome?: 'light' | 'dark' | 'none';
}

export default function CuratorPanel({
  eyebrow,
  title,
  description,
  action,
  children,
  className,
  bodyClassName,
  headerClassName,
  chrome = 'light',
  ...props
}: CuratorPanelProps) {
  const hasHeader = Boolean(eyebrow || title || description || action);

  return (
    <section
      className={cn('overflow-hidden rounded-[22px] border border-[#dddddd] bg-[#fbfbfb] text-[#111111] shadow-[0_1px_0_rgba(0,0,0,0.02)]', className)}
      {...props}
    >
      {hasHeader && chrome !== 'none' && (
        <div
          className={cn(
            'flex min-h-[64px] items-start justify-between gap-4 border-b border-[#e7e7e7] bg-[#fbfbfb] px-6 py-5',
            chrome === 'dark' && 'border-[#2a2a2a] bg-[#171717] text-white',
            headerClassName
          )}
        >
          <div className='min-w-0'>
            {eyebrow && (
              <p className={cn('mb-1 text-[12px] font-semibold uppercase tracking-[0.08em]', chrome === 'dark' ? 'text-zinc-500' : 'text-[#999999]')}>
                {eyebrow}
              </p>
            )}
            {title && <h2 className='m-0 text-[19px] font-semibold leading-tight'>{title}</h2>}
            {description && (
              <p className={cn('m-0 mt-1 max-w-3xl text-[14px] leading-5', chrome === 'dark' ? 'text-zinc-400' : 'text-[#8b8b8b]')}>{description}</p>
            )}
          </div>
          {action}
        </div>
      )}
      {hasHeader && chrome === 'none' && (
        <div className={cn('mb-3 flex items-start justify-between gap-3', headerClassName)}>
          <div>
            {eyebrow && <p className='mb-1 text-[12px] font-semibold uppercase tracking-[0.08em] text-[#999999]'>{eyebrow}</p>}
            {title && <h2 className='m-0 text-[17px] font-semibold leading-tight'>{title}</h2>}
            {description && <p className='m-0 mt-1 text-[14px] leading-5 text-[#8b8b8b]'>{description}</p>}
          </div>
          {action}
        </div>
      )}
      <div className={cn('p-6', bodyClassName)}>{children}</div>
    </section>
  );
}

export function CuratorFieldCard({ label, value, className }: { label: string; value: React.ReactNode; className?: string }) {
  return (
    <article className={cn('min-h-[82px] rounded-[12px] border border-[#e3e3e3] bg-[#fbfbfb] p-4', className)}>
      <span className='block text-[12px] font-semibold uppercase tracking-[0.08em] text-[#999999]'>{label}</span>
      <strong className='mt-2 block break-words text-[15px] font-semibold leading-snug text-[#111111]'>{value}</strong>
    </article>
  );
}
