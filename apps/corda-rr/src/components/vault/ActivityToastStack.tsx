/* ══════════════════════════════════════════════════════════════
   ActivityToastStack
   ------------------------------------------------------------
   Listens to `ActivityChange[]` events from
   `useInvestorActivityPolling` and pushes notifications when:
     • A new pending deposit/redemption appears on chain
       (e.g., curator just observed a freshly-submitted proposal)
     • A pending row transitions to completed (settle landed)

   Visual mirrors the existing DepositToast but the copy is per-
   change so it works for both deposit and redemption events.
   Stacked bottom-right, TTL-based auto-dismiss, max 4 visible.

   Pure presentational component — owns its own toast list state;
   no coupling to a global store.
   ══════════════════════════════════════════════════════════════ */

import { useEffect, useState } from 'react';
import { CheckCircle, Loader2, X } from 'lucide-react';
import { cva } from 'class-variance-authority';
import { cn } from '@/lib/utils';
import type { ActivityChange } from '@/lib/hooks/useInvestorActivityPolling';
import { formatUsdcBalance } from '@/lib/format';

type Variant = 'pending' | 'confirmed';

interface ToastEntry {
  /** Stable per-toast key — `${rowId}-${kind}` so the same row's
   *  pending→confirmed cycle produces two distinct toasts that
   *  don't replace each other. */
  key: string;
  variant: Variant;
  title: string;
  body: string;
  expiresAt: number;
}

const TTL_MS = 8000;
const MAX_VISIBLE = 4;

const iconWrapVariants = cva('w-10 h-10 rounded-full flex items-center justify-center shrink-0', {
  variants: {
    variant: {
      pending: 'bg-brand-orange/10',
      confirmed: 'bg-semantic-success/10',
    },
  },
});
const iconColorVariants = cva('w-5 h-5', {
  variants: {
    variant: {
      pending: 'text-brand-orange animate-corda-spin',
      confirmed: 'text-semantic-success',
    },
  },
});

function changeToToast(change: ActivityChange, now: number): ToastEntry | null {
  const row = change.row;
  const verb = row.type === 'deposit' ? 'Deposit' : 'Redemption';
  const amount = formatUsdcBalance(row.amount);

  if (change.kind === 'promoted' && row.status === 'completed') {
    return {
      key: `${row.id}-confirmed`,
      variant: 'confirmed',
      title: `${verb} confirmed`,
      body: `${amount} settled.`,
      expiresAt: now + TTL_MS,
    };
  }
  if (change.kind === 'appeared' && row.status === 'processing') {
    return {
      key: `${row.id}-pending`,
      variant: 'pending',
      title: `${verb} pending settlement`,
      body: `${amount} awaiting curator.`,
      expiresAt: now + TTL_MS,
    };
  }
  // Other transitions (e.g., "vanished" from a cancelled proposal)
  // aren't surfaced — too rare on this dev stack to justify copy.
  return null;
}

export function ActivityToastStack({ changes }: { changes: ActivityChange[] }) {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);

  // Push new toasts on each fresh `changes` batch from the polling
  // hook. Dedupe by `key` so a rapid re-tick that re-emits the same
  // change doesn't double-stack the same toast.
  useEffect(() => {
    if (!changes.length) return;
    const now = Date.now();
    const additions = changes.map((c) => changeToToast(c, now)).filter((t): t is ToastEntry => t !== null);
    if (!additions.length) return;
    setToasts((prev) => {
      const existingKeys = new Set(prev.map((t) => t.key));
      const fresh = additions.filter((a) => !existingKeys.has(a.key));
      if (!fresh.length) return prev;
      return [...fresh, ...prev].slice(0, MAX_VISIBLE);
    });
  }, [changes]);

  // TTL-based expiry. Only runs while there's at least one toast on
  // screen so we don't burn timers on idle pages.
  useEffect(() => {
    if (toasts.length === 0) return;
    const id = setInterval(() => {
      const now = Date.now();
      setToasts((prev) => prev.filter((t) => t.expiresAt > now));
    }, 1000);
    return () => clearInterval(id);
  }, [toasts.length]);

  if (toasts.length === 0) return null;

  const dismiss = (key: string) => setToasts((prev) => prev.filter((t) => t.key !== key));

  return (
    <div className='fixed bottom-6 right-6 flex flex-col gap-3 z-50 pointer-events-none'>
      {toasts.map((t) => {
        const Icon = t.variant === 'confirmed' ? CheckCircle : Loader2;
        return (
          <div
            key={t.key}
            className={cn(
              'pointer-events-auto bg-white rounded-xl shadow-[0px_4px_24px_rgba(0,0,0,0.10)]',
              'px-5 py-4 flex items-center gap-4 w-[400px] animate-corda-toast-in'
            )}
          >
            <span className={iconWrapVariants({ variant: t.variant })}>
              <Icon className={iconColorVariants({ variant: t.variant })} />
            </span>
            <div className='flex-1 min-w-0'>
              <p className='font-display font-bold text-[14px] text-text-black'>{t.title}</p>
              <p className='font-display text-[12px] text-text-gray'>{t.body}</p>
            </div>
            <button
              type='button'
              onClick={() => dismiss(t.key)}
              aria-label='Dismiss'
              className='text-text-light-gray hover:text-text-dark-gray transition-colors shrink-0 cursor-pointer'
            >
              <X className='w-5 h-5' />
            </button>
          </div>
        );
      })}
    </div>
  );
}
