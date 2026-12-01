import { cn } from '@/lib/utils';
import { SECURITY_PARTNERS } from '@/lib/mock-data';

export interface SecurityTabProps {
  className?: string;
}

const LogoComponent = ({ partner }: { partner: (typeof SECURITY_PARTNERS)[number] }) => (
  <div
    key={partner.name}
    className='bg-white dark:bg-surface-primary-panel border border-border-subtle dark:border-lines-base rounded-xl p-6 flex flex-col items-center text-center gap-5 min-h-[200px]'
  >
    <span className='font-display text-label-sm text-text-light-gray dark:text-text-tertiary self-center'>{partner.role}</span>
    <div className='flex-1 flex items-center justify-center w-full rounded-lg bg-white px-4 py-3'>
      {partner.logo && <img src={partner.logo} alt={partner.name} width={140} height={32} className='max-h-9 w-auto object-contain' />}
      {!partner.logo && <span className='font-display text-body-md text-text-gray dark:text-text-tertiary'>{partner.name}</span>}
    </div>
  </div>
);

export function SecurityTab({ className }: SecurityTabProps) {
  return (
    <div className={cn('space-y-6', className)}>
      <div>
        <h3 className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary mb-1'>Security</h3>
        <p className='font-display text-body-md text-text-gray dark:text-text-secondary'>
          Corda secures real-world assets from multiple threat vectors from permissioned access to wallet controls, audited smart contracts, and transparency.
          We are
        </p>
      </div>

      <div className='grid grid-cols-2 md:grid-cols-3 gap-4'>
        {SECURITY_PARTNERS.map((partner) => {
          if (partner.link) {
            return (
              <a key={partner.name} href={partner.link} target='_blank' rel='noopener noreferrer'>
                <LogoComponent partner={partner} />
              </a>
            );
          }
          return <LogoComponent key={partner.name} partner={partner} />;
        })}
      </div>
    </div>
  );
}
