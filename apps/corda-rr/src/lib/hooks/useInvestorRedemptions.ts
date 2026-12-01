import { useQuery } from '@tanstack/react-query';
import type { InvestorRedemptionRow } from '~/routes/api.investor-redemptions';
import { identityHeaders } from '@/lib/privy-identity';

export type { InvestorRedemptionRow };

const REFETCH_MS = 5_000;
const NO_REDEMPTIONS: InvestorRedemptionRow[] = [];

export function useInvestorRedemptions(investor: string | null): InvestorRedemptionRow[] {
  const { data } = useQuery({
    queryKey: ['investor-redemptions', investor],
    queryFn: ({ signal }) => fetchInvestorRedemptions(investor!, signal),
    enabled: investor !== null,
    refetchInterval: REFETCH_MS,
  });
  return data ?? NO_REDEMPTIONS;
}

async function fetchInvestorRedemptions(investor: string, signal: AbortSignal): Promise<InvestorRedemptionRow[]> {
  const res = await fetch(`/api/investor-redemptions?investor=${encodeURIComponent(investor)}`, { signal, headers: await identityHeaders() });
  if (!res.ok) {
    throw new Error(`investor-redemptions responded ${res.status}`);
  }
  const data = (await res.json()) as { redemptions?: InvestorRedemptionRow[] } | null;
  return data?.redemptions ?? NO_REDEMPTIONS;
}
