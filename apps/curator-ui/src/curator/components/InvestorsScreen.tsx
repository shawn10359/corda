import { useMemo, useState } from 'react';
import { Copy, Search, X } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';

import { Button } from '@/components/ui/button';
import type { CuratorState } from '../../app/types';
import { tokenLabels, type TokenLabels } from '../../app/tokenLabels';
import CuratorDataTable, { type CuratorDataColumn } from './CuratorDataTable';
import CuratorFooter from './CuratorFooter';
import SolanaAddressLink from './SolanaAddressLink';

interface InvestorTableRow {
  wallet: string;
  id: string;
  status: string;
  active: boolean;
  depositedValue: number;
  deposited: string;
  redeemedValue: number;
  redeemed: string;
  netPositionValue: number;
  netPosition: string;
  currentValueValue: number;
  currentValue: string;
  lastActivity: string;
}

const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatUsd(value: number): string {
  return usd.format(Number.isFinite(value) ? value : 0);
}

function formatDate(value?: string): string {
  if (!value) return 'No indexed activity';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

function tableRowsFromCurator(curator: CuratorState): InvestorTableRow[] {
  return curator.investors.map((investor, index) => {
    const depositedValue = investor.totalDeposited ?? 0;
    const redeemedValue = investor.totalRedeemed ?? 0;
    const netPositionValue = investor.netPosition ?? Math.max(depositedValue - redeemedValue, 0);
    const currentValueValue = investor.currentValue ?? investor.balance ?? 0;

    return {
      wallet: investor.wallet,
      id: investor.id || `INV-${String(index + 1).padStart(4, '0')}`,
      status: investor.status,
      active: investor.status.toLowerCase() === 'active',
      depositedValue,
      deposited: formatUsd(depositedValue),
      redeemedValue,
      redeemed: formatUsd(redeemedValue),
      netPositionValue,
      netPosition: formatUsd(netPositionValue),
      currentValueValue,
      currentValue: formatUsd(currentValueValue),
      lastActivity: formatDate(investor.lastActivity),
    };
  });
}

const columns = (tokens: TokenLabels): Array<CuratorDataColumn<InvestorTableRow>> => [
  {
    id: 'investor',
    header: 'Investor',
    width: 220,
    sortable: true,
    sortValue: (row) => row.wallet,
    render: (row) => (
      <span className='grid grid-cols-[minmax(0,1fr)_16px] items-center gap-2'>
        <SolanaAddressLink address={row.wallet} className='line-clamp-2 break-all text-[#555555]'>
          {row.wallet}
        </SolanaAddressLink>
        <CopyWalletButton value={row.wallet} />
      </span>
    ),
  },
  {
    id: 'id',
    header: 'Investor ID',
    width: 106,
    sortable: true,
    sortValue: (row) => row.id,
    render: (row) => row.id,
  },
  {
    id: 'status',
    header: 'Status',
    width: 118,
    sortable: true,
    sortValue: (row) => row.status,
    render: (row) => <span className='inline-flex h-7 items-center rounded-full bg-[#eeeeee] px-3 text-[12px] font-semibold text-[#555555]'>{row.status}</span>,
  },
  {
    id: 'deposited',
    header: `Total Deposited (${tokens.stablecoin})`,
    width: 150,
    sortable: true,
    sortValue: (row) => row.depositedValue,
    render: (row) => row.deposited,
  },
  {
    id: 'redeemed',
    header: `Total Redeemed (${tokens.stablecoin})`,
    width: 154,
    sortable: true,
    sortValue: (row) => row.redeemedValue,
    render: (row) => row.redeemed,
  },
  {
    id: 'net',
    header: 'Net Position (USD)',
    width: 145,
    className: 'font-semibold text-[#1b1a1a]',
    sortable: true,
    sortValue: (row) => row.netPositionValue,
    render: (row) => row.netPosition,
  },
  {
    id: 'value',
    header: 'Current Value (USD)',
    width: 150,
    sortable: true,
    sortValue: (row) => row.currentValueValue,
    render: (row) => row.currentValue,
  },
  {
    id: 'lastActivity',
    header: 'Last Indexed Activity',
    width: 170,
    sortable: true,
    sortValue: (row) => row.lastActivity,
    render: (row) => row.lastActivity,
  },
  {
    id: 'action',
    width: 122,
    render: (row) => (
      <Button
        asChild
        type='button'
        variant='outline'
        className='h-8 w-full rounded-[8px] border-[#1b1a1a] bg-transparent px-3 text-[12px] font-semibold text-[#1b1a1a] hover:bg-[#1b1a1a] hover:text-white'
      >
        <Link to={`/curator/investors?investor=${encodeURIComponent(row.wallet)}`}>View</Link>
      </Button>
    ),
  },
];

export default function InvestorsScreen({ curator }: { curator: CuratorState; isSubmitting: boolean }) {
  const tokens = tokenLabels(curator.contract.vaultConfig);
  const [searchParams] = useSearchParams();
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [minimumPosition, setMinimumPosition] = useState('');
  const [activeOnly, setActiveOnly] = useState(false);
  const activeInvestor = searchParams.get('investor');
  const rows = useMemo(() => tableRowsFromCurator(curator), [curator]);
  const activeRow = useMemo(() => rows.find((row) => row.wallet === activeInvestor || row.id === activeInvestor), [activeInvestor, rows]);
  const statuses = useMemo(() => Array.from(new Set(rows.map((row) => row.status))).sort(), [rows]);
  const metrics = useMemo(
    () => ({
      deposited: rows.reduce((total, row) => total + row.depositedValue, 0),
      redeemed: rows.reduce((total, row) => total + row.redeemedValue, 0),
      currentValue: rows.reduce((total, row) => total + row.currentValueValue, 0),
    }),
    [rows]
  );
  const filteredRows = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const minimum = Number(minimumPosition.replace(/[^0-9.-]/g, ''));

    return rows.filter((row) => {
      const matchesSearch =
        !query || row.wallet.toLowerCase().includes(query) || row.id.toLowerCase().includes(query) || row.status.toLowerCase().includes(query);
      const matchesStatus = statusFilter === 'all' || row.status === statusFilter;
      const matchesActive = !activeOnly || row.active;
      const matchesMinimum = !minimumPosition.trim() || !Number.isFinite(minimum) || row.netPositionValue >= minimum;

      return matchesSearch && matchesStatus && matchesActive && matchesMinimum;
    });
  }, [activeOnly, minimumPosition, rows, searchQuery, statusFilter]);
  const hasActiveFilters = Boolean(searchQuery.trim() || statusFilter !== 'all' || minimumPosition.trim() || activeOnly);
  const resetFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setMinimumPosition('');
    setActiveOnly(false);
  };

  if (activeInvestor) {
    return <LiveInvestorDetail investorId={activeInvestor} row={activeRow} tokens={tokens} />;
  }

  return (
    <div className='grid gap-10'>
      <section className='grid gap-8'>
        <div className='grid gap-2 sm:grid-cols-2 xl:grid-cols-4'>
          <InvestorMetric label='Indexed Investors' value={String(rows.length)} chip={curator.investorsRead?.loaded ? 'Live indexer' : 'Unavailable'} />
          <InvestorMetric
            label={`Total Deposited (${tokens.stablecoin})`}
            value={formatUsd(metrics.deposited)}
            chip={`${rows.filter((row) => row.depositedValue > 0).length} wallets`}
          />
          <InvestorMetric
            label={`Total Redeemed (${tokens.stablecoin})`}
            value={formatUsd(metrics.redeemed)}
            chip={`${rows.filter((row) => row.redeemedValue > 0).length} wallets`}
          />
          <InvestorMetric label='Current Value (USD)' value={formatUsd(metrics.currentValue)} />
        </div>

        {curator.investorsRead?.loaded === false ? (
          <StatusBanner
            tone='error'
            title='Investor indexer read failed'
            detail={curator.investorsRead.error ?? 'Investor data is unavailable from the indexer.'}
          />
        ) : rows.length === 0 ? (
          <StatusBanner
            title='No indexed investor positions'
            detail={`The indexer returned no investor summary or ${tokens.vtoken} balance rows for the configured ${tokens.vtoken} mint.`}
          />
        ) : null}

        <div className='rounded-[16px] border border-[#dddddd] bg-[#f4f4f4] p-2 shadow-[0_1px_0_rgba(0,0,0,0.02)]'>
          <div className='flex flex-wrap items-center gap-2'>
            <label className='relative block min-w-0'>
              <Search className='pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-[#777777]' aria-hidden='true' />
              <input
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.currentTarget.value)}
                className='h-10 w-[min(100%,360px)] min-w-[260px] rounded-[10px] border border-[#dddddd] bg-[#fbfbfb] pl-10 pr-4 text-[14px] font-semibold text-[#1b1a1a] outline-none transition placeholder:font-normal placeholder:text-[#9e9e9e] focus:border-[#ff5637] focus:ring-2 focus:ring-[#ff5637]/20'
                placeholder='Search wallet or investor ID'
                type='search'
              />
            </label>

            <select
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.currentTarget.value)}
              className='h-10 min-w-[156px] rounded-[10px] border border-[#dddddd] bg-[#fbfbfb] px-4 text-[14px] font-semibold text-[#1b1a1a] outline-none transition focus:border-[#ff5637] focus:ring-2 focus:ring-[#ff5637]/20'
              aria-label='Filter investor status'
            >
              <option value='all'>All statuses</option>
              {statuses.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </select>

            <input
              value={minimumPosition}
              onChange={(event) => setMinimumPosition(event.currentTarget.value)}
              className='h-10 min-w-[146px] rounded-[10px] border border-[#dddddd] bg-[#fbfbfb] px-4 text-[14px] font-semibold text-[#1b1a1a] outline-none transition placeholder:font-normal placeholder:text-[#9e9e9e] focus:border-[#ff5637] focus:ring-2 focus:ring-[#ff5637]/20'
              inputMode='decimal'
              placeholder='Min position'
              aria-label='Minimum net position'
            />

            <label className='flex h-10 items-center gap-2 whitespace-nowrap rounded-[10px] border border-[#dddddd] bg-[#fbfbfb] px-4 text-[14px] font-semibold text-[#1b1a1a] transition hover:bg-white'>
              <input
                type='checkbox'
                checked={activeOnly}
                onChange={(event) => setActiveOnly(event.currentTarget.checked)}
                className='size-4 accent-[#ff5637]'
              />
              Active only
            </label>

            <span className='ml-auto inline-flex h-10 items-center rounded-[10px] border border-[#e4e4e4] bg-[#fbfbfb] px-3 text-[12px] font-semibold text-[#777777]'>
              <strong className='mr-1 text-[#1b1a1a]'>{filteredRows.length}</strong> / {rows.length}
            </span>

            {hasActiveFilters ? (
              <button
                type='button'
                onClick={resetFilters}
                className='inline-flex h-10 items-center gap-2 rounded-[10px] border border-[#dddddd] bg-[#fbfbfb] px-3 text-[13px] font-semibold text-[#555555] transition hover:border-[#cfcfcf] hover:bg-white'
              >
                <X size={14} aria-hidden='true' />
                Clear
              </button>
            ) : null}
          </div>
        </div>

        <CuratorDataTable rows={filteredRows} columns={columns(tokens)} rowKey={(row) => row.id} minWidth={1180} totalRows={filteredRows.length} />
      </section>

      <CuratorFooter />
    </div>
  );
}

function CopyWalletButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
    }
  };

  return (
    <button
      type='button'
      onClick={() => void handleCopy()}
      className='grid size-6 place-items-center rounded-[6px] text-[#9e9e9e] transition hover:bg-[#eeeeee] hover:text-[#555555]'
      aria-label='Copy investor wallet'
      title={copied ? 'Copied' : 'Copy investor wallet'}
    >
      <Copy size={14} aria-hidden='true' />
    </button>
  );
}

function StatusBanner({ detail, title, tone = 'empty' }: { detail: string; title: string; tone?: 'empty' | 'error' }) {
  return (
    <div className={`rounded-[12px] border p-4 ${tone === 'error' ? 'border-red-200 bg-red-50' : 'border-[#dddddd] bg-[#fbfbfb]'}`}>
      <h2 className={`m-0 text-[14px] font-semibold ${tone === 'error' ? 'text-red-800' : 'text-[#1b1a1a]'}`}>{title}</h2>
      <p className={`m-0 mt-1 text-[13px] leading-5 ${tone === 'error' ? 'text-red-700' : 'text-[#777777]'}`}>{detail}</p>
    </div>
  );
}

function LiveInvestorDetail({ investorId, row, tokens }: { investorId: string; row?: InvestorTableRow; tokens: TokenLabels }) {
  return (
    <div className='grid gap-10'>
      <div>
        <Button
          asChild
          variant='outline'
          className='h-10 rounded-[8px] border-[#111111] bg-transparent px-4 text-[13px] font-semibold text-[#111111] hover:bg-white'
        >
          <Link to='/curator/investors'>Back to investors</Link>
        </Button>
      </div>

      {!row ? (
        <StatusBanner title='Investor not found in indexer snapshot' detail={`No current investor row was returned for ${investorId}.`} tone='error' />
      ) : (
        <>
          <section className='rounded-[20px] border border-[#e4e4e4] bg-[#fbfbfb] p-6'>
            <div className='grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start'>
              <div className='min-w-0'>
                <p className='m-0 text-[12px] font-semibold uppercase tracking-[0.08em] text-[#888888]'>{row.id}</p>
                <SolanaAddressLink address={row.wallet} className='mt-2 break-all text-[24px] font-semibold leading-7 text-[#111111]'>
                  {row.wallet}
                </SolanaAddressLink>
                <p className='m-0 mt-3 text-[13px] leading-5 text-[#777777]'>Last indexed activity: {row.lastActivity}</p>
              </div>
              <span className='inline-flex h-8 items-center rounded-full bg-[#eeeeee] px-3 text-[12px] font-semibold text-[#555555]'>{row.status}</span>
            </div>
          </section>

          <section className='grid gap-2 sm:grid-cols-2 xl:grid-cols-4'>
            <InvestorMetric label={`Total Deposited (${tokens.stablecoin})`} value={row.deposited} />
            <InvestorMetric label={`Total Redeemed (${tokens.stablecoin})`} value={row.redeemed} />
            <InvestorMetric label='Net Position (USD)' value={row.netPosition} />
            <InvestorMetric label='Current Value (USD)' value={row.currentValue} />
          </section>

          <section className='rounded-[20px] border border-[#e4e4e4] bg-[#fbfbfb] p-6'>
            <h2 className='m-0 text-[18px] font-semibold text-[#111111]'>Indexed activity</h2>
            <p className='m-0 mt-2 text-[13px] leading-5 text-[#777777]'>
              Per-investor transaction history is not exposed by the current curator BFF. The detail view is limited to the live summary and latest{' '}
              {tokens.vtoken} balance snapshot.
            </p>
          </section>
        </>
      )}

      <CuratorFooter />
    </div>
  );
}

function InvestorMetric({ label, value, chip }: { label: string; value: string; chip?: string }) {
  return (
    <article className='min-h-[145px] rounded-[12px] border border-[#e4e4e4] bg-[#fbfbfb] px-6 py-6'>
      <div className='flex items-center justify-between gap-3'>
        <p className='m-0 text-[14px] font-normal leading-5 text-[#9e9e9e]'>{label}</p>
      </div>
      <strong className='mt-6 block text-[24px] font-semibold leading-6 text-[#1b1a1a]'>{value}</strong>
      {chip && (
        <span className='mt-4 inline-flex h-7 items-center rounded-[8px] bg-[#eeeeee] px-3 text-[12px] font-medium leading-4 text-[#888888]'>{chip}</span>
      )}
    </article>
  );
}
