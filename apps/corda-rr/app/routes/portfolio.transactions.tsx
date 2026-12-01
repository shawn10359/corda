import { useMemo, useState } from 'react';
import { Link, useLoaderData } from 'react-router';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Navbar } from '@/components/layout/Navbar';
import { FooterBar } from '@/components/ui/FooterBar';
import { SearchInput } from '@/components/ui/SearchInput';
import { TogglePills } from '@/components/ui/TogglePills';
import { DropdownButton } from '@/components/ui/DropdownButton';
import { Pagination } from '@/components/ui/Pagination';
import { TableShell } from '@/components/ui/TableShell';
import { QuickDetailChip } from '@/components/ui/QuickDetailChip';
import { TransactionDetailModal } from '@/components/vault/TransactionDetailModal';
import { portfolioTxToModalProps } from '@/lib/transaction-detail';
import { EntryGate } from '@/components/vault/EntryGate';
import { requireAppSession } from '@/lib/app-session.server';
import { useOptionalWallet } from '@/components/providers/WalletProvider';
import { useInvestorActivityPolling } from '@/lib/hooks/useInvestorActivityPolling';
import { VAULT } from '@/lib/mock-data';
import { applyChainStateToVault, fetchVaultChainState } from '@/lib/chain/vault-reads';
import { VaultProvider, useVault } from '@/components/providers/VaultProvider';
import { formatVTokenPrice, formatNumber, truncateAddress } from '@/lib/format';
import type { PortfolioTransaction } from '@/lib/types';

/** Placeholder for fields not known yet (e.g. vToken amount/price
 *  before settlement, or a row the indexer hasn't seen). */
const EMPTY = '—';

type Tab = 'all' | 'deposit' | 'redeem';
type Status = 'all' | 'completed' | 'processing';
type Sort = 'latest' | 'oldest';

const PAGE_SIZE = 10;

const TAB_OPTIONS = [
  { label: 'All', value: 'all' },
  { label: 'Deposits', value: 'deposit' },
  { label: 'Redemptions', value: 'redeem' },
] as const;

const STATUS_LABEL: Record<PortfolioTransaction['status'], string> = {
  completed: 'Completed',
  processing: 'Pending',
};

const STATUS_VARIANT: Record<PortfolioTransaction['status'], 'success' | 'processing'> = {
  completed: 'success',
  processing: 'processing',
};

/** Page data is only the vault name and the two unit labels, which come from the mints. */
export async function loader({ request }: { request: Request }) {
  // Before any data is fetched: nothing protected is loaded for a visitor who is not signed in.
  await requireAppSession(request);
  return { vault: applyChainStateToVault(VAULT, await fetchVaultChainState()) };
}

