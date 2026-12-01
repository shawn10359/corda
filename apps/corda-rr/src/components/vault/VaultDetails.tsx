import { cn } from '@/lib/utils';
import { VAULT_DETAILS_STATIC } from '@/lib/mock-data';
import { useVault } from '@/components/providers/VaultProvider';
import { linkMerQubeNames } from '@/components/vault/MerQubeLink';
import { formatFeePair, formatNumber } from '@/lib/format';
import React from 'react';
import vault from 'app/routes/vault';

/** Figma-exported SVG tile icons. Each is a 56x56 dark-rounded-square asset
 *  with the icon glyph baked in (white on #1B1A1A). Live in
 *  `public/icons/vault-details/`. */
const DETAIL_ICON_SRC: Record<string, string> = {
  Strategy: '/icons/vault-details/strategy-details.svg',
  Issuer: '/icons/vault-details/issuer.svg',
  'Index sponsor': '/icons/vault-details/index-sponsor.svg',
  'Subscription schedule': '/icons/vault-details/transferability.svg',
  'Redemption schedule': '/icons/vault-details/redemption-timeline.svg',
  'Price updates': '/icons/vault-details/price-updates.svg',
  Fees: '/icons/vault-details/fees.svg',
  Minimum: '/icons/vault-details/minimum.svg',
  'Blockchain availability': '/icons/vault-details/network-availability.svg',
};

export interface VaultDetailsProps {
  className?: string;
}

export function VaultDetails({ className }: VaultDetailsProps) {
  const vault = useVault();

  // e.g. "0.50% p.a. platform · 0.40% redemption · no mint fee"
  const feesDesc = [
    `${formatFeePair(vault.platformFeePercent)}% p.a. platform`,
    `${formatFeePair(vault.redeemPercent)}% redemption`,
    vault.mintPercent > 0 ? `${formatFeePair(vault.mintPercent)}% mint` : 'no mint fee',
  ].join(' · ');

  // Static marketing rows + three live rows derived from the
  // chain-overlayed `vault` (Fees, Minimum, Blockchain availability).
  // The order matches the approved layout — chain-derived rows trail
  // the static ones so the 2-column chunking stays stable.
  const details: { title: string; description: React.ReactNode }[] = [
    ...VAULT_DETAILS_STATIC.map((detail) => ({ ...detail, description: linkMerQubeNames(detail.description) })),
    { title: 'Fees', description: feesDesc },
    { title: 'Minimum', description: `${formatNumber(vault.minDeposit, 0)} ${vault.stablecoinName}` },
    { title: 'Blockchain availability', description: vault.network },
  ];

  // Strategy gets the full first row; the remaining details stay paired.
  const rows: (typeof details)[] = [[details[0]]];
  for (let i = 1; i < details.length; i += 2) {
    rows.push(details.slice(i, i + 2));
  }

  return (
    <div className={cn('space-y-4', className)}>
      <div>
        <h3 className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary mb-1'>Vault Details</h3>
        <p className='font-display text-body-md text-text-gray dark:text-text-secondary leading-normal'>
          Rules-based equity income strategy targeting ~10% a year, gross of fees. Coupons are contingent and accrue and reinvest; no cash payouts.
        </p>
      </div>

      {/* Single outer card — matches Figma: one border, bg surface, internal rows */}
      <div className='bg-white dark:bg-surface-base border border-border-subtle dark:border-lines-base rounded-xl px-6 py-6 flex flex-col gap-2'>
        {rows.map((row, rowIdx) => (
          <div key={rowIdx}>
            {rowIdx > 0 && <hr className='border-t border-border-subtle dark:border-lines-base my-0' />}
            <div className='flex gap-4 items-center'>
              {row.map((detail) => {
                const iconSrc = DETAIL_ICON_SRC[detail.title];
                return (
                  <div key={detail.title} className='flex flex-[1_0_0] gap-5 items-center min-w-0 p-4 rounded-lg'>
                    {iconSrc ? <img src={iconSrc} alt='' className='w-14 h-14 shrink-0 rounded-lg' /> : null}
                    <div className='flex flex-col gap-2 min-w-0'>
                      <div className='flex items-center gap-2'>
                        <h4 className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>{detail.title}</h4>
                      </div>
                      <p className='font-display text-label-md text-text-gray dark:text-text-tertiary'>{detail.description}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
