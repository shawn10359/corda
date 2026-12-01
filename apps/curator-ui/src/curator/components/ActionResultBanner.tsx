import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, X } from 'lucide-react';

import type { RouteActionResult } from '../../app/types';

export default function ActionResultBanner({ result }: { result?: RouteActionResult }) {
  const [dismissedKey, setDismissedKey] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [isTruncated, setIsTruncated] = useState(false);
  const messageRef = useRef<HTMLSpanElement>(null);
  const messageId = useId();
  const resultKey = useMemo(() => (result ? `${result.intent}:${result.status}:${result.message}` : ''), [result]);

  useEffect(() => {
    if (!resultKey) {
      setDismissedKey('');
    }
    setExpanded(false);
  }, [resultKey]);

  const isVisible = Boolean(result) && dismissedKey !== resultKey;

  // Only offer the expand toggle when the collapsed message is actually cut off.
  useLayoutEffect(() => {
    const element = messageRef.current;
    if (!isVisible || expanded || !element) return;
    const measure = () => setIsTruncated(element.scrollWidth > element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [isVisible, expanded, resultKey]);

  if (!result || !isVisible) return null;

  const isSuccess = result.status === 'success';
  const canExpand = isTruncated || expanded;

  return (
    <div
      className={`fixed right-4 top-[74px] z-[70] grid min-h-[64px] w-[min(388px,calc(100vw-32px))] grid-cols-[40px_minmax(0,1fr)_auto] gap-3 rounded-[8px] bg-[#fbfbfb] px-4 py-3 text-[#111111] shadow-[0_10px_30px_rgba(0,0,0,0.18)] ${expanded ? 'items-start' : 'items-center'}`}
      role='status'
    >
      <span className={`grid size-8 place-items-center rounded-full text-white ${isSuccess ? 'bg-[#20ad38]' : 'bg-[#e50b0b]'}`}>
        {isSuccess ? <Check size={18} aria-hidden='true' /> : <X size={18} aria-hidden='true' />}
      </span>
      <span className='min-w-0'>
        <strong className='block truncate text-[14px] font-medium leading-4'>
          {isSuccess ? 'Changes applied successfully' : 'Action could not be completed'}
        </strong>
        <span
          ref={messageRef}
          id={messageId}
          className={`mt-1 block text-[12px] font-normal leading-4 text-[#9e9e9e] ${expanded ? 'max-h-[40vh] select-text overflow-y-auto whitespace-pre-wrap break-words' : 'truncate'}`}
        >
          {result.message}
        </span>
      </span>
      <span className='flex items-center gap-1'>
        {canExpand ? (
          <button
            type='button'
            onClick={() => setExpanded((value) => !value)}
            className='grid size-5 place-items-center rounded-[4px] text-[#c4c4c4] transition hover:bg-[#eeeeee] hover:text-[#555555] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ff5b30]/40'
            aria-expanded={expanded}
            aria-controls={messageId}
            aria-label={expanded ? 'Collapse message' : 'Expand message'}
          >
            <ChevronDown size={16} className={`transition-transform ${expanded ? 'rotate-180' : ''}`} />
          </button>
        ) : null}
        <button
          type='button'
          onClick={() => setDismissedKey(resultKey)}
          className='grid size-5 place-items-center rounded-[4px] text-[#c4c4c4] transition hover:bg-[#eeeeee] hover:text-[#555555] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ff5b30]/40'
          aria-label='Dismiss notification'
        >
          <X size={16} />
        </button>
      </span>
    </div>
  );
}
