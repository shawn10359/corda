import { cn } from '@/lib/utils';

export interface RankPillProps {
  rank: number;
  className?: string;
}

export function RankPill({ rank, className }: RankPillProps) {
  const tone = TONES[rank] ?? TONES.default;
  return (
    <span className={cn('inline-flex items-center justify-center w-7 h-7 rounded-md font-display font-medium text-label-sm', tone, className)}>{rank}</span>
  );
}

const TONES: Record<string | number, string> = {
  1: 'bg-brand-orange text-white',
  2: 'bg-text-light-gray text-text-black',
  3: 'bg-[#C58E5B] text-white',
  default: 'bg-surface-warm-white text-text-black dark:bg-surface-sublabel dark:text-text-primary',
};
