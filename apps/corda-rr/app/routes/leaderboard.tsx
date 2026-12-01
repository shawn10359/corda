import { useState } from 'react';
import { useLoaderData } from 'react-router';
import { Navbar } from '@/components/layout/Navbar';
import { FooterBar } from '@/components/ui/FooterBar';
import { TogglePills } from '@/components/ui/TogglePills';
import { Pagination } from '@/components/ui/Pagination';
import { LeaderboardTable, type LeaderboardRow } from '@/components/leaderboard/LeaderboardTable';
import { YourPositionCard } from '@/components/leaderboard/YourPositionCard';
import { EntryGate } from '@/components/vault/EntryGate';
import { useOptionalWallet } from '@/components/providers/WalletProvider';
import { useRewardsPoints } from '@/lib/hooks/useRewardsPoints';

const PAGE_SIZE = 10;

interface BffLeaderboardEntry {
  rank: number;
  address: string;
  totalAmount: number;
}

interface BffLeaderboardResponse {
  entries: BffLeaderboardEntry[];
  page: number;
  pageSize: number;
  totalResults: number;
  calculatedAt: string | null;
}

/**
 * Loader hits the investor-backend-proxy leaderboard endpoint. When Fuul isn't
 * configured (`INVESTOR_BACKEND_URL` unset or `FUUL_API_KEY` missing on the investor-backend)
 * the route 503s — we surface that as `entries: []` so the table just
 * renders empty without throwing.
 */
export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const page = Math.max(1, Number(url.searchParams.get('page') ?? 1));
  const target = new URL('/api/rewards/leaderboard', url.origin);
  target.searchParams.set('page', String(page));
  target.searchParams.set('pageSize', String(PAGE_SIZE));
  try {
    const res = await fetch(target.toString());
    if (!res.ok) {
      return {
        entries: [] as BffLeaderboardEntry[],
        page,
        pageSize: PAGE_SIZE,
        totalResults: 0,
        calculatedAt: null,
      };
    }
    return (await res.json()) as BffLeaderboardResponse;
  } catch {
    return {
      entries: [] as BffLeaderboardEntry[],
      page,
      pageSize: PAGE_SIZE,
      totalResults: 0,
      calculatedAt: null,
    };
  }
}

function shortAddress(addr: string): string {
  if (addr.length <= 10) return addr;
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

function formatRelative(iso: string | null): string | undefined {
  if (!iso) return undefined;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return undefined;
  const ageMs = Date.now() - t;
  const min = Math.floor(ageMs / 60_000);
  if (min < 1) return 'Updated just now';
  if (min < 60) return `Updated ${min}min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `Updated ${hr}h ago`;
  const day = Math.floor(hr / 24);
  return `Updated ${day}d ago`;
}

export default function LeaderboardPage() {
  const leaderboard = useLoaderData<typeof loader>();
  const [range, setRange] = useState<'weekly' | 'all'>('all');
  // Fuul only exposes an "all-time" series — `range` is presentation-only
  // until a weekly snapshot endpoint lands. Wire-up captured in
  // PRODUCTION_TODO.WIP.md.
  void range;
  const [page, setPage] = useState(leaderboard.page ?? 1);

  const connectedPubkey = useOptionalWallet()?.publicKey ?? null;
  const { data: myPoints, isLoading: myPointsLoading } = useRewardsPoints(connectedPubkey);

  const rows: LeaderboardRow[] = leaderboard.entries.map((e) => ({
    rank: e.rank,
    address: shortAddress(e.address),
    points: e.totalAmount,
    isYou: connectedPubkey ? e.address === connectedPubkey : false,
  }));
  const totalPages = Math.max(1, Math.ceil(leaderboard.totalResults / (leaderboard.pageSize || PAGE_SIZE)));

  const yourPoints = myPoints ? myPoints.totalAmount.toLocaleString('en-US') : myPointsLoading ? '—' : '0';
  const yourAddress = connectedPubkey ? shortAddress(connectedPubkey) : 'Not connected';
  const updatedAt = formatRelative(myPoints?.calculatedAt ?? leaderboard.calculatedAt) ?? undefined;

  return (
    <div className='min-h-screen bg-surface-warm-white dark:bg-surface-base flex flex-col'>
      <Navbar />
      <EntryGate>
        <div className='relative w-full'>
          <div className='absolute inset-0 bg-hero-gradient -z-0' />
          <div className='relative max-w-content mx-auto px-8 py-8 md:py-10'>
            <h1 className='font-display font-medium text-heading-lg text-white max-w-[640px]'>Lorem ipsum dolor sit amet</h1>
            <p className='mt-2 font-display text-body-md text-white/90 max-w-[640px]'>
              Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.
            </p>
          </div>
        </div>

        <main className='flex-1 max-w-content w-full mx-auto px-8 pt-8 pb-16'>
          <div className='grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-6'>
            <YourPositionCard points={yourPoints} address={yourAddress} updatedAt={updatedAt} walletStatusTone='success' />

            <LeaderboardTable
              headerSlot={
                <TogglePills
                  options={[
                    { label: 'Weekly', value: 'weekly' },
                    { label: 'All time', value: 'all' },
                  ]}
                  value={range}
                  onChange={(v) => setRange(v as 'weekly' | 'all')}
                  size='sm'
                />
              }
              rows={rows}
              footerSlot={
                <div className='px-6 py-3 flex items-center justify-end'>
                  <Pagination
                    page={page}
                    totalPages={totalPages}
                    totalItems={leaderboard.totalResults}
                    pageSize={leaderboard.pageSize || PAGE_SIZE}
                    onPageChange={setPage}
                  />
                </div>
              }
            />
          </div>
        </main>

        <FooterBar />
      </EntryGate>
    </div>
  );
}
