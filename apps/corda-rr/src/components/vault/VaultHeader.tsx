import { ArrowUpRight, ChevronLeft, Info } from 'lucide-react';
import { Link } from 'react-router';
import { cn } from '@/lib/utils';
import type { VaultInfo } from '@/lib/types';
import { VaultSwitcher, type VaultOption } from '@/components/vault/VaultSwitcher';

export interface VaultHeaderProps {
  vault: VaultInfo;
  className?: string;
  /** Optional list of vaults to switch between. */
  vaultOptions?: VaultOption[];
  selectedVaultId?: string;
  onVaultChange?: (id: string) => void;
  /** Pre-formatted position copy, e.g. "$123,456,345.00". */
  positionValue?: string;
  positionTokensLabel?: string;
  /** Back-link target. */
  backHref?: string;
  backLabel?: string;
  onExternalClick?: () => void;
  /** Optional status pill rendered next to the vault dropdown (e.g. "Closed", "Paused"). */
  statusBadge?: { label: string; tone: 'closed' | 'paused' | 'neutral' };
}

export function VaultHeader({
  vault,
  className,
  vaultOptions,
  selectedVaultId,
  onVaultChange,
  positionValue,
  positionTokensLabel,
  backHref = '/explore',
  backLabel = 'Back to Vaults',
  onExternalClick,
  statusBadge,
}: VaultHeaderProps) {
  return (
    <header className={cn('relative w-full bg-surface-base text-text-primary', 'border-b border-lines-base', className)}>
      {/* Breadcrumb row — constrained to content width */}
      <div className='max-w-content mx-auto px-8 pt-6'>
        <Link
          to={backHref}
          className='inline-flex items-center gap-1.5 font-display text-label-md text-text-secondary hover:text-text-primary transition-colors'
        >
          <ChevronLeft className='w-4 h-4' />
          {backLabel}
        </Link>
      </div>

      {/* Full-width separator — intentionally outside the padded container */}
      <hr className='border-t border-lines-base mt-4' />

      {/* Vault title row — constrained to content width */}
      <div className='max-w-content mx-auto px-8 pt-4 pb-8'>
        <div className='flex items-start justify-between gap-6 flex-wrap'>
          <div className='flex items-center gap-4 min-w-0'>
            <span aria-hidden='true' className='w-12 h-12 rounded-md bg-[#ff6037] inline-flex items-center justify-center shrink-0'>
              <img src='/icons/corda-logo.svg' alt='' className='w-7 h-7 invert' />
            </span>
            <div className='flex items-center gap-3 flex-wrap'>
              <h1 className='font-display font-medium text-heading-md text-text-primary'>{vault.name}</h1>
              {/* Token-type badge — always visible */}
              <span className='inline-flex items-center h-7 px-3 rounded-md border border-lines-base dark:border-lines-base font-display font-medium text-label-sm text-text-secondary dark:text-text-primary'>
                {vault.vtokenName}
              </span>
              {/* Vault switcher — compact chevron button when multiple vaults available */}
              {vaultOptions && vaultOptions.length > 0 ? (
                <VaultSwitcher value={selectedVaultId ?? vaultOptions[0].id} options={vaultOptions} onChange={onVaultChange} compact />
              ) : null}
              {statusBadge ? (
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 h-7 px-3 rounded-round font-display font-medium text-label-sm',
                    statusBadge.tone === 'closed' && 'bg-semantic-error/15 text-semantic-error',
                    statusBadge.tone === 'paused' && 'bg-status-warning/15 text-status-warning',
                    statusBadge.tone === 'neutral' && 'bg-surface-sublabel text-text-secondary'
                  )}
                >
                  <span
                    className={cn(
                      'w-1.5 h-1.5 rounded-full',
                      statusBadge.tone === 'closed' && 'bg-semantic-error',
                      statusBadge.tone === 'paused' && 'bg-status-warning',
                      statusBadge.tone === 'neutral' && 'bg-text-tertiary'
                    )}
                  />
                  {statusBadge.label}
                </span>
              ) : null}
            </div>
          </div>

          {positionValue ? (
            <div className='relative pl-8 border-l border-lines-base flex flex-col gap-1'>
              <button
                type='button'
                onClick={onExternalClick}
                aria-label='Open position details'
                className='absolute top-0 right-0 w-7 h-7 rounded-md border border-lines-base text-text-secondary hover:text-text-primary hover:border-text-tertiary transition-colors inline-flex items-center justify-center'
              >
                <ArrowUpRight className='w-3.5 h-3.5' />
              </button>
              <div className='flex items-center gap-1.5'>
                <span className='font-display text-label-sm text-text-secondary'>Your Position</span>
                {/* <Info className="w-3.5 h-3.5 text-text-tertiary" /> */}
              </div>
              <div className='flex items-center gap-2 pr-12'>
                <span className='font-display font-medium text-stat-sm text-text-primary'>{positionValue}</span>
                {positionTokensLabel ? (
                  <span className='inline-flex items-center h-6 px-2.5 rounded-md bg-control-surface-inverse font-display text-label-sm text-text-secondary'>
                    {positionTokensLabel}
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
