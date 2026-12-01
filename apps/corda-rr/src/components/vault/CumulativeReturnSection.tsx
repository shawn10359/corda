import { cn } from '@/lib/utils';
import { CumulativeReturnTable } from '@/components/vault/CumulativeReturnTable';
import type { PeriodReturn } from '@/lib/yield';

export interface CumulativeReturnSectionProps {
  perf7d: PeriodReturn | null;
  perf30d: PeriodReturn | null;
  perfYtd: PeriodReturn | null;
  className?: string;
}

/** Heading + the 7D/30D/YTD cumulative-return table (`null` = N/A). Shared between the
 *  vault hero section and the Performance tab so both stay in sync. */
export function CumulativeReturnSection({ perf7d, perf30d, perfYtd, className }: CumulativeReturnSectionProps) {
  return (
    <div className={cn(className)}>
      <h4 className='font-display font-medium text-label-lg text-text-black dark:text-text-primary mb-3'>Cumulative return (not annualized)</h4>
      <CumulativeReturnTable perf7d={perf7d} perf30d={perf30d} perfYtd={perfYtd} />
    </div>
  );
}
