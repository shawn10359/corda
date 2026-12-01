import { cn } from '@/lib/utils';
import { TableShell } from '@/components/ui/TableShell';
import { DropdownButton } from '@/components/ui/DropdownButton';
import { QuickDetailChip } from '@/components/ui/QuickDetailChip';
import { useVault } from '@/components/providers/VaultProvider';

export interface VaultPositionRow {
  id: string;
  name: string;
  /** Pre-formatted USD position value. */
  positionValue: string;
  /** Pre-formatted vTokens count. */
  vtokens: string;
  /** Pre-formatted vToken price. */
  vtokenPrice: string;
  /** Pre-formatted P&L percent string, e.g. "+20.4%". */
  pnl: string;
  pnlTone?: 'positive' | 'negative' | 'neutral';
  status: {
    label: string;
    tone: 'success' | 'processing' | 'warning' | 'neutral';
  };
}

export interface VaultPositionsProps {
  rows: VaultPositionRow[];
  /** Optional slot rendered below the last row (inside the card). */
  belowSlot?: React.ReactNode;
  className?: string;
}

export function VaultPositions({ rows, belowSlot, className }: VaultPositionsProps) {
  const { vtokenName } = useVault();
  return (
    <TableShell title='Vault Positions' className={className}>
      <div className='grid grid-cols-[1.6fr_1fr_1fr_1fr_1fr_120px] gap-4 px-6 py-3 border-b border-border-subtle dark:border-lines-base'>
        {['Vault', 'My Position (USD)', `${vtokenName} Balance`, `${vtokenName} price`, 'All-time PnL', 'Status'].map((h) => (
          <span key={h} className='font-display text-label-sm text-text-gray dark:text-text-secondary'>
            {h}
          </span>
        ))}
      </div>
      <ul>
        {rows.map((row) => (
          <li
            key={row.id}
            className='grid grid-cols-[1.6fr_1fr_1fr_1fr_1fr_120px] items-center px-6 h-14 border-b last:border-b-0 border-border-subtle dark:border-lines-base'
          >
            <div className='flex items-center gap-2 min-w-0'>
              <span className='w-6 h-6 rounded-md bg-hero-gradient inline-flex items-center justify-center shrink-0'>
                <span className='font-display font-medium text-label-sm text-white'>{row.name.charAt(0)}</span>
              </span>
              <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary truncate'>{row.name}</span>
            </div>
            <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>{row.positionValue}</span>
            <span className='font-display text-body-md text-text-gray dark:text-text-secondary'>{row.vtokens}</span>
            <span className='font-display text-body-md text-text-gray dark:text-text-secondary'>{row.vtokenPrice}</span>
            <span
              className={cn(
                'font-display font-medium text-label-md',
                row.pnlTone === 'positive' && 'text-status-success',
                row.pnlTone === 'negative' && 'text-semantic-error',
                (row.pnlTone === 'neutral' || !row.pnlTone) && 'text-text-black dark:text-text-primary'
              )}
            >
              {row.pnl}
            </span>
            <QuickDetailChip variant={row.status.tone} label={row.status.label} size='sm' />
          </li>
        ))}
      </ul>
      {belowSlot}
    </TableShell>
  );
}
