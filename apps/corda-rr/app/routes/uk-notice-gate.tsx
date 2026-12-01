import { useCallback, useEffect, useRef, useState } from 'react';
import { Form, redirect, useNavigation } from 'react-router';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { cn } from '@/lib/utils';
import type { Route } from './+types/uk-notice-gate';
import { renderLegalDocument } from '@/lib/legal-documents.server';
import { REDIRECT_QUERY_PARAM, getSafeRedirectPath } from '@/lib/redirect-to';
import { UK_NOTICE_GATE_PATH, buildUkNoticeReadCookie, isUkNoticeRequired } from '@/lib/uk-notice-gate.server';

const FALLBACK_REDIRECT = '/';
const SCROLL_END_TOLERANCE_PX = 4;

export const meta: Route.MetaFunction = () => [{ title: 'Notice to residents of the United Kingdom — Corda Protocol' }, { name: 'robots', content: 'noindex' }];

function getGateRedirect(request: Request): string {
  return getSafeRedirectPath(new URL(request.url).searchParams.get(REDIRECT_QUERY_PARAM), {
    fallback: FALLBACK_REDIRECT,
    sender: UK_NOTICE_GATE_PATH,
  });
}

export async function loader({ request }: Route.LoaderArgs) {
  if (!isUkNoticeRequired(request)) {
    throw redirect(getGateRedirect(request));
  }
  const { content } = renderLegalDocument('uk-notice');
  return { content };
}

export async function action({ request }: Route.ActionArgs) {
  return redirect(getGateRedirect(request), {
    headers: { 'Set-Cookie': buildUkNoticeReadCookie() },
  });
}

function isScrolledToBottom(element: HTMLElement): boolean {
  return element.scrollTop + element.clientHeight >= element.scrollHeight - SCROLL_END_TOLERANCE_PX;
}

export default function UkNoticeGateRoute({ loaderData: { content } }: Route.ComponentProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [hasReadToEnd, setHasReadToEnd] = useState(false);
  const [hasAcknowledged, setHasAcknowledged] = useState(false);
  const submitting = useNavigation().state !== 'idle';

  const checkScrolledToBottom = useCallback(() => {
    if (contentRef.current && isScrolledToBottom(contentRef.current)) {
      setHasReadToEnd(true);
    }
  }, []);

  useEffect(() => {
    checkScrolledToBottom();
    window.addEventListener('resize', checkScrolledToBottom);
    return () => window.removeEventListener('resize', checkScrolledToBottom);
  }, [checkScrolledToBottom]);

  return (
    <DialogPrimitive.Root open modal={false}>
      <div aria-hidden className='fixed inset-0 z-50 bg-black/40 backdrop-blur-sm' />
      <div className='fixed inset-0 z-50 flex items-center justify-center p-4'>
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className='legal-document flex max-h-[90dvh] w-full max-w-[760px] flex-col rounded-xl bg-control-input p-4 shadow-modal outline-none md:p-6'
        >
          <DialogPrimitive.Title className='sr-only'>Notice to residents of the United Kingdom</DialogPrimitive.Title>
          <div
            ref={contentRef}
            onScroll={checkScrolledToBottom}
            className='min-h-0 flex-1 overflow-y-auto border-2 border-black bg-white [&_.legal-notice-box]:my-0 [&_.legal-notice-box]:border-0'
            dangerouslySetInnerHTML={{ __html: content }}
          />
          <Form method='post' className='mt-6 flex shrink-0 flex-col items-center gap-4'>
            <label
              className={cn('flex items-center gap-3 font-display text-label-md text-white', hasReadToEnd ? 'cursor-pointer' : 'cursor-not-allowed opacity-50')}
            >
              <input
                type='checkbox'
                checked={hasAcknowledged}
                disabled={!hasReadToEnd || submitting}
                onChange={(e) => setHasAcknowledged(e.target.checked)}
                className='h-4 w-4 accent-brand-orange disabled:cursor-not-allowed'
              />
              I have read this notice
            </label>
            <button
              type='submit'
              disabled={!hasReadToEnd || !hasAcknowledged || submitting}
              className='rounded-md bg-brand-orange px-6 py-[13px] font-display text-label-md font-medium text-white transition-colors enabled:hover:bg-brand-orange/90 disabled:cursor-not-allowed disabled:opacity-40'
            >
              Continue
            </button>
          </Form>
        </DialogPrimitive.Content>
      </div>
    </DialogPrimitive.Root>
  );
}
