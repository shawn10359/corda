import { useQuery } from '@tanstack/react-query';

export interface RewardsPoints {
  address: string;
  totalAmount: number;
  rank: number | null;
  totalAttributions: number;
  calculatedAt: string | null;
}

// Fuul recomputes points upstream every few minutes to hours.
const REFETCH_MS = 60_000;

export function useRewardsPoints(address: string | null) {
  return useQuery({
    queryKey: ['rewards-points', address],
    queryFn: ({ signal }) => fetchRewardsPoints(address!, signal),
    enabled: address !== null,
    refetchInterval: REFETCH_MS,
  });
}

async function fetchRewardsPoints(address: string, signal: AbortSignal): Promise<RewardsPoints> {
  const res = await fetch(`/api/rewards/points?address=${encodeURIComponent(address)}`, { signal });
  if (!res.ok) {
    throw new Error(`rewards/points responded ${res.status}`);
  }
  return (await res.json()) as RewardsPoints;
}
