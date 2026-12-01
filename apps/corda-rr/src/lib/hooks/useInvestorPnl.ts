import { useQuery } from '@tanstack/react-query';
import { identityHeaders } from '@/lib/privy-identity';
import type { InvestorPnlWindows } from '@/lib/indexer/pnl';
import type { PnlSeriesPoint } from '@/lib/indexer/pnlSeries';

export interface InvestorPnl {
  /** Ascending by date. */
  points: PnlSeriesPoint[];
  /** Null when the indexer is unreachable or the investor has fewer than two daily snapshots. */
  windows: InvestorPnlWindows | null;
}

const REFETCH_MS = 30_000;
const NO_PNL: InvestorPnl = { points: [], windows: null };

export function useInvestorPnl(investor: string | null): InvestorPnl {
  const { data } = useQuery({
    queryKey: ['investor-pnl', investor],
    queryFn: ({ signal }) => fetchInvestorPnl(investor!, signal),
    enabled: investor !== null,
    refetchInterval: REFETCH_MS,
  });
  return data ?? NO_PNL;
}

async function fetchInvestorPnl(investor: string, signal: AbortSignal): Promise<InvestorPnl> {
  const res = await fetch(`/api/investor-pnl?investor=${encodeURIComponent(investor)}`, { signal, headers: await identityHeaders() });
  if (!res.ok) {
    throw new Error(`investor-pnl responded ${res.status}`);
  }
  const data = (await res.json()) as { windows?: InvestorPnlWindows | null; series?: { points?: PnlSeriesPoint[] } | null } | null;
  return { points: data?.series?.points ?? NO_PNL.points, windows: data?.windows ?? null };
}
