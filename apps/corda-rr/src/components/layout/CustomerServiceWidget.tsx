import { useState } from 'react';
import { MessageCircle, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export function CustomerServiceWidget() {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className='fixed bottom-6 right-6 z-50 flex flex-col items-end'>
      {isOpen && (
        <div className='mb-4 w-[350px] h-[500px] bg-white dark:bg-surface-primary-panel rounded-xl shadow-2xl overflow-hidden border border-border-subtle dark:border-lines-base flex flex-col animate-corda-fade-in origin-bottom-right transition-all'>
          <div className='bg-text-black text-white px-4 py-3 flex justify-between items-center'>
            <h3 className='font-display font-medium text-label-md'>Customer Support</h3>
            <button onClick={() => setIsOpen(false)} className='text-text-gray hover:text-white transition-colors'>
              <X className='w-5 h-5' />
            </button>
          </div>
          <div className='flex-1 bg-surface-warm-white dark:bg-surface-base relative'>
            <iframe
              src='about:blank' // TODO: Replace with real customer service URL
              title='Customer Support'
              className='absolute inset-0 w-full h-full border-0 z-10'
            />
            <div className='absolute inset-0 flex flex-col items-center justify-center p-6 text-center pointer-events-none z-0'>
              <MessageCircle className='w-8 h-8 text-border-med dark:text-text-tertiary mb-3' />
              <p className='font-display text-label-md text-text-gray dark:text-text-secondary'>Customer Support</p>
              <p className='font-display text-label-sm text-text-gray dark:text-text-tertiary mt-1'>Ready for iframe URL</p>
            </div>
          </div>
        </div>
      )}

      <button
        onClick={() => setIsOpen(!isOpen)}
        className={cn(
          'w-14 h-14 rounded-full flex items-center justify-center shadow-lg transition-transform hover:scale-105 active:scale-95',
          isOpen
            ? 'bg-surface-warm-white dark:bg-surface-sublabel text-text-black dark:text-text-primary border border-border-subtle dark:border-lines-base'
            : 'bg-text-black text-white'
        )}
      >
        {isOpen ? <X className='w-6 h-6' /> : <MessageCircle className='w-6 h-6' />}
      </button>
    </div>
  );
}
