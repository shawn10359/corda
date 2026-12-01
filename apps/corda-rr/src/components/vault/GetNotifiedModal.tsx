import { useEffect, useId, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { track } from '@/lib/analytics';
import { isValidEmail, MAX_EMAIL_LENGTH, normalizeEmail } from '@/lib/notify-email';
import type { NotifyError, NotifyResult } from '@/lib/notify-api';
import { TurnstileWidget } from '@/components/ui/TurnstileWidget';

export interface GetNotifiedModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  siteKey: string;
  /** Sends the normalised email and the captcha token. The modal stays open until this succeeds. */
  onSubmit: (email: string, captchaToken: string) => Promise<NotifyResult>;
}

const INVALID_EMAIL_MESSAGE = 'Enter a valid email address.';

const ERROR_MESSAGES: Record<NotifyError, string> = {
  invalid_email: INVALID_EMAIL_MESSAGE,
  invalid_vault: 'Notifications are not available for this vault.',
  captcha_failed: 'We could not complete the security check. Please try again.',
  rate_limited: 'Too many attempts. Please try again later.',
  unavailable: 'Notifications are not available yet. Please try again later.',
  invalid_request: 'Something went wrong. Please try again.',
  network: 'Something went wrong. Please try again.',
};

type Status = 'idle' | 'submitting' | 'success';

export function GetNotifiedModal({ open, onOpenChange, title = 'Get notified when this vault goes live', siteKey, onSubmit }: GetNotifiedModalProps) {
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaKey, setCaptchaKey] = useState(0);
  const emailErrorId = useId();

  useEffect(() => {
    if (!open) return;
    setEmail('');
    setStatus('idle');
    setFieldError(null);
    setFormError(null);
    setCaptchaToken(null);
  }, [open]);

  const submitting = status === 'submitting';

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);

    const normalized = normalizeEmail(email);
    if (!isValidEmail(normalized)) {
      setFieldError(INVALID_EMAIL_MESSAGE);
      return;
    }
    setFieldError(null);
    if (!captchaToken) {
      setFormError('Complete the security check first.');
      return;
    }

    setStatus('submitting');
    const result = await onSubmit(normalized, captchaToken);
    if (result.ok) {
      setStatus('success');
      track('vault_notify_signed_up');
      return;
    }
    setStatus('idle');
    setCaptchaToken(null);
    setCaptchaKey((key) => key + 1);
    if (result.error === 'invalid_email') setFieldError(ERROR_MESSAGES.invalid_email);
    else setFormError(ERROR_MESSAGES[result.error]);
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className='fixed inset-0 bg-black/40 backdrop-blur-sm z-50 animate-corda-overlay-fade' />
        <div className='fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none'>
          <DialogPrimitive.Content
            className={cn(
              'bg-white dark:bg-surface-primary-panel',
              'border border-border-subtle dark:border-lines-base',
              'rounded-xl shadow-modal',
              'relative w-[440px] max-w-full pointer-events-auto',
              'animate-corda-overlay-fade focus:outline-none',
              'px-8 py-7 flex flex-col items-center gap-4 text-center'
            )}
            onOpenAutoFocus={(e) => e.preventDefault()}
            {...(status === 'success' ? {} : { 'aria-describedby': undefined })}
          >
            <DialogPrimitive.Close asChild>
              <button
                type='button'
                className='absolute top-4 right-4 w-8 h-8 rounded-full text-text-gray dark:text-text-secondary hover:text-text-black dark:hover:text-text-primary flex items-center justify-center'
                aria-label='Close'
              >
                <X className='w-4 h-4' />
              </button>
            </DialogPrimitive.Close>

            <DialogPrimitive.Title className='px-4 font-display font-medium text-heading-sm text-text-black dark:text-text-primary text-balance'>
              {status === 'success' ? 'You are on the list' : title}
            </DialogPrimitive.Title>
            {status === 'success' && (
              <DialogPrimitive.Description className='font-display text-body-md text-text-gray dark:text-text-secondary text-balance'>
                We will email you when this vault goes live.
              </DialogPrimitive.Description>
            )}

            {status === 'success' ? (
              <DialogPrimitive.Close asChild>
                <button
                  type='button'
                  className='mt-2 h-11 px-5 rounded-md font-display font-medium text-label-md bg-text-black text-white hover:bg-text-charcoal transition-colors'
                >
                  Close
                </button>
              </DialogPrimitive.Close>
            ) : (
              <form className='w-full mt-2 flex flex-col gap-3' noValidate onSubmit={handleSubmit}>
                <div className='flex items-start gap-2'>
                  <div className='flex-1 flex flex-col gap-1 text-left'>
                    <input
                      type='email'
                      inputMode='email'
                      autoComplete='email'
                      aria-label='Email address'
                      maxLength={MAX_EMAIL_LENGTH}
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (fieldError) setFieldError(null);
                      }}
                      aria-invalid={fieldError ? true : undefined}
                      aria-describedby={fieldError ? emailErrorId : undefined}
                      disabled={submitting}
                      placeholder='Your email address'
                      className={cn(
                        'w-full h-11 px-4 rounded-md font-display text-label-md',
                        'bg-surface-warm-white dark:bg-control-input',
                        'border border-border-subtle dark:border-lines-base',
                        'text-text-black dark:text-text-primary placeholder:text-text-light-gray dark:placeholder:text-text-tertiary',
                        'focus:outline-none focus:ring-2 focus:ring-brand-orange/30',
                        fieldError && 'border-semantic-error dark:border-semantic-error'
                      )}
                    />
                    {fieldError && (
                      <p id={emailErrorId} className='font-display text-label-sm text-semantic-error'>
                        {fieldError}
                      </p>
                    )}
                  </div>
                  <button
                    type='submit'
                    disabled={submitting || !captchaToken}
                    className={cn(
                      'h-11 px-5 rounded-md font-display font-medium text-label-md bg-text-black text-white hover:bg-text-charcoal transition-colors',
                      (submitting || !captchaToken) && 'opacity-50 cursor-not-allowed'
                    )}
                  >
                    {submitting ? 'Submitting…' : 'Submit'}
                  </button>
                </div>

                <TurnstileWidget key={captchaKey} siteKey={siteKey} onToken={setCaptchaToken} className='flex justify-center min-h-[65px]' />

                <p role='alert' className='font-display text-label-sm text-semantic-error empty:hidden'>
                  {formError}
                </p>

                <p className='font-display text-label-sm text-text-gray dark:text-text-secondary text-balance'>
                  We will use your email only to tell you about this vault. You can unsubscribe at any time. See our{' '}
                  <a href='/privacy-policy' target='_blank' rel='noopener noreferrer' className='underline hover:text-text-black dark:hover:text-text-primary'>
                    Privacy Policy
                  </a>
                  .
                </p>
              </form>
            )}
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
