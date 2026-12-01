import { useState } from 'react';
import { SplitButton } from '@/components/ui/SplitButton';
import { EntryFlowCard } from '@/components/vault/EntryFlowCard';

/* ══════════════════════════════════════════════════════════════
   TermsConsentCard
   ------------------------------------------------------------
   The Terms of Service / Privacy Notice consent step of the
   entry gate. Both boxes must be ticked before the accept CTA
   unlocks. Decline records nothing: the entry gate shows the
   terms-declined card instead.

   Presentational only — the entry gate owns the acceptance write,
   so the in-flight state arrives here as `submitting`.

   The title and the consent controls stay fixed while the legal
   text scrolls, so the boxes and the CTAs stay in view on a short
   or narrow screen.
   ══════════════════════════════════════════════════════════════ */

export interface TermsConsentCardProps {
  /** True while the acceptance write is in flight — locks every control. */
  submitting?: boolean;
  onAccept: () => void;
  onDecline: () => void;
}

export function TermsConsentCard({ submitting = false, onAccept, onDecline }: TermsConsentCardProps) {
  const [termsChecked, setTermsChecked] = useState(false);
  const [privacyChecked, setPrivacyChecked] = useState(false);

  return (
    <EntryFlowCard title='' width='md' className='text-left items-start p-5 sm:p-7 max-w-[calc(100vw-32px)] max-h-[90dvh] overflow-hidden'>
      <h2 className='font-display font-medium text-stat-sm text-text-black dark:text-text-primary mb-4 w-full shrink-0'>Terms of Service and Privacy Notice</h2>
      <div className='w-full min-h-0 overflow-y-auto mb-6 space-y-4'>
        <div className='bg-surface-warm-white dark:bg-surface-sublabel rounded-xl p-5 w-full sm:max-h-[280px] sm:overflow-y-auto'>
          <div className='font-display text-label-md text-text-gray dark:text-text-secondary leading-[1.7] space-y-3'>
            <p>By proceeding, you confirm that you are a qualified, accredited, or professional investor as defined by applicable laws.</p>
            <p>
              You acknowledge that investments in tokenized real-world assets and digital securities involve substantial risk, including the potential loss of
              your entire investment. Past performance is not indicative of future results.
            </p>
            <p>
              You confirm that you are not a resident or citizen of any jurisdiction where the purchase, sale, or holding of digital securities is prohibited or
              restricted by law.
            </p>
            <p>You consent to the collection and verification of your personal information for KYC and AML compliance purposes.</p>
            <p>
              You confirm that you have the full legal capacity to enter into a binding agreement and that your participation complies with all applicable laws.
            </p>
            <p>
              Neither Corda Protocol nor any of its affiliates makes any representation or warranty as to the accuracy or completeness of information on this
              platform.
            </p>
          </div>
        </div>
      </div>
      <div className='flex flex-col gap-3 w-full mb-6 shrink-0'>
        <div className='flex items-start gap-3'>
          <input
            id='accept-terms'
            type='checkbox'
            checked={termsChecked}
            disabled={submitting}
            onChange={(e) => setTermsChecked(e.target.checked)}
            className='mt-0.5 w-4 h-4 rounded border-border-med dark:border-lines-base text-brand-orange accent-brand-orange focus:ring-brand-orange cursor-pointer disabled:opacity-50'
          />
          <div>
            <label htmlFor='accept-terms' className='font-display text-label-md text-text-charcoal dark:text-text-primary leading-[165%] cursor-pointer'>
              I have read and agree to the{' '}
              <a href='/terms-of-service' target='_blank' rel='noreferrer' onClick={(e) => e.stopPropagation()} className='text-brand-orange hover:underline'>
                Terms of Service
              </a>
            </label>
            <a href='/legal/terms/download' onClick={(e) => e.stopPropagation()} className='block w-fit mt-1 text-label-sm text-brand-orange hover:underline'>
              Download a copy
            </a>
          </div>
        </div>
        <div className='flex items-start gap-3'>
          <input
            id='accept-privacy'
            type='checkbox'
            checked={privacyChecked}
            disabled={submitting}
            onChange={(e) => setPrivacyChecked(e.target.checked)}
            className='mt-0.5 w-4 h-4 rounded border-border-med dark:border-lines-base text-brand-orange accent-brand-orange focus:ring-brand-orange cursor-pointer disabled:opacity-50'
          />
          <div>
            <label htmlFor='accept-privacy' className='font-display text-label-md text-text-charcoal dark:text-text-primary leading-[165%] cursor-pointer'>
              I have read the{' '}
              <a href='/privacy-policy' target='_blank' rel='noreferrer' onClick={(e) => e.stopPropagation()} className='text-brand-orange hover:underline'>
                Privacy Notice
              </a>
            </label>
            <a href='/legal/privacy/download' onClick={(e) => e.stopPropagation()} className='block w-fit mt-1 text-label-sm text-brand-orange hover:underline'>
              Download a copy
            </a>
          </div>
        </div>
      </div>
      <div className='flex gap-3 w-full shrink-0'>
        <button
          type='button'
          onClick={onDecline}
          disabled={submitting}
          className='w-[100px] shrink-0 rounded-md py-[13px] font-display font-medium text-label-md border border-border-med dark:border-lines-base text-text-charcoal dark:text-text-primary hover:bg-surface-warm-white dark:hover:bg-surface-sublabel transition-colors text-center disabled:opacity-50'
        >
          Decline
        </button>
        <div className='flex-1'>
          <SplitButton
            label={submitting ? 'Saving…' : 'Accept and continue'}
            icon='→'
            onClick={onAccept}
            size='full'
            disabled={submitting || !termsChecked || !privacyChecked}
          />
        </div>
      </div>
    </EntryFlowCard>
  );
}
