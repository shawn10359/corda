import { ShieldBan } from 'lucide-react';
import { SplitButton } from '@/components/ui/SplitButton';
import { EntryFlowCard } from '@/components/vault/EntryFlowCard';
import { SUPPORT_CONTACT_EMAIL } from '@/lib/legal-config';
import { cn } from '@/lib/utils';

/* ══════════════════════════════════════════════════════════════
   TermsDeclinedCard
   ------------------------------------------------------------
   Terminal state shown after an investor declines the Corda
   Terms of Service / Privacy Notice at the entry gate. Renders
   the card only — the entry gate supplies the backdrop and the
   `onBackToHome` sign-out.

   Presentational only: the help link defaults to the support
   email, and a caller can override it with `contactHref`.
   ══════════════════════════════════════════════════════════════ */

const BODY_COPY =
  "You've declined the Corda Terms of Service and Privacy Notice. We can't give you access to the Corda app without your agreement. You can come back and accept them at any time – just sign in again.";

export interface TermsDeclinedCardProps {
  /** Target for the "contact us here" help link. Defaults to the support
   *  email. */
  contactHref?: string;
  /** Invoked by the "Back to Corda.xyz" CTA. No-op when omitted. */
  onBackToHome?: () => void;
  /** Overrides the CTA label while the sign-out it triggers is in flight. */
  backToHomeLabel?: string;
  /** Ends the session and returns to sign-in. Hidden when omitted. */
  onSignInAgain?: () => void;
  /** Overrides the sign-in label while its sign-out is in flight. */
  signInAgainLabel?: string;
  /** Locks both actions and shows a spinner while signing out. */
  busy?: boolean;
  className?: string;
}

export function TermsDeclinedCard({
  contactHref = `mailto:${SUPPORT_CONTACT_EMAIL}`,
  onBackToHome,
  backToHomeLabel,
  onSignInAgain,
  signInAgainLabel,
  busy = false,
  className,
}: TermsDeclinedCardProps) {
  return (
    <EntryFlowCard
      width='md'
      emphasis='hero'
      title='Access restricted'
      description={BODY_COPY}
      className={cn('max-w-full px-7 py-10', className)}
      icon={
        <div className='w-14 h-14 rounded-full bg-semantic-error-bg flex items-center justify-center'>
          <ShieldBan className='w-7 h-7 text-semantic-error' aria-hidden='true' />
        </div>
      }
    >
      <p className='font-display text-body-lg text-text-gray dark:text-text-secondary mb-7'>
        If you need help,{' '}
        <a
          href={contactHref}
          className='text-brand-orange underline underline-offset-2 hover:text-brand-orange-hover focus-visible:outline-2 focus-visible:outline-brand-orange focus-visible:outline-offset-2'
        >
          contact us here
        </a>
      </p>

      <SplitButton label={backToHomeLabel ?? 'Back to Corda.xyz'} ariaLabel='Back to Corda.xyz' variant='solid' loading={busy} onClick={onBackToHome} />

      {onSignInAgain ? (
        <button
          type='button'
          onClick={onSignInAgain}
          disabled={busy}
          className='font-display text-label-sm text-brand-orange hover:underline disabled:opacity-50 mt-3'
        >
          {signInAgainLabel ?? 'Sign in again'}
        </button>
      ) : null}
    </EntryFlowCard>
  );
}
