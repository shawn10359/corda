import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { PortfolioTransaction } from '@/lib/types';
import { identityHeaders } from '@/lib/privy-identity';

export type ActivityChangeKind = 'appeared' | 'promoted' | 'vanished';

export interface ActivityChange {
  kind: ActivityChangeKind;
  row: PortfolioTransaction;
  /** Populated for `promoted` only. */
  previousStatus?: PortfolioTransaction['status'];
}

export interface InvestorActivity {
  items: PortfolioTransaction[];
  changes: ActivityChange[];
}

const REFETCH_MS = 4_000;
const LIMIT = 200;
const NO_ITEMS: PortfolioTransaction[] = [];
const NO_CHANGES: ActivityChange[] = [];

interface Tracked {
  investor: string;
  prevById: Map<string, PortfolioTransaction> | null;
  /** Rescue cache for proposals whose chain account got closed (settle_redemption refunds rent →
   *  the PDA disappears from getProgramAccounts). The upstream indexer would normally surface
   *  these from `redemption_event`, but its dedup race currently drops UI-driven redemption tx.
   *  Until the indexer is fixed we promote any vanished-while-processing row to "completed" and
   *  remember it in localStorage so it survives page reloads in the same browser. */
  settledByVanish: Map<string, PortfolioTransaction>;
}

export function useInvestorActivityPolling(investor: string | null): InvestorActivity {
  const { data } = useQuery({
    queryKey: ['portfolio-history', investor],
    queryFn: ({ signal }) => fetchPortfolioHistory(investor!, signal),
    enabled: investor !== null,
    refetchInterval: REFETCH_MS,
  });

  const [items, setItems] = useState<PortfolioTransaction[]>(NO_ITEMS);
  const [changes, setChanges] = useState<ActivityChange[]>(NO_CHANGES);
  const trackedRef = useRef<Tracked | null>(null);

  useEffect(() => {
    if (!investor) {
      trackedRef.current = null;
      setItems(NO_ITEMS);
      setChanges(NO_CHANGES);
      return;
    }
    let tracked = trackedRef.current;
    if (tracked?.investor !== investor) {
      // Rehydrate the rescue cache for this investor so a page reload doesn't lose a
      // visibly-settled redemption.
      tracked = trackedRef.current = { investor, prevById: null, settledByVanish: loadVanishCache(investor) };
      setItems(Array.from(tracked.settledByVanish.values()));
      setChanges(NO_CHANGES);
    }
    if (!data) {
      return;
    }

    const prev = tracked.prevById;
    const newChanges: ActivityChange[] = [];
    const nextById = new Map<string, PortfolioTransaction>();

    for (const row of data) {
      nextById.set(row.id, row);
      const old = prev?.get(row.id);
      if (!old) {
        if (prev) {
          newChanges.push({ kind: 'appeared', row });
        }
      } else if (old.status !== row.status) {
        newChanges.push({ kind: 'promoted', row, previousStatus: old.status });
      }
    }
    for (const [id, old] of prev ?? []) {
      if (nextById.has(id)) continue;
      // Settled-by-disappearance: the PDA was closed by the settle ix (redemption refunds rent).
      // Treat as completed, surface a "promoted" change so the toast fires, and cache so reloads
      // don't forget.
      if (old.status === 'processing') {
        const settled: PortfolioTransaction = {
          ...old,
          status: 'completed',
          // Keep the date the investor made the request. A redemption also records roughly when
          // it settled (now), until the indexer row brings the exact settlement time.
          ...(old.type === 'deposit' ? {} : { settledDate: new Date().toISOString() }),
        };
        tracked.settledByVanish.set(id, settled);
        saveVanishCache(investor, tracked.settledByVanish);
        newChanges.push({ kind: 'promoted', row: settled, previousStatus: 'processing' });
      } else {
        newChanges.push({ kind: 'vanished', row: old });
      }
    }

    // When the live source resurfaces a rescued row, refresh the rescue copy with the live data.
    // The original rescue stored the chain proposal's `expected_stablecoin_amount` (price ×
    // vTokens at proposal time); the indexer's `redemption_event` carries the actual settled
    // payout, which can differ if the price moved or part of the redemption was crossed via
    // offset_deposit_redemption. Update rather than evict so the row stays visible even when the
    // indexer flakes on a later poll — and persists across page reloads with the corrected amount.
    let cacheChanged = false;
    for (const row of data) {
      if (tracked.settledByVanish.has(row.id)) {
        tracked.settledByVanish.set(row.id, row);
        cacheChanged = true;
      }
    }
    if (cacheChanged) {
      saveVanishCache(investor, tracked.settledByVanish);
    }

    // Live rows, then any rescued rows the live source no longer returns.
    const rescued = Array.from(tracked.settledByVanish.values()).filter((row) => !nextById.has(row.id));

    tracked.prevById = nextById;
    setItems([...data, ...rescued]);
    if (newChanges.length) {
      setChanges(newChanges);
    }
  }, [investor, data]);

  return { items, changes };
}

async function fetchPortfolioHistory(investor: string, signal: AbortSignal): Promise<PortfolioTransaction[]> {
  const res = await fetch(`/api/portfolio-history?investor=${encodeURIComponent(investor)}&limit=${LIMIT}`, {
    signal,
    headers: await identityHeaders(),
  });
  if (!res.ok) {
    throw new Error(`portfolio-history responded ${res.status}`);
  }
  const data = (await res.json()) as { items?: PortfolioTransaction[] } | null;
  if (!Array.isArray(data?.items)) {
    throw new Error('portfolio-history response has no items');
  }
  return data.items;
}

/** localStorage key per investor — keeps caches isolated when a browser is used to demo multiple
 *  wallets. */
function cacheKey(investor: string): string {
  return `corda:settled-by-vanish:${investor}`;
}

function loadVanishCache(investor: string): Map<string, PortfolioTransaction> {
  if (typeof window === 'undefined') {
    return new Map();
  }
  try {
    const raw = window.localStorage.getItem(cacheKey(investor));
    if (!raw) {
      return new Map();
    }
    const parsed = JSON.parse(raw) as Record<string, PortfolioTransaction>;
    return new Map(Object.entries(parsed));
  } catch {
    return new Map();
  }
}

function saveVanishCache(investor: string, cache: Map<string, PortfolioTransaction>): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    const obj = Object.fromEntries(cache);
    window.localStorage.setItem(cacheKey(investor), JSON.stringify(obj));
  } catch {
    /* quota or private-mode — swallow; rescue is best-effort */
  }
}
