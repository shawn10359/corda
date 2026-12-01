import type { ReactNode } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { ArrowUpRight, Lock, X, type LucideIcon } from 'lucide-react';
import type { Partner } from '@/lib/partners';
import { track } from '@/lib/analytics';
import { cn } from '@/lib/utils';

/* ══════════════════════════════════════════════════════════════
   LeaveSiteDialog
   ------------------------------------------------------------
   The notice shown before an investor leaves the app for a partner
   site (Multiliquid, Loopscale). It opens on a handoff — Corda's
   mark, a dot travelling along a dashed line, the partner's logo —
   then shows the exact host the investor is about to open, so a
   lookalike domain would stand out, and lists the disclosures as
   icon rows.

   "Continue" is a real link that opens the partner in a new tab, so
   the Corda tab stays where it was.
   ══════════════════════════════════════════════════════════════ */

export interface LeaveSiteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Validated https URL the Continue link opens. */
  href: string;
  partner: Partner;
  /** One paragraph under the title: what the investor will do there. */
  description: ReactNode;
  /** The disclosures, as `<LeaveSiteDisclosure>` elements. */
  children: ReactNode;
}

export function LeaveSiteDialog({ open, onOpenChange, href, partner, description, children }: LeaveSiteDialogProps) {
  const url = new URL(href);
  // The path is shown only when it says something (a vault page, a pair);
  // a bare "/" adds nothing next to the host.
  const path = url.pathname === '/' ? '' : url.pathname;

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className='fixed inset-0 bg-black/50 backdrop-blur-sm z-50 animate-corda-overlay-fade' />
        <div className='fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 pointer-events-none'>
          <DialogPrimitive.Content
            className={cn(
              'relative bg-white dark:bg-surface-primary-panel',
              'border border-border-subtle dark:border-lines-base',
              'rounded-t-2xl sm:rounded-2xl shadow-modal',
              'w-full sm:w-[480px] max-h-[92vh] overflow-y-auto pointer-events-auto',
              'animate-corda-slide-up focus:outline-none'
            )}
          >
            {/* Handoff header, washed with the partner's accent. */}
            <div
              className='relative px-6 pt-7 pb-6 flex flex-col items-center gap-5 text-center'
              style={{ background: `radial-gradient(120% 90% at 50% 0%, ${partner.accent}26 0%, transparent 70%)` }}
            >
              <DialogPrimitive.Close asChild>
                <button
                  type='button'
                  className='absolute right-4 top-4 p-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-surface-sublabel transition-colors'
                  aria-label='Close'
                >
                  <X className='w-5 h-5' />
                </button>
              </DialogPrimitive.Close>

              <Handoff partner={partner} />

              <div className='flex flex-col gap-2'>
                <DialogPrimitive.Title className='font-display font-medium text-heading-sm text-text-primary'>You're leaving Corda</DialogPrimitive.Title>
                <DialogPrimitive.Description className='font-display text-body-md text-text-secondary text-balance'>{description}</DialogPrimitive.Description>
              </div>
            </div>

            <div className='px-6 pb-6 flex flex-col gap-5'>
              {/* Where Continue goes. The host is what an investor should check. */}
              <div
                className='flex items-center gap-3 rounded-lg border border-border-med dark:border-lines-base bg-surface-sublabel/60 px-4 py-3'
                data-testid='leave-site-destination'
              >
                <Lock className='w-4 h-4 shrink-0 text-status-success' aria-hidden='true' />
                <span className='min-w-0 flex-1 font-mono text-body-sm text-text-primary truncate'>
                  {url.host}
                  {path ? <span className='text-text-tertiary'>{path}</span> : null}
                </span>
                <span className='shrink-0 font-display text-body-sm text-text-tertiary'>New tab</span>
              </div>

              <ul className='flex flex-col gap-3.5'>{children}</ul>

              <div className='flex flex-col-reverse sm:flex-row gap-3 pt-1'>
                <DialogPrimitive.Close asChild>
                  <button
                    type='button'
                    className='sm:flex-1 h-12 rounded-lg font-display font-medium text-label-md border border-border-med dark:border-lines-base text-text-primary hover:bg-surface-sublabel transition-colors'
                  >
                    Cancel
                  </button>
                </DialogPrimitive.Close>
                {/* A real link, not window.open: wallet in-app browsers block
                    script-opened tabs less often, and noreferrer keeps the
                    app's URL out of the partner's referrer header. */}
                <a
                  href={href}
                  target='_blank'
                  rel='noopener noreferrer'
                  onClick={() => {
                    track('partner_exit', { partner: partner.name, partner_host: url.host });
                    onOpenChange(false);
                  }}
                  className='group sm:flex-1 h-12 px-4 rounded-lg font-display font-medium text-label-md whitespace-nowrap bg-brand-orange text-white hover:bg-brand-orange/90 transition-colors inline-flex items-center justify-center gap-2'
                >
                  Continue to {partner.name}
                  <ArrowUpRight className='w-4 h-4 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5' aria-hidden='true' />
                </a>
              </div>
            </div>
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Corda's mark → the partner's logo, joined by a dashed line a dot
 *  travels along. The dot only moves when the viewer allows motion. */
function Handoff({ partner }: { partner: Partner }) {
  return (
    <div className='flex items-center gap-3' aria-hidden='true'>
      <span className='w-14 h-14 rounded-2xl bg-brand-orange inline-flex items-center justify-center shadow-elevated'>
        <img src='/icons/corda.svg' alt='' className='w-8 h-8 brightness-0 invert' />
      </span>
      <span className='relative w-20 h-px border-t-2 border-dashed border-border-med dark:border-lines-base'>
        <span
          className='absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-2 h-2 rounded-full motion-safe:animate-corda-handoff motion-reduce:left-1/2'
          style={{ backgroundColor: partner.accent, boxShadow: `0 0 10px ${partner.accent}` }}
        />
      </span>
      <PartnerLogo partner={partner} className='w-14 h-14 rounded-2xl shadow-elevated' />
    </div>
  );
}

/** One disclosure in the notice: an icon and a sentence or two. */
export function LeaveSiteDisclosure({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <li className='flex items-start gap-3 font-display text-body-sm text-text-primary'>
      <span className='mt-px w-6 h-6 shrink-0 rounded-full bg-surface-sublabel inline-flex items-center justify-center text-text-secondary'>
        <Icon className='w-3.5 h-3.5' aria-hidden='true' />
      </span>
      <span className='pt-0.5'>{children}</span>
    </li>
  );
}

/** The partner's own logo on a rounded tile. Shared by the partner
 *  cards and the notice, so the two read as one flow. */
export function PartnerLogo({ partner, className }: { partner: Partner; className?: string }) {
  return (
    <img
      src={partner.logo}
      alt={`${partner.name} logo`}
      className={cn('w-10 h-10 shrink-0 rounded-xl object-cover ring-1 ring-black/5 dark:ring-white/10', className)}
    />
  );
}