export default function PortfolioTransactionsPage() {
  const { vault } = useLoaderData<typeof loader>();
  const [tab, setTab] = useState<Tab>('all');
  const [statusFilter, setStatusFilter] = useState<Status>('all');
  const [sort, setSort] = useState<Sort>('latest');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [detailTx, setDetailTx] = useState<PortfolioTransaction | null>(null);

  // The investor's real proposal history (same chain-direct feed as the
  // portfolio summary page). Disconnected or empty → honest empty table,
  // never a fabricated demo. TODO(PROT-2448): populated once the connected
  // wallet has activity from the indexer.
  const connectedPubkey = useOptionalWallet()?.publicKey ?? null;
  const { items: investorActivity } = useInvestorActivityPolling(connectedPubkey);

  const allRows = investorActivity;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const f = allRows.filter((tx) => {
      if (tab !== 'all' && tx.type !== tab) return false;
      if (statusFilter !== 'all' && tx.status !== statusFilter) return false;
      if (q && !`${tx.amount} ${tx.type}`.toLowerCase().includes(q)) return false;
      return true;
    });
    return f.sort((a, b) => {
      const at = new Date(a.timestamp).getTime();
      const bt = new Date(b.timestamp).getTime();
      return sort === 'latest' ? bt - at : at - bt;
    });
  }, [allRows, tab, statusFilter, sort, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const visible = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  return (
    <VaultProvider vault={vault}>
      <div className='min-h-screen bg-surface-warm-white dark:bg-surface-base flex flex-col'>
        <Navbar />
        <EntryGate>
          <header className='w-full border-b border-lines-base bg-surface-base'>
            <div className='max-w-content mx-auto px-8 pt-6 pb-6 flex flex-col gap-3'>
              <Link
                to='/portfolio'
                className='inline-flex items-center gap-1.5 font-display text-label-md text-text-secondary hover:text-text-primary transition-colors w-fit'
              >
                <ChevronLeft className='w-4 h-4' />
                Portfolio <span className='text-text-tertiary'>/</span> Transactions
              </Link>
              <div className='flex items-end justify-between gap-6 flex-wrap'>
                <div className='flex flex-col gap-1'>
                  <h1 className='font-display font-medium text-heading-lg text-text-primary'>Transactions</h1>
                  <p className='font-display text-body-md text-text-secondary max-w-[640px]'>
                    Review your subscriptions, redemptions and other activity across your holdings.
                  </p>
                </div>
                <div className='flex items-center gap-2'>
                  <SearchInput
                    value={search}
                    onChange={(v) => {
                      setSearch(v);
                      setPage(1);
                    }}
                    placeholder='Search by X, Y and Z'
                    className='w-[300px]'
                  />
                </div>
              </div>
            </div>
          </header>

          <main className='flex-1 max-w-content w-full mx-auto px-8 pt-6 pb-16 flex flex-col gap-4'>
            <div className='flex items-center justify-between gap-3 flex-wrap'>
              <TogglePills
                options={TAB_OPTIONS}
                value={tab}
                onChange={(v) => {
                  setTab(v as Tab);
                  setPage(1);
                }}
                size='sm'
              />
              <div className='flex items-center gap-2'>
                <DropdownButton
                  labelPrefix='Status'
                  value={statusFilter}
                  options={[
                    { value: 'all', label: 'All' },
                    { value: 'completed', label: 'Completed' },
                    { value: 'processing', label: 'Pending' },
                  ]}
                  onChange={(v) => {
                    setStatusFilter(v as Status);
                    setPage(1);
                  }}
                  ariaLabel='Status filter'
                />
                <DropdownButton
                  labelPrefix='Sort'
                  value={sort}
                  options={[
                    { value: 'latest', label: 'Latest' },
                    { value: 'oldest', label: 'Oldest' },
                  ]}
                  onChange={(v) => setSort(v as Sort)}
                  ariaLabel='Sort'
                />
              </div>
            </div>

            <TableShell title='Transactions'>
              {tab === 'all' ? (
                <TxTableAll rows={visible} onRowClick={setDetailTx} />
              ) : tab === 'deposit' ? (
                <TxTableDeposits rows={visible} onRowClick={setDetailTx} />
              ) : (
                <TxTableRedemptions rows={visible} onRowClick={setDetailTx} />
              )}
              {visible.length === 0 ? (
                <div className='px-6 py-12 text-center font-display text-body-md text-text-secondary'>No transactions match your filters.</div>
              ) : null}
            </TableShell>

            <div className='flex items-center justify-between'>
              <span className='font-display text-body-sm text-text-secondary'>
                <span className='text-brand-orange'>
                  {(safePage - 1) * PAGE_SIZE + 1}-{Math.min(safePage * PAGE_SIZE, filtered.length)}
                </span>{' '}
                of {filtered.length}
              </span>
              <Pagination page={safePage} totalPages={totalPages} totalItems={filtered.length} pageSize={PAGE_SIZE} onPageChange={setPage} />
            </div>
          </main>

          {detailTx ? (
            <TransactionDetailModal
              open={detailTx !== null}
              onOpenChange={(o) => !o && setDetailTx(null)}
              {...portfolioTxToModalProps(detailTx, vault, connectedPubkey)}
            />
          ) : null}

          <FooterBar />
        </EntryGate>
      </div>
    </VaultProvider>
  );
}

/* ─── Per-tab table variants ────────────────────────────────────────────
 * Figma annotation 1476:49992: "This table uses a single, unified
 * transaction system that adapts based on context. The 'All' view stays
 * simple for quick scanning, while Deposit and Redemptions views surface
 * relevant, detailed fields, with full breakdowns handled in the modal."
 * ────────────────────────────────────────────────────────────────────── */

interface TxTableProps {
  rows: PortfolioTransaction[];
  onRowClick: (tx: PortfolioTransaction) => void;
}

function TxVaultCell() {
  const { name } = useVault();
  return (
    <div className='flex items-center gap-2 min-w-0'>
      <span className='w-6 h-6 rounded-md bg-hero-gradient inline-flex items-center justify-center shrink-0'>
        <span className='font-display font-medium text-label-sm text-white'>F</span>
      </span>
      <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary truncate'>{name}</span>
    </div>
  );
}

function StatusCell({ status }: { status: PortfolioTransaction['status'] }) {
  return <QuickDetailChip variant={STATUS_VARIANT[status]} label={STATUS_LABEL[status]} size='sm' />;
}

