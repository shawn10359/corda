import { Fragment } from 'react';
import { ArrowRight, Check, FileText, Landmark, LinkIcon, Shield, ShieldCheck, TrendingUp, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { StructureContent, StructureRoleIcon } from '@/lib/structure-content';
import { linkMerQubeNames } from '@/components/vault/MerQubeLink';

export interface StructureTabProps {
  /// From the vault loader (structure-content.server.ts); the tab holds no copy of its own.
  content: StructureContent;
  className?: string;
}

const ROLE_ICONS: Record<StructureRoleIcon, LucideIcon> = {
  issuer: Landmark,
  index: TrendingUp,
  nav: FileText,
  check: Check,
  link: LinkIcon,
  screening: ShieldCheck,
};

const CARD = 'bg-white dark:bg-surface-primary-panel border border-border-subtle dark:border-lines-base rounded-xl';
const LINE = 'border-border-subtle dark:border-lines-base';
const SUBHEADING = 'font-display font-medium text-heading-sm text-text-black dark:text-text-primary';

function IconTile({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className={cn('shrink-0 w-12 h-12 rounded-lg border flex items-center justify-center bg-white dark:bg-surface-base', LINE)}>
      <Icon aria-hidden className='w-5 h-5 text-text-black dark:text-text-primary' />
    </span>
  );
}

export function StructureTab({ content, className }: StructureTabProps) {
  return (
    <section className={cn('space-y-6', className)}>
      <div>
        <h3 className='font-display font-medium text-heading-md text-text-black dark:text-text-primary mb-2'>{content.title}</h3>
        <p className='font-display text-body-md text-text-gray dark:text-text-secondary'>{content.intro}</p>
      </div>

      <h4 className={SUBHEADING}>{content.holdTitle}</h4>
      <div className='flex flex-col md:flex-row md:items-stretch items-center gap-4'>
        {content.hold.map((card, index) => (
          <Fragment key={card.label}>
            {index > 0 && <ArrowRight aria-hidden className='shrink-0 w-5 h-5 text-brand-orange rotate-90 md:rotate-0 md:self-center' />}
            <div className={cn(CARD, 'w-full p-6 space-y-2', index === 1 ? 'md:flex-[3_1_0%]' : 'md:flex-[2_1_0%]')}>
              <p className='font-display text-body-md text-text-light-gray dark:text-text-tertiary'>{card.label}</p>
              <p className='font-display font-medium text-body-lg text-text-black dark:text-text-primary'>{linkMerQubeNames(card.body)}</p>
            </div>
          </Fragment>
        ))}
      </div>

      <div className='flex items-center gap-4'>
        <span className={cn('h-px flex-1 border-t', LINE)} />
        <span className='font-display text-body-sm text-text-light-gray dark:text-text-tertiary text-center'>{content.behindIssuer}</span>
        <span className={cn('h-px flex-1 border-t', LINE)} />
      </div>

      <div className={cn(CARD, 'flex flex-col sm:flex-row gap-6 p-6 md:p-8')}>
        <IconTile icon={Shield} />
        <div className='space-y-3'>
          <h4 className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary'>{content.hedge.title}</h4>
          {content.hedge.paragraphs.map((paragraph) => (
            <p key={paragraph} className='font-display text-body-lg text-text-gray dark:text-text-secondary'>
              {paragraph}
            </p>
          ))}
        </div>
      </div>

      <h4 className={SUBHEADING}>{content.rolesTitle}</h4>
      <div className={cn(CARD, 'grid md:grid-cols-2 gap-x-10 px-6 md:px-10 py-2')}>
        {content.roles.map((role, index) => (
          <div key={role.label} className={cn('flex items-center gap-4 py-4', LINE, index > 0 && 'border-t', index === 1 && 'md:border-t-0')}>
            <IconTile icon={ROLE_ICONS[role.icon]} />
            <div>
              <p className='font-display text-body-md text-text-light-gray dark:text-text-tertiary'>{role.label}</p>
              <p className='font-display font-medium text-body-lg text-text-black dark:text-text-primary'>{linkMerQubeNames(role.value)}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
