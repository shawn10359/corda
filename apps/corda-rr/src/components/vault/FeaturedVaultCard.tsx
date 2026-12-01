import { cn } from '@/lib/utils';

export type FeaturedVaultStatus = 'Live' | 'Open for Deposits' | 'Coming Soon' | 'Complete';

export interface FeaturedVaultInfoRow {
  label: string;
  value: string;
}

export interface FeaturedVaultCardProps {
  name: string;
  manager: string;
  status: FeaturedVaultStatus;
  /** Pre-formatted vault logo / monogram tile. Renders top-left. */
  logoUrl?: string;
  monogramTone?: 'navy' | 'neutral' | 'warm';
  /** "Flagship Vault" / "Featured Vault" / etc. — small pill shown beside the logo. */
  tagLabel?: string;
  /** Slot between the manager line and the info rows.
   *  Use `<FeaturedVaultAmountField />` or `<FeaturedVaultPreviewTiles />` here. */
  primarySlot?: React.ReactNode;
  info: FeaturedVaultInfoRow[];
  cta: {
    label: string;
    onClick?: () => void;
    /** "primary" = blue (Deposit Now), "dark" = black (Get notified), "outline" = bordered, "orange" = brand-orange. */
    variant?: 'primary' | 'dark' | 'outline' | 'orange';
    disabled?: boolean;
  };
  /** Centered footer line, e.g. the vault's minimum deposit. */
  footerNote?: string;
  /** Small disclaimer under the footer note, e.g. "*gross of fees" for an asterisked tile. */
  footnote?: string;
  className?: string;
}

const STATUS_STYLES: Record<FeaturedVaultStatus, string> = {
  Live: 'bg-status-success/15 text-status-success',
  'Open for Deposits': 'text-status-success',
  'Coming Soon': 'bg-text-light-gray/20 text-text-secondary',
  Complete: 'bg-text-light-gray/20 text-text-tertiary',
};

const STATUS_AS_PILL: Record<FeaturedVaultStatus, boolean> = {
  Live: true,
  'Open for Deposits': false,
  'Coming Soon': true,
  Complete: true,
};

const MONO_TONES: Record<NonNullable<FeaturedVaultCardProps['monogramTone']>, string> = {
  navy: 'bg-[#2A4365] text-white',
  neutral: 'bg-surface-sublabel text-text-primary',
  warm: 'bg-brand-orange/25 text-brand-orange',
};

export function FeaturedVaultCard({
  name,
  manager,
  status,
  logoUrl,
  monogramTone = 'navy',
  tagLabel,
  primarySlot,
  info,
  cta,
  footerNote,
  footnote,
  className,
}: FeaturedVaultCardProps) {
  const initials = name
    .split(' ')
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();

  const renderStatus = () =>
    STATUS_AS_PILL[status] ? (
      <span className={cn('h-6 inline-flex items-center px-2.5 rounded-round font-display text-label-sm', STATUS_STYLES[status])}>{status}</span>
    ) : (
      <span className={cn('font-display text-label-sm', STATUS_STYLES[status])}>{status}</span>
    );

  return (
    <div
      className={cn(
        'rounded-xl bg-white dark:bg-surface-primary-panel',
        'border border-border-subtle dark:border-lines-base',
        'p-5 flex flex-col gap-4',
        className
      )}
    >
      <div className='flex items-center justify-between gap-3'>
        <div className='flex items-center gap-2'>
          {logoUrl ? (
            <img src={logoUrl} alt='' className='w-7 h-7 rounded-md object-cover' />
          ) : (
            <div className={cn('w-7 h-7 rounded-md flex items-center justify-center font-display font-medium text-label-sm', MONO_TONES[monogramTone])}>
              {initials.charAt(0)}
            </div>
          )}
          {tagLabel ? <span className='font-display font-medium text-label-sm text-text-secondary'>{tagLabel}</span> : null}
        </div>
        {renderStatus()}
      </div>

      <div className='flex flex-col gap-0.5'>
        <h3 className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary'>{name}</h3>
        <p className='font-display text-body-sm text-text-gray dark:text-text-secondary'>{manager}</p>
      </div>

      {primarySlot}

      <dl className='flex flex-col gap-2 py-2 border-t border-border-subtle dark:border-lines-base'>
        {info.map((row) => (
          <div key={row.label} className='flex items-baseline justify-between gap-4'>
            <dt className='font-display text-body-sm text-text-gray dark:text-text-secondary'>{row.label}</dt>
            <dd className='font-display font-medium text-label-sm text-text-black dark:text-text-primary text-right'>{row.value}</dd>
          </div>
        ))}
      </dl>

      <div className='flex flex-col gap-2 justify-end flex-1'>
        <button
          type='button'
          onClick={cta.onClick}
          disabled={cta.disabled}
          className={cn(
            'h-11 w-full rounded-md font-display font-medium text-label-md transition-colors',
            cta.disabled && 'opacity-50 cursor-not-allowed',
            cta.variant === 'outline' &&
              'border border-lines-base text-text-black dark:text-text-primary hover:bg-surface-warm-white dark:hover:bg-surface-sublabel',
            cta.variant === 'dark' && 'border border-lines-base text-text-primary hover:bg-surface-sublabel',
            cta.variant === 'primary' && 'bg-brand-blue text-text-black hover:bg-brand-blue/80',
            (cta.variant === 'orange' || !cta.variant) && 'bg-brand-orange text-white hover:bg-brand-orange-hover'
          )}
        >
          {cta.label}
        </button>
        {footerNote ? <p className='text-center font-display text-body-sm text-text-tertiary'>{footerNote}</p> : null}
        {footnote ? <p className='text-center font-display text-body-sm text-text-tertiary'>{footnote}</p> : null}
      </div>
    </div>
  );
}

/** Inline amount-input slot for the "Open for Deposits" Featured Vault variant. */
export function FeaturedVaultAmountField({
  value,
  rightLabel = 'Target Net Return',
  placeholder = 'Amount',
}: {
  value?: string;
  rightLabel?: string;
  placeholder?: string;
}) {
  return (
    <div className='rounded-md bg-surface-sublabel px-4 py-3 flex items-center justify-between'>
      <span className='font-display font-medium text-stat-sm text-text-primary'>{value ?? placeholder}</span>
      <span className='font-display text-body-sm text-text-tertiary'>{rightLabel}</span>
    </div>
  );
}

/** Two-tile preview slot for the "Coming Soon" Featured Vault variant. */
export function FeaturedVaultPreviewTiles({ tiles }: { tiles: { title: string; subtitle: string }[] }) {
  return (
    <div className='grid grid-cols-2 gap-2'>
      {tiles.map((t) => (
        <div key={t.title} className='rounded-md border border-lines-base px-3 py-3 flex flex-col gap-0.5'>
          <span className='font-display font-medium text-label-sm text-text-primary'>{t.title}</span>
          <span className='font-display text-body-sm text-text-tertiary'>{t.subtitle}</span>
        </div>
      ))}
    </div>
  );
}
