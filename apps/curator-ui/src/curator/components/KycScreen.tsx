import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';

import { configuredValue } from '../../chain/contracts/runtime';
import { getCuratorRoleAddress } from '../../chain/contracts/roles';
import { loadCuratorWhitelistEvents, type CuratorWhitelistEvent } from '../../chain/contracts/indexer';
import type { CuratorState, Session } from '../../app/types';
import CuratorFooter from './CuratorFooter';
import SolanaAddressLink from './SolanaAddressLink';

interface KycIdentity {
  id: string;
  name: string;
}

interface KycReviewTarget {
  id: string;
  identity: KycIdentity;
  wallet: string;
  status: string;
}

const walletAddress = configuredValue('VITE_SAMPLE_INVESTOR', getCuratorRoleAddress('kyc-manager', getCuratorRoleAddress('curator', 'Not configured')));
const identities: KycIdentity[] = [
  { id: 'john-smith', name: 'John Smith' },
  { id: 'daniel-barnes', name: 'Daniel Barnes' },
  { id: 'kate-moss', name: 'Kate Moss' },
];

function shortAddress(value: string) {
  if (!value) return 'n/a';
  return value.length > 18 ? `${value.slice(0, 8)}...${value.slice(-8)}` : value;
}

export default function KycScreen({ curator, isSubmitting: _isSubmitting, session }: { curator: CuratorState; isSubmitting: boolean; session: Session }) {
  const reviewTargets = useMemo<KycReviewTarget[]>(() => {
    const fallbackWallet = session.walletAddress || walletAddress;
    return identities.slice(0, 2).map((identity, index) => ({
      id: `kyc-${identity.id}`,
      identity,
      wallet: index === 0 ? walletAddress : fallbackWallet,
      status: 'In Review',
    }));
  }, [session.walletAddress]);

  return (
    <div className='grid gap-10'>
      <section className='grid gap-6'>
        <section className='grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(280px,360px)]'>
          <article className='rounded-[12px] border border-[#e4e4e4] bg-[#fbfbfb] p-5'>
            <div>
              <h2 className='m-0 text-[18px] font-medium leading-5 text-[#1b1a1a]'>KYC review queue</h2>
              <p className='m-0 mt-1 text-[12px] font-normal leading-4 text-[#888888]'>
                Wallets verified in KYC. Whitelisting follows from the KYC decision itself, so there is nothing to submit here.
              </p>
            </div>
            <div className='mt-4 grid gap-2'>
              {reviewTargets.map((target) => (
                <div
                  key={target.id}
                  className='flex min-h-[60px] flex-col gap-3 rounded-[8px] border border-[#eeeeee] bg-[#f4f4f4] p-3 sm:flex-row sm:items-center sm:justify-between'
                >
                  <div className='min-w-0'>
                    <SolanaAddressLink address={target.wallet} className='truncate font-mono text-[13px] font-medium leading-4 text-[#1b1a1a]'>
                      {target.wallet}
                    </SolanaAddressLink>
                    <p className='m-0 mt-1 text-[12px] font-normal leading-4 text-[#888888]'>{target.identity.name} · Added by KYC Manager</p>
                  </div>
                  <div className='flex shrink-0 items-center gap-3'>
                    <DarkStatus label={target.status} />
                  </div>
                </div>
              ))}
            </div>
          </article>

          <article className='rounded-[12px] border border-[#e4e4e4] bg-[#fbfbfb] p-5'>
            <h2 className='m-0 text-[18px] font-medium leading-5 text-[#1b1a1a]'>Vault access status</h2>
            <div className='mt-4 grid gap-2 text-[12px] leading-4'>
              <AddressPreview label='Vault' value={curator.contract.vaultPda} />
              <AddressPreview label='Authority' value={curator.contract.vaultConfig?.authority || 'Not loaded'} />
            </div>
            <div className='mt-4 flex flex-wrap gap-2'>
              <span className='inline-flex h-8 items-center rounded-[8px] bg-[#eeeeee] px-3 text-[12px] font-semibold text-[#555555]'>RBAC proxy</span>
              <span className='inline-flex h-8 items-center rounded-[8px] bg-[#eeeeee] px-3 text-[12px] font-semibold text-[#555555]'>Whitelist PDA</span>
            </div>
          </article>
        </section>

        <WhitelistEventsTable vault={curator.contract.vaultPda} />
      </section>

      <CuratorFooter />
    </div>
  );
}

