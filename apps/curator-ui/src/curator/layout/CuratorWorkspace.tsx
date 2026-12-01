import type * as React from 'react';
import { useState } from 'react';
import { Activity, ChevronDown } from 'lucide-react';
import { Link, useMatches, useNavigation } from 'react-router';

import { cn } from '@/lib/utils';
import type { CuratorState, Fund, Session } from '../../app/types';
import CuratorModuleNav from '../components/CuratorModuleNav';
import HeaderAccountButton from '../components/HeaderAccountButton';
import HeaderPrivyWalletButton from '../components/HeaderPrivyWalletButton';
import SolanaAddressLink from '../components/SolanaAddressLink';

interface CuratorWorkspaceProps {
  section: string;
  title: string;
  description: string;
  contentClassName?: string;
  pageAction?: React.ReactNode;
  showPageHeader?: boolean;
  children: React.ReactNode;
}

interface CuratorRouteData {
  curator?: CuratorState;
  fund?: Fund;
  session?: Session;
}

function isCuratorRouteData(data: unknown): data is CuratorRouteData {
  if (!data || typeof data !== 'object') return false;

  const routeData = data as CuratorRouteData;

  return Boolean(routeData.fund);
}

function shortVaultAddress(value?: string) {
  if (!value) return 'Vault address unavailable';
  return value.length > 18 ? `${value.slice(0, 8)}...${value.slice(-8)}` : value;
}

export default function CuratorWorkspace({ title, description, contentClassName, pageAction, showPageHeader = true, children }: CuratorWorkspaceProps) {
  const navigation = useNavigation();
  const matches = useMatches();
  const [vaultMenuOpen, setVaultMenuOpen] = useState(false);
  const curatorData = [...matches]
    .reverse()
    .map((match) => match.data)
    .find(isCuratorRouteData);
  const currentFund = curatorData?.fund;
  const currentCurator = curatorData?.curator;
  const vaultName =
    currentFund?.name ??
    (currentCurator?.contract.vaultConfig?.vaultId
      ? `Vault ${currentCurator.contract.vaultConfig.vaultId}`
      : currentCurator?.contract.vaultId
        ? `Vault ${currentCurator.contract.vaultId}`
        : 'Configured vault');
  const vaultDetail = currentCurator?.vaultStatus ?? currentCurator?.contract.vaultAccountStatus ?? 'Vault status unavailable';
  const vaultPda = currentCurator?.contract.vaultPda;
  const vaultInitial = (vaultName.trim()[0] || 'c').toLowerCase();
  const vaultAccent = currentCurator?.contract.vaultConfig?.emergencyStop ? '#e50b0b' : '#ff6037';

  return (
    <div className='min-h-screen bg-[#eeeeee] text-[#111111]'>
      <div className='min-h-screen w-full overflow-hidden bg-[#eeeeee]'>
        <header className='bg-[#171717] text-white'>
          <div className='flex min-h-[52px] flex-col gap-3 px-4 py-4 sm:px-5 md:px-10 xl:flex-row xl:items-center xl:justify-between'>
            <Link to='/curator' className='flex shrink-0 items-center text-white'>
              <img src='/corda-logo.svg' alt='Corda' width={69} height={16} className='brightness-0 invert' />
            </Link>

            <div className='flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto sm:gap-3 xl:justify-end'>
              {navigation.state !== 'idle' && (
                <span className='inline-flex h-8 items-center gap-1 rounded-[12px] border border-blue-400/30 bg-blue-400/10 px-2 text-[11px] font-black text-blue-100'>
                  <Activity size={14} aria-hidden='true' />
                  Syncing
                </span>
              )}
              <HeaderPrivyWalletButton session={curatorData?.session} />
              <HeaderAccountButton />
            </div>
          </div>

          <div className='flex min-h-[56px] flex-col border-y border-[#333333] bg-[#1b1a1a] lg:flex-row lg:items-stretch'>
            <div className='relative flex min-h-[56px] shrink-0 items-center justify-between gap-3 border-b border-[#333333] px-4 sm:px-5 lg:w-[320px] lg:border-b-0 lg:border-r lg:px-10 lg:pr-6'>
              <button type='button' onClick={() => setVaultMenuOpen((open) => !open)} className='flex min-w-0 items-center gap-3 text-left'>
                <span className='grid size-5 place-items-center rounded-[4px] text-[10px] font-black text-white' style={{ backgroundColor: vaultAccent }}>
                  {vaultInitial}
                </span>
                <span className='truncate text-[14px] font-semibold text-white'>{vaultName}</span>
              </button>
              <button
                type='button'
                onClick={() => setVaultMenuOpen((open) => !open)}
                className='grid size-6 place-items-center rounded-[8px] bg-[#333333] text-zinc-400'
                aria-label='Switch vault'
              >
                <ChevronDown size={16} aria-hidden='true' />
              </button>

              {vaultMenuOpen && (
                <div className='absolute left-4 top-[66px] z-40 grid w-[min(calc(100vw-32px),320px)] gap-1 rounded-[8px] border border-[#404040] bg-[#272626] p-2 shadow-[0_18px_42px_rgba(0,0,0,0.28)] sm:left-5 lg:left-10 lg:w-[360px]'>
                  <button
                    type='button'
                    onClick={() => setVaultMenuOpen(false)}
                    className='flex min-h-16 items-center gap-4 rounded-[8px] p-2 text-left hover:bg-white/5'
                  >
                    <span
                      className='grid size-8 shrink-0 place-items-center overflow-hidden rounded-[5px] text-[13px] font-black text-white'
                      style={{ backgroundColor: vaultAccent }}
                    >
                      {vaultInitial}
                    </span>
                    <span className='min-w-0'>
                      <strong className='block truncate text-[14px] font-semibold leading-4 text-white'>{vaultName}</strong>
                      <span className='mt-1 block truncate text-[12px] leading-4 text-[#c4c4c4]'>{vaultDetail}</span>
                      <SolanaAddressLink address={vaultPda} className='mt-1 block truncate font-mono text-[11px] leading-4 text-[#777777]'>
                        {shortVaultAddress(vaultPda)}
                      </SolanaAddressLink>
                    </span>
                  </button>
                </div>
              )}
            </div>
            <CuratorModuleNav variant='top' />
          </div>
        </header>

        <div className='min-h-[calc(100vh-108px)]'>
          <main className='min-w-0 bg-[#eeeeee]'>
            {showPageHeader && (
              <div className='px-5 pb-8 pt-10 md:px-10 md:pb-9 md:pt-11'>
                <div className='flex flex-col gap-4 md:flex-row md:items-start md:justify-between'>
                  <div>
                    <h1 className='m-0 text-[34px] font-semibold leading-none text-[#1b1b1b] md:text-[40px]'>{title}</h1>
                    <p className='m-0 mt-3 max-w-3xl text-base leading-6 text-[#898989]'>{description}</p>
                  </div>
                  {pageAction}
                </div>
              </div>
            )}
            <div className={cn(showPageHeader ? 'px-4 pb-12 sm:px-5 md:px-10' : 'px-4 pb-12 pt-5 sm:px-5 md:px-10 md:pt-8', contentClassName)}>{children}</div>
          </main>
        </div>
      </div>
    </div>
  );
}