function TxTableAll({ rows, onRowClick }: TxTableProps) {
  const { vtokenName } = useVault();
  const gridCols = 'grid-cols-[90px_1.6fr_1fr_1fr_1.4fr_1fr_120px_24px]';
  return (
    <>
      <div className={`grid ${gridCols} gap-4 px-6 py-3 border-b border-border-subtle dark:border-lines-base`}>
        {['Type', 'Vault', `${vtokenName} Amount`, `${vtokenName} price`, 'Transaction ID', 'Date', 'Status', ''].map((h) => (
          <span key={h || 'act'} className='font-display text-label-sm text-text-gray dark:text-text-secondary'>
            {h}
          </span>
        ))}
      </div>
      {rows.map((tx) => (
        <button
          key={tx.id}
          type='button'
          onClick={() => onRowClick(tx)}
          className={`w-full grid ${gridCols} gap-4 items-center px-6 h-14 text-left border-b last:border-b-0 border-border-subtle dark:border-lines-base hover:bg-surface-sublabel transition-colors`}
        >
          <span className='font-display text-label-md text-text-black dark:text-text-primary'>{tx.type === 'deposit' ? 'Deposit' : 'Redeem'}</span>
          <TxVaultCell />
          <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>
            {tx.vtokenAmount != null ? `${tx.type === 'redeem' ? '-' : '+'}${formatNumber(tx.vtokenAmount, 2)}` : EMPTY}
          </span>
          <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>
            {tx.vtokenPrice != null ? `$${formatVTokenPrice(tx.vtokenPrice)}` : EMPTY}
          </span>
          <div className='flex items-center gap-1.5 min-w-0'>
            <span className='font-mono text-body-sm text-text-secondary truncate' title={tx.txHash || undefined}>
              {tx.txHash ? truncateAddress(tx.txHash) : EMPTY}
            </span>
          </div>
          <span className='font-display text-body-md text-text-secondary'>{tx.date}</span>
          <StatusCell status={tx.status} />
          <ChevronRight className='w-4 h-4 text-text-tertiary' />
        </button>
      ))}
    </>
  );
}

function TxTableDeposits({ rows, onRowClick }: TxTableProps) {
  // Vault | Amount | vToken Received | NAV Rate | Requested | Settled | Status | chev
  const { vtokenName, stablecoinName } = useVault();
  const gridCols = 'grid-cols-[1.6fr_1fr_1fr_1fr_1.2fr_1.2fr_120px_24px]';
  return (
    <>
      <div className={`grid ${gridCols} gap-4 px-6 py-3 border-b border-border-subtle dark:border-lines-base`}>
        {['Vault', `Amount (${stablecoinName})`, `${vtokenName} Received`, 'NAV Rate', 'Requested Date', 'Settled Date', 'Status', ''].map((h) => (
          <span key={h || 'act'} className='font-display text-label-sm text-text-gray dark:text-text-secondary'>
            {h}
          </span>
        ))}
      </div>
      {rows.map((tx) => (
        <button
          key={tx.id}
          type='button'
          onClick={() => onRowClick(tx)}
          className={`w-full grid ${gridCols} gap-4 items-center px-6 h-14 text-left border-b last:border-b-0 border-border-subtle dark:border-lines-base hover:bg-surface-sublabel transition-colors`}
        >
          <TxVaultCell />
          <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>${formatNumber(tx.amount, 2)}</span>
          <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>
            {tx.vtokenAmount != null ? formatNumber(tx.vtokenAmount, 0) : EMPTY}
          </span>
          <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>
            {tx.navRate != null ? formatNumber(tx.navRate, 3) : EMPTY}
          </span>
          <span className='font-display text-body-md text-text-secondary'>{tx.requestedDate ?? tx.date}</span>
          <span className='font-display text-body-md text-text-secondary'>{tx.settledDate ?? EMPTY}</span>
          <StatusCell status={tx.status} />
          <ChevronRight className='w-4 h-4 text-text-tertiary' />
        </button>
      ))}
    </>
  );
}

function TxTableRedemptions({ rows, onRowClick }: TxTableProps) {
  // Vault | Amount | Fees | NAV Rate | Requested | Settled | Status | chev
  const { stablecoinName } = useVault();
  const gridCols = 'grid-cols-[1.6fr_1fr_1fr_1fr_1.2fr_1.2fr_120px_24px]';
  return (
    <>
      <div className={`grid ${gridCols} gap-4 px-6 py-3 border-b border-border-subtle dark:border-lines-base`}>
        {['Vault', `Amount (${stablecoinName})`, `Fees (${stablecoinName})`, 'NAV Rate', 'Requested Date', 'Settled Date', 'Status', ''].map((h) => (
          <span key={h || 'act'} className='font-display text-label-sm text-text-gray dark:text-text-secondary'>
            {h}
          </span>
        ))}
      </div>
      {rows.map((tx) => (
        <button
          key={tx.id}
          type='button'
          onClick={() => onRowClick(tx)}
          className={`w-full grid ${gridCols} gap-4 items-center px-6 h-14 text-left border-b last:border-b-0 border-border-subtle dark:border-lines-base hover:bg-surface-sublabel transition-colors`}
        >
          <TxVaultCell />
          <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>${formatNumber(tx.amount, 2)}</span>
          <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>
            {tx.fees != null ? `$${formatNumber(tx.fees, 2)}` : EMPTY}
          </span>
          <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>
            {tx.navRate != null ? formatNumber(tx.navRate, 3) : EMPTY}
          </span>
          <span className='font-display text-body-md text-text-secondary'>{tx.requestedDate ?? tx.date}</span>
          <span className='font-display text-body-md text-text-secondary'>{tx.settledDate ?? EMPTY}</span>
          <StatusCell status={tx.status} />
          <ChevronRight className='w-4 h-4 text-text-tertiary' />
        </button>
      ))}
    </>
  );
}
