import { cn } from '@/lib/utils';
import { INVESTOR_ELIGIBILITY_REQUIREMENTS, INVESTOR_ELIGIBILITY_US_RESTRICTION } from '@/lib/mock-data';

export interface EligibilityTabProps {
  className?: string;
}

export function EligibilityTab({ className }: EligibilityTabProps) {
  return (
    <section className={cn('space-y-6', className)}>
      <div>
        <h3 className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary mb-1'>Investor Eligibility</h3>
        <p className='font-display font-medium text-body-md text-text-black dark:text-text-primary mb-1'>{INVESTOR_ELIGIBILITY_US_RESTRICTION}</p>
        <p className='font-display text-body-md text-text-gray dark:text-text-secondary'>
          Eligibility to invest in the EPIC Yield Vault is determined by the laws of your jurisdiction. Before you can view the offering documents or subscribe,
          you will be asked to confirm your jurisdiction, acknowledge the applicable selling restrictions, and confirm the specific investor category you
          qualify under. The summary below is for information only – the requirements that apply to you are those presented for your jurisdiction during
          onboarding.
        </p>
      </div>

      <div className='bg-white dark:bg-surface-base border border-border-subtle dark:border-lines-base rounded-xl px-6 py-2'>
        {INVESTOR_ELIGIBILITY_REQUIREMENTS.map((requirement, index) => (
          <div key={requirement.num} className={cn('flex gap-4 py-5', index > 0 && 'border-t border-border-subtle dark:border-lines-base')}>
            <span className='shrink-0 w-7 h-7 rounded-full bg-brand-orange/10 dark:bg-surface-sublabel flex items-center justify-center font-display font-medium text-label-sm text-brand-orange'>
              {requirement.num}
            </span>
            <div className='space-y-1'>
              <h4 className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>{requirement.title}</h4>
              <p className='font-display text-body-md text-text-gray dark:text-text-secondary leading-normal'>{requirement.body}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
