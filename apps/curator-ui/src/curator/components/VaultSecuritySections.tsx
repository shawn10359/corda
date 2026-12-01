import { useState } from 'react';
import { Copy, Snowflake, Sun } from 'lucide-react';
import { PublicKey } from '@solana/web3.js';

import type { CuratorEmergencyEvent, CuratorState } from '../../app/types';
import { tokenLabels } from '../../app/tokenLabels';
import ContractSimulationCard from './ContractSimulationCard';
import { DisclosurePanel } from './DisclosurePanel';
import { OperationActionCard } from './OperationActionCard';
import { OperationReviewModal } from './OperationReviewModal';

type AccessReviewTarget = 'freeze' | 'thaw';

function isValidPublicKey(value: string) {
  try {
    new PublicKey(value.trim());
    return true;
  } catch {
    return false;
  }
}

function formatDate(value?: string | null): string {
  if (!value) return 'No indexed timestamp';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

function shortAddress(value?: string | null): string {
  if (!value) return 'Not indexed';
  return value.length > 18 ? `${value.slice(0, 8)}...${value.slice(-8)}` : value;
}

function eventActor(event: CuratorEmergencyEvent): string {
  return event.engagedBy || event.liftedBy || '';
}

function eventTimestamp(event: CuratorEmergencyEvent): string {
  return formatDate(event.onChainTimestamp ?? event.indexerUpdatedAt);
}

function boolLabel(value: boolean | null): string {
  if (value === true) return 'true';
  if (value === false) return 'false';
  return '-';
}

export function VaultAccessControls({ curator, isSubmitting }: { curator: CuratorState; isSubmitting: boolean }) {
  const tokens = tokenLabels(curator.contract.vaultConfig);
  const [reviewTarget, setReviewTarget] = useState<AccessReviewTarget | null>(null);
  const [targetVtokenAccount, setTargetVtokenAccount] = useState('');
  const targetVtokenReady = isValidPublicKey(targetVtokenAccount);

  return (
    <DisclosurePanel
      id='access-controls'
      label='Asset security'
      title='Access controls'
      description={`Manage transfer access for selected ${tokens.vtoken} token accounts.`}
      badge='RBAC proxy'
    >
      <div className='grid gap-5'>
        <label className='grid gap-2 rounded-[12px] border border-[#eeeeee] bg-white p-4'>
          <span className='text-[11px] font-semibold uppercase tracking-[0.08em] text-[#777777]'>Target {tokens.vtoken} token account</span>
          <input
            value={targetVtokenAccount}
            onChange={(event) => setTargetVtokenAccount(event.currentTarget.value)}
            aria-invalid={Boolean(targetVtokenAccount) && !targetVtokenReady}
            className='h-10 rounded-[8px] border border-[#dddddd] bg-white px-3 font-mono text-[11px] text-[#111111] outline-none focus:border-[#ff5637] focus:ring-2 focus:ring-[#ff5637]/20'
            placeholder='Token account public key'
          />
        </label>

        <div className='grid gap-3 xl:grid-cols-2'>
          <OperationActionCard
            icon={Snowflake}
            label='Transfer access'
            title={`Freeze ${tokens.vtoken} token account`}
            description='Restrict transfers for a selected account using the configured vault mint.'
            onReview={() => setReviewTarget('freeze')}
            disabled={!targetVtokenReady}
            disabledHint={`Enter a valid ${tokens.vtoken} token account to continue.`}
            tone='danger'
          />
          <OperationActionCard
            icon={Sun}
            label='Transfer access'
            title={`Thaw ${tokens.vtoken} token account`}
            description={`Restore transfers for a selected frozen ${tokens.vtoken} token account.`}
            onReview={() => setReviewTarget('thaw')}
            disabled={!targetVtokenReady}
            disabledHint={`Enter a valid ${tokens.vtoken} token account to continue.`}
          />
        </div>

        {reviewTarget ? (
          <OperationReviewModal
            title={reviewTarget === 'freeze' ? `Freeze ${tokens.vtoken} token account` : `Thaw ${tokens.vtoken} token account`}
            description='Review the selected account, simulation output, and connected signing wallet before submitting.'
            onClose={() => setReviewTarget(null)}
          >
            {reviewTarget === 'freeze' && targetVtokenReady ? (
              <ContractSimulationCard
                curator={curator}
                instructionName='freeze_vtoken_account'
                operation='freeze-vtoken-account'
                title={`Freeze ${tokens.vtoken} token account`}
                description={`Freeze a selected ${tokens.vtoken} token account using the vault's configured mint.`}
                isSubmitting={isSubmitting}
                simulationInput={{ accountOverrides: { target_vtoken: targetVtokenAccount.trim() } }}
              />
            ) : null}
            {reviewTarget === 'thaw' && targetVtokenReady ? (
              <ContractSimulationCard
                curator={curator}
                instructionName='thaw_vtoken_account'
                operation='thaw-vtoken-account'
                title={`Thaw ${tokens.vtoken} token account`}
                description={`Restore transfers for a selected frozen ${tokens.vtoken} token account.`}
                isSubmitting={isSubmitting}
                simulationInput={{ accountOverrides: { target_vtoken: targetVtokenAccount.trim() } }}
              />
            ) : null}
          </OperationReviewModal>
        ) : null}
      </div>
    </DisclosurePanel>
  );
}

function EmergencyEventsTable({ events }: { events: CuratorEmergencyEvent[] }) {
  if (!events.length) {
    return (
      <div className='rounded-[12px] border border-[#dddddd] bg-[#fbfbfb] p-4'>
        <h3 className='m-0 text-[14px] font-semibold text-[#1b1a1a]'>No indexed emergency events</h3>
        <p className='m-0 mt-1 text-[13px] leading-5 text-[#777777]'>The indexer returned no emergency stop or lift events for this vault.</p>
      </div>
    );
  }

  return (
    <div className='overflow-hidden rounded-[12px] border border-[#e4e4e4] bg-[#fbfbfb]'>
      <div className='overflow-x-auto'>
        <table className='w-full min-w-[980px] border-collapse text-left'>
          <thead className='bg-[#1b1a1a] text-[#fbfbfb]'>
            <tr>
              {['Event', 'Deposits', 'Redemptions', 'Actor', 'Indexed At', 'Signature'].map((header) => (
                <th key={header} className='h-10 px-6 text-[12px] font-normal leading-4'>
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {events.map((event, index) => (
              <tr
                key={event.id || `${event.signature}-${index}`}
                className='border-b border-[#eeeeee] text-[12px] font-normal leading-4 text-[#555555] last:border-b-0'
              >
                <td className='h-[52px] px-6'>{event.eventType || 'Emergency event'}</td>
                <td className='h-[52px] px-6'>{boolLabel(event.deposits)}</td>
                <td className='h-[52px] px-6'>{boolLabel(event.redemptions)}</td>
                <td className='h-[52px] px-6'>{shortAddress(eventActor(event))}</td>
                <td className='h-[52px] px-6'>{eventTimestamp(event)}</td>
                <td className='h-[52px] px-6'>
                  <span className='inline-flex max-w-full items-center gap-2'>
                    <span className='truncate font-mono'>{shortAddress(event.signature)}</span>
                    {event.signature ? (
                      <button
                        type='button'
                        onClick={() => void navigator.clipboard?.writeText(event.signature)}
                        className='grid size-6 shrink-0 place-items-center rounded-[6px] text-[#999999] hover:bg-[#eeeeee] hover:text-[#111111]'
                        aria-label={`Copy signature ${event.signature}`}
                        title='Copy signature'
                      >
                        <Copy size={13} aria-hidden='true' />
                      </button>
                    ) : null}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function EmergencyEventHistory({ curator }: { curator: CuratorState }) {
  const emergencyEvents = curator.emergencyEvents?.items ?? [];

  return (
    <DisclosurePanel
      id='event-history'
      label='Audit trail'
      title='Emergency event history'
      description='Indexed emergency stop and recovery events for this vault.'
      badge={`${emergencyEvents.length} events`}
    >
      {curator.emergencyEvents?.loaded === false ? (
        <div className='rounded-[12px] border border-red-200 bg-red-50 p-4'>
          <h3 className='m-0 text-[14px] font-semibold text-red-800'>Emergency event read failed</h3>
          <p className='m-0 mt-1 text-[13px] leading-5 text-red-700'>{curator.emergencyEvents.error ?? 'Emergency events are unavailable.'}</p>
        </div>
      ) : (
        <EmergencyEventsTable events={emergencyEvents} />
      )}
    </DisclosurePanel>
  );
}
