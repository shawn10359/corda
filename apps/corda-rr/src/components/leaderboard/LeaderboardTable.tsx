import { cn } from '@/lib/utils';
import { TableShell } from '@/components/ui/TableShell';
import { RankPill } from '@/components/leaderboard/RankPill';

export interface LeaderboardRow {
  rank: number;
  address: string;
  points: number;
  /** Mark the current user's row to apply the "You" highlight. */
  isYou?: boolean;
}

export interface LeaderboardTableProps {
  title?: string;
  headerSlot?: React.ReactNode;
  rows: LeaderboardRow[];
  footerSlot?: React.ReactNode;
  className?: string;
}

const formatPoints = (v: number) => v.toLocaleString('en-US');

export function LeaderboardTable({ title = 'Points Leaderboard', headerSlot, rows, footerSlot, className }: LeaderboardTableProps) {
  return (
    <TableShell title={title} headerSlot={headerSlot} footerSlot={footerSlot} className={className}>
      <div className='grid grid-cols-[80px_1fr_160px] px-6 py-3 border-b border-border-subtle dark:border-lines-base'>
        <span className='font-display text-label-sm text-text-gray dark:text-text-secondary'>Rank</span>
        <span className='font-display text-label-sm text-text-gray dark:text-text-secondary'>wallet/Address</span>
        <span className='font-display text-label-sm text-text-gray dark:text-text-secondary text-right'>Total Points</span>
      </div>

      <ul>
        {rows.map((row, i) => (
          <li
            key={`${row.rank}-${row.address}-${i}`}
            className={cn('grid grid-cols-[80px_1fr_160px] items-center px-6 h-14 border-b last:border-b-0', 'border-border-subtle dark:border-lines-base')}
          >
            <div>
              <RankPill rank={row.rank} />
            </div>
            <div className='flex items-center gap-2 min-w-0'>
              <span className='font-mono text-label-md text-text-black dark:text-text-primary truncate'>{row.address}</span>
              {row.isYou ? (
                <span className='inline-flex items-center h-5 px-2 rounded-round bg-brand-orange text-white font-display text-label-sm'>You</span>
              ) : null}
            </div>
            <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary text-right'>{formatPoints(row.points)}</span>
          </li>
        ))}
      </ul>
    </TableShell>
  );
}