function WhitelistEventsTable({ vault }: { vault: string }) {
  const [events, setEvents] = useState<CuratorWhitelistEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [message, setMessage] = useState('');
  const [refreshIndex, setRefreshIndex] = useState(0);

  useEffect(() => {
    let active = true;
    setStatus('loading');
    setMessage('');

    loadCuratorWhitelistEvents({ vault, limit: 8 })
      .then((page) => {
        if (!active) return;
        setEvents(page.items);
        setTotal(page.total);
        setStatus('ready');
      })
      .catch((error) => {
        if (!active) return;
        setEvents([]);
        setTotal(0);
        setStatus('error');
        setMessage(error instanceof Error ? error.message : 'Unable to load whitelist events.');
      });

    return () => {
      active = false;
    };
  }, [refreshIndex, vault]);

  return (
    <article className='rounded-[12px] border border-[#e4e4e4] bg-[#fbfbfb] p-5'>
      <div className='flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between'>
        <div>
          <h2 className='m-0 text-[18px] font-medium leading-5 text-[#1b1a1a]'>Whitelist events</h2>
          <p className='m-0 mt-1 text-[12px] font-normal leading-4 text-[#888888]'>Latest add and remove events from the indexer for this vault.</p>
        </div>
        <button
          type='button'
          onClick={() => setRefreshIndex((value) => value + 1)}
          disabled={status === 'loading'}
          className='inline-flex h-10 items-center gap-2 rounded-[8px] border border-[#d8d8d8] bg-white px-4 text-[13px] font-semibold text-[#555555] hover:border-[#1b1a1a] hover:text-[#1b1a1a] disabled:cursor-not-allowed disabled:opacity-60'
        >
          <RefreshCw size={14} className={status === 'loading' ? 'animate-spin' : ''} aria-hidden='true' />
          Refresh
        </button>
      </div>

      <div className='mt-4 overflow-hidden rounded-[10px] border border-[#eeeeee] bg-white'>
        <div className='overflow-x-auto'>
          <table className='w-full min-w-[860px] table-fixed border-collapse'>
            <colgroup>
              <col className='w-[128px]' />
              <col className='w-[260px]' />
              <col className='w-[176px]' />
              <col className='w-[112px]' />
              <col className='w-[184px]' />
            </colgroup>
            <thead>
              <tr className='bg-[#1b1a1a]'>
                <WhitelistEventHeader>Event</WhitelistEventHeader>
                <WhitelistEventHeader>Owner</WhitelistEventHeader>
                <WhitelistEventHeader>On-chain time</WhitelistEventHeader>
                <WhitelistEventHeader>Slot</WhitelistEventHeader>
                <WhitelistEventHeader>Signature</WhitelistEventHeader>
              </tr>
            </thead>
            <tbody>
              {status === 'ready' && events.length ? (
                events.map((event) => (
                  <tr key={event.id || event.signature} className='h-[56px] border-b border-[#eeeeee] bg-[#fbfbfb] last:border-b-0 hover:bg-white'>
                    <WhitelistEventCell>
                      <WhitelistEventBadge eventType={event.eventType} />
                    </WhitelistEventCell>
                    <WhitelistEventCell>
                      <span className='font-mono text-[#1b1a1a]' title={event.owner}>
                        {shortAddress(event.owner)}
                      </span>
                    </WhitelistEventCell>
                    <WhitelistEventCell>{formatEventDate(event.onChainTimestamp)}</WhitelistEventCell>
                    <WhitelistEventCell>
                      <span className='font-mono'>{event.slot.toLocaleString()}</span>
                    </WhitelistEventCell>
                    <WhitelistEventCell>
                      <span className='font-mono text-[#1b1a1a]' title={event.signature}>
                        {shortAddress(event.signature)}
                      </span>
                    </WhitelistEventCell>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className='h-24 px-4 text-center text-[13px] font-semibold text-[#777777]'>
                    {status === 'loading'
                      ? 'Loading whitelist events...'
                      : status === 'error'
                        ? message || 'Whitelist events are unavailable.'
                        : 'No whitelist events found for this vault.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <p className='m-0 mt-3 text-[12px] leading-4 text-[#888888]'>
        {status === 'ready'
          ? `Showing ${events.length.toLocaleString()} of ${total.toLocaleString()} indexed events.`
          : 'Backed by /api/vault/whitelist-events through the curator backend.'}
      </p>
    </article>
  );
}

function WhitelistEventHeader({ children }: { children: ReactNode }) {
  return <th className='h-10 px-4 text-left text-[12px] font-semibold leading-4 text-[#c4c4c4]'>{children}</th>;
}

function WhitelistEventCell({ children }: { children: ReactNode }) {
  return <td className='h-[56px] px-4 align-middle text-[13px] leading-4 text-[#555555]'>{children}</td>;
}

function WhitelistEventBadge({ eventType }: { eventType: string }) {
  const isAdd = eventType === 'VtokenWhitelistAdded';
  const label = isAdd ? 'Added' : eventType === 'VtokenWhitelistRemoved' ? 'Removed' : eventType || 'Unknown';
  const className = isAdd
    ? 'bg-emerald-100 text-emerald-700'
    : eventType === 'VtokenWhitelistRemoved'
      ? 'bg-red-100 text-red-700'
      : 'bg-[#eeeeee] text-[#555555]';

  return <span className={`inline-flex h-7 items-center rounded-full px-3 text-[12px] font-semibold ${className}`}>{label}</span>;
}

function formatEventDate(value: string | null) {
  if (!value) return 'n/a';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function AddressPreview({ label, value }: { label: string; value: string }) {
  return (
    <div className='grid gap-1 rounded-[8px] border border-[#eeeeee] bg-white px-3 py-2'>
      <span className='font-semibold text-[#777777]'>{label}</span>
      <SolanaAddressLink address={value} className='break-all font-mono text-[#1b1a1a]'>
        {value}
      </SolanaAddressLink>
    </div>
  );
}

function DarkStatus({ label }: { label: string }) {
  return (
    <span className='inline-flex h-7 items-center gap-2 rounded-full bg-[#333333] px-3 text-[12px] font-medium leading-4 text-[#fbfbfb]'>
      <span className='size-2 rounded-full bg-[#f6a014]' />
      {label}
    </span>
  );
}
