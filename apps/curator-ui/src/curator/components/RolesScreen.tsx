import { Copy } from 'lucide-react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/button';
import type { CuratorState } from '../../app/types';
import { CURATOR_OPERATION_TEMPLATES } from '../../chain/contracts/catalog';
import { getBackendSigningConfig } from '../../chain/contracts/runtime';
import { getCuratorRoleDefinitions } from '../../chain/contracts/roles';
import CuratorFooter from './CuratorFooter';
import SolanaAddressLink from './SolanaAddressLink';

interface RoleRow {
  id: string;
  label: string;
  count?: string;
  scope: string;
  addresses: string[];
  source: string;
}

interface OperationCoverageRow {
  category: string;
  count: number;
  labels: string[];
}

const categoryLabels: Record<string, string> = {
  Config: 'Config operations',
  Deposits: 'Deposit operations',
  Redemptions: 'Redemption operations',
  Access: 'Access operations',
};

function addressStatus(value: string): string {
  if (!value || value === 'Not configured') return 'Missing';
  return 'Configured';
}

function configured(value: string | undefined): string {
  return value?.trim() || 'Not configured';
}

export default function RolesScreen({ curator }: { curator: CuratorState; isSubmitting: boolean }) {
  const config = curator.contract.vaultConfig;
  const backendSigning = getBackendSigningConfig();
  const operationCoverage = CURATOR_OPERATION_TEMPLATES.reduce<OperationCoverageRow[]>((rows, template) => {
    const existing = rows.find((row) => row.category === template.category);
    if (existing) {
      existing.count += 1;
      existing.labels.push(template.label);
      return rows;
    }
    return [...rows, { category: template.category, count: 1, labels: [template.label] }];
  }, []);
  const roles: RoleRow[] = [
    {
      id: 'vault-authority',
      label: 'Vault Authority',
      scope: 'Current authority stored in the vault account.',
      addresses: [configured(config?.authority)],
      source: config?.exists ? 'vault state' : 'rpc unavailable',
    },
    {
      id: 'compliance-authority',
      label: 'Compliance Authority',
      scope: 'Authority used for compliance-gated vault operations.',
      addresses: [configured(config?.complianceAuthority)],
      source: config?.exists ? 'vault state' : 'rpc unavailable',
    },
    {
      id: 'backend-whitelist-signer',
      label: 'Backend Whitelist Signer',
      scope: 'Server-side signer the KYC webhook whitelists and un-whitelists vToken holders with.',
      addresses: [configured(backendSigning.whitelistAddress)],
      source: 'curator backend config',
    },
    ...getCuratorRoleDefinitions().map((role) => ({
      id: role.id,
      label: role.label,
      count: role.threshold,
      scope: role.scope,
      addresses: role.addresses.length ? role.addresses : ['Not configured'],
      source: 'frontend runtime config',
    })),
  ];

  return (
    <div className='grid gap-10'>
      <section className='rounded-[20px] border border-[#e4e4e4] bg-[#fbfbfb] p-6'>
        <div className='grid gap-6 xl:grid-cols-[minmax(260px,419px)_minmax(0,763px)] xl:justify-between'>
          <div className='max-w-[419px]'>
            <h2 className='m-0 text-[16px] font-medium leading-4 text-[#1b1a1a]'>Vault Roles</h2>
            <p className='m-0 mt-2 text-[12px] font-normal leading-4 text-[#888888]'>This page reads authorities and configured signer addresses.</p>
            <Button
              asChild
              variant='outline'
              className='mt-5 h-10 rounded-[8px] border-[#111111] bg-transparent px-4 text-[13px] font-semibold text-[#111111] hover:bg-white'
            >
              <Link to='/curator/management'>Open Treasury management</Link>
            </Button>
          </div>

          <div className='grid gap-3'>
            {roles.map((role) => (
              <RoleValueRow key={role.id} role={role} />
            ))}
          </div>
        </div>
      </section>

      <section className='rounded-[20px] border border-[#e4e4e4] bg-[#fbfbfb] p-6'>
        <div className='grid gap-6 xl:grid-cols-[minmax(260px,419px)_minmax(0,763px)] xl:justify-between'>
          <div className='max-w-[419px]'>
            <h2 className='m-0 text-[16px] font-medium leading-4 text-[#1b1a1a]'>Operation Coverage</h2>
            <p className='m-0 mt-2 text-[12px] font-normal leading-4 text-[#888888]'>
              These rows are derived from the IDL-backed curator transaction templates. Live RBAC permission checks still run inside each transaction panel
              before execution.
            </p>
          </div>

          <div className='grid gap-2'>
            {operationCoverage.map((coverage) => (
              <article
                key={coverage.category}
                className='grid min-h-[70px] gap-2 rounded-[8px] border border-[#eeeeee] bg-[#f4f4f4] p-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-center'
              >
                <span className='min-w-0'>
                  <strong className='block text-[14px] font-semibold text-[#111111]'>{categoryLabels[coverage.category] ?? coverage.category}</strong>
                  <span className='mt-1 block text-[13px] leading-5 text-[#777777]'>
                    {coverage.labels.slice(0, 4).join(', ')}
                    {coverage.labels.length > 4 ? `, +${coverage.labels.length - 4} more` : ''}
                  </span>
                </span>
                <StatusPill label={`${coverage.count} flows`} tone='green' />
              </article>
            ))}
          </div>
        </div>
      </section>

      <CuratorFooter />
    </div>
  );
}

function RoleValueRow({ role }: { role: RoleRow }) {
  return (
    <div className='flex min-h-[76px] flex-col gap-4 rounded-[8px] border border-[#eeeeee] bg-[#f4f4f4] p-4 sm:flex-row sm:items-center sm:justify-between'>
      <div className='min-w-0'>
        <p className='m-0 text-[14px] font-medium leading-4 text-[#888888]'>
          {role.label}
          {role.count ? ` (${role.count})` : ''}
        </p>
        <p className='m-0 mt-2 text-[12px] leading-4 text-[#888888]'>{role.scope}</p>
        <div className='mt-3 grid gap-2'>
          {role.addresses.map((address, index) => (
            <AddressLine key={`${role.id}-${index}`} address={address} />
          ))}
        </div>
      </div>
      <div className='flex shrink-0 flex-col items-start gap-2 sm:items-end'>
        <StatusPill label={addressStatus(role.addresses[0])} tone={addressStatus(role.addresses[0]) === 'Configured' ? 'green' : 'orange'} />
        <span className='text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]'>{role.source}</span>
      </div>
    </div>
  );
}

function AddressLine({ address }: { address: string }) {
  return (
    <span className='inline-flex max-w-full items-center gap-2 text-[16px] font-medium leading-5 text-[#1b1a1a]'>
      <SolanaAddressLink address={address} className='truncate'>
        {address}
      </SolanaAddressLink>
      {address !== 'Not configured' ? <Copy size={16} className='shrink-0 text-[#c4c4c4]' aria-hidden='true' /> : null}
    </span>
  );
}

function StatusPill({ label, tone }: { label: string; tone: 'green' | 'orange' }) {
  return (
    <span
      className={`inline-flex h-8 shrink-0 items-center gap-2 rounded-full px-3 text-[12px] font-medium leading-4 ${
        tone === 'green' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'
      }`}
    >
      <span className={`size-2 rounded-full ${tone === 'green' ? 'bg-emerald-500' : 'bg-amber-500'}`} />
      {label}
    </span>
  );
}
