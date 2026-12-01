import { useEffect, useId, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface OperationReviewModalProps {
  children: ReactNode;
  description?: string;
  dismissible?: boolean;
  onClose: () => void;
  title: string;
}

export function OperationReviewModal({ children, description, dismissible = true, onClose, title }: OperationReviewModalProps) {
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dismissible) onClose();
    };

    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [dismissible, onClose]);

  return (
    <div
      className='fixed inset-0 z-50 overflow-y-auto bg-[#111111]/65 px-4 py-6 backdrop-blur-[2px] md:py-10'
      role='dialog'
      aria-modal='true'
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onMouseDown={(event) => {
        if (dismissible && event.target === event.currentTarget) onClose();
      }}
    >
      <div className='mx-auto w-full max-w-[920px] overflow-hidden rounded-[20px] border border-white/10 bg-[#f7f7f7] shadow-[0_28px_90px_rgba(0,0,0,0.4)]'>
        <header className='flex items-start justify-between gap-5 bg-[#1b1a1a] px-5 py-5 text-white md:px-7'>
          <div className='min-w-0'>
            <h2 id={titleId} className='m-0 text-[22px] font-semibold leading-7 text-white'>
              {title}
            </h2>
            {description ? (
              <p id={descriptionId} className='m-0 mt-2 max-w-[700px] text-[13px] leading-5 text-white/60'>
                {description}
              </p>
            ) : null}
          </div>
          <button
            type='button'
            onClick={onClose}
            disabled={!dismissible}
            className='grid size-9 shrink-0 place-items-center rounded-full border border-white/10 bg-white/[0.06] text-white/65 transition hover:bg-white/10 hover:text-white disabled:cursor-wait disabled:opacity-40'
            aria-label='Close operation review'
          >
            <X size={18} aria-hidden='true' />
          </button>
        </header>
        <div className='p-3 md:p-5'>{children}</div>
      </div>
    </div>
  );
}
