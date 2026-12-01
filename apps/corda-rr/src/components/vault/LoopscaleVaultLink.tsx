import { useId, useState, type ReactNode } from 'react';
import { Activity, ArrowUpRight, BadgeCheck, Clock, Plus, ShieldAlert } from 'lucide-react';
import { useOptionalWallet } from '@/components/providers/WalletProvider';
import { LeaveSiteDialog, LeaveSiteDisclosure, PartnerLogo } from '@/components/ui/LeaveSiteDialog';
import { KYC_MOCK } from '@/lib/kyc';
import { loopscaleVaultUrl } from '@/lib/loopscale';
import { LOOPSCALE } from '@/lib/partners';
import { cn } from '@/lib/utils';

/* ══════════════════════════════════════════════════════════════
   LoopscaleVaultLink (PROT-3682)
   ------------------------------------------------------------
   A card under the Deposit / Redeem box that introduces the leveraged
   EPIC vault on Loopscale and links to it behind a leave-site notice:
   a Loopscale-branded header, three steps showing how the vault
   holds more EPIC than you deposit, the withdrawal and access terms,
   and a button into Loopscale. There is no Corda view of Loopscale
   positions at public launch, only this way to get there.

   Shown only when the link is switched on and the investor is on
   the vault whitelist: Loopscale refuses deposits from any other
   wallet, so the link would be a dead end for them.

   Copy says "vault", never "loop" or "one-click": the vault is a
   static, curator-managed position (Marketing x Product, 17 Oct).

   TODO(PROT-3682): placeholder copy. Final text needs legal sign-off
   before the link is switched on in any real environment.
   ══════════════════════════════════════════════════════════════ */

export interface LoopscaleVaultLinkProps {
  /** vToken display name, e.g. "EPIC". */
  vtokenName: string;
  className?: string;
}

export function LoopscaleVaultLink({ vtokenName, className }: LoopscaleVaultLinkProps) {
  const wallet = useOptionalWallet();
  const [open, setOpen] = useState(false);
  const titleId = useId();
  // Same whitelist check as the EntryGate and the Multiliquid link.
  const eligible = KYC_MOCK || (wallet?.kycApproved ?? false);
  const vaultUrl = eligible ? loopscaleVaultUrl() : null;
  if (!vaultUrl) return null;

  return (
    <section
      aria-labelledby={titleId}
      className={cn('rounded-xl overflow-hidden bg-white border border-border-med dark:bg-surface-base dark:border-lines-base', className)}
    >
      {/* Branded header: Loopscale's blue, with its mark as a watermark. */}
      <div
        className='relative p-5 text-white overflow-hidden'
        style={{ background: `linear-gradient(135deg, ${LOOPSCALE.brand} 0%, #123A78 55%, #0B1A36 100%)` }}
      >
        <img src='/logos/loopscale-mark.svg' alt='' aria-hidden='true' className='absolute -right-6 -bottom-8 w-44 opacity-[0.12] pointer-events-none' />
        <div className='relative flex items-center gap-3'>
          <PartnerLogo partner={LOOPSCALE} className='ring-white/25 dark:ring-white/25' />
          <div className='min-w-0 flex-1'>
            <h3 id={titleId} className='font-display font-medium text-label-lg leading-tight'>
              Leveraged {vtokenName} vault
            </h3>
            <p className='font-display text-body-sm text-white/70'>Curated by {LOOPSCALE.name}</p>
          </div>
          <span className='shrink-0 rounded-round bg-white/10 ring-1 ring-inset ring-white/20 px-2 py-0.5 font-display text-body-sm text-white/85'>
            Third-party
          </span>
        </div>
        <p className='relative mt-3 font-display text-body-sm text-white/80'>Hold more {vtokenName} than you deposit. Gains and losses are both magnified.</p>
      </div>

      <div className='p-5 flex flex-col gap-5'>
        {/* How the vault works, as a three-step stepper on one line. */}
        <div className='flex flex-col gap-3'>
          <p className='font-display text-xs font-medium uppercase tracking-[0.08em] text-text-tertiary'>How the vault works</p>
          <ol className='relative grid grid-cols-3' aria-label='How the vault works'>
            {/* The line the steps sit on, from the first node's centre to the last's. */}
            <span aria-hidden='true' className='absolute top-5 left-[16.67%] right-[16.67%] h-px bg-border-med dark:bg-lines-base' />
            <span
              aria-hidden='true'
              className='absolute top-5 left-[16.67%] right-[16.67%] h-px opacity-70'
              style={{ background: `linear-gradient(90deg, transparent, ${LOOPSCALE.brand})` }}
            />
            <Step n={1} icon='/icons/vault-icon.svg' label={`You deposit ${vtokenName}`} />
            <Step n={2} icon='/icons/usdc-token.svg' label='Vault borrows USDC' />
            <Step n={3} icon='/icons/vault-icon.svg' label={`It holds more ${vtokenName}`} boosted />
          </ol>
        </div>

        <dl className='flex flex-col divide-y divide-border-med dark:divide-lines-base border-y border-border-med dark:border-lines-base font-display text-body-sm'>
          <Fact label='Strategy'>Fixed leverage, run by {LOOPSCALE.name}</Fact>
          <Fact label='Withdrawals'>Queued until the T+2 redemption settles</Fact>
          <Fact label='Access'>
            <span className='inline-flex items-center gap-1.5'>
              <BadgeCheck className='w-4 h-4 text-status-success' aria-hidden='true' />
              Your wallet is whitelisted
            </span>
          </Fact>
        </dl>

        <button
          type='button'
          onClick={() => setOpen(true)}
          className='group h-12 w-full rounded-lg font-display font-medium text-label-md text-white shadow-elevated hover:brightness-110 transition-all inline-flex items-center justify-center gap-2'
          style={{ backgroundColor: LOOPSCALE.brand }}
        >
          Open the {vtokenName} vault on Loopscale
          <ArrowUpRight className='w-4 h-4 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5' aria-hidden='true' />
        </button>
      </div>

      <LeaveSiteDialog
        open={open}
        onOpenChange={setOpen}
        href={vaultUrl}
        partner={LOOPSCALE}
        description={`You'll deposit ${vtokenName} on Loopscale's site, in a vault Loopscale runs as curator. Loopscale's own terms and fees apply.`}
      >
        <LeaveSiteDisclosure icon={ShieldAlert}>R3 and Corda don't run the Loopscale vault and aren't a party to your deposit.</LeaveSiteDisclosure>
        <LeaveSiteDisclosure icon={Activity}>
          The vault borrows USDC against {vtokenName} to hold a leveraged position, so losses are magnified as well as returns.
        </LeaveSiteDisclosure>
        <LeaveSiteDisclosure icon={Clock}>Withdrawals are queued and paid once the vault's {vtokenName} redemption settles, usually T+2.</LeaveSiteDisclosure>
        <LeaveSiteDisclosure icon={BadgeCheck}>Only wallets on Corda's whitelist can deposit.</LeaveSiteDisclosure>
      </LeaveSiteDialog>
    </section>
  );
}

function Step({ n, icon, label, boosted = false }: { n: number; icon: string; label: string; boosted?: boolean }) {
  return (
    <li className='relative flex flex-col items-center gap-2 text-center px-1'>
      <span className='relative w-10 h-10 rounded-full bg-white dark:bg-surface-base ring-1 ring-border-med dark:ring-lines-base inline-flex items-center justify-center shadow-card'>
        <img src={icon} alt='' className='w-6 h-6 rounded-full' />
        {boosted ? (
          <span
            className='absolute -right-1 -bottom-1 w-4 h-4 rounded-full text-white inline-flex items-center justify-center ring-2 ring-white dark:ring-surface-base'
            style={{ backgroundColor: LOOPSCALE.brand }}
            aria-hidden='true'
          >
            <Plus className='w-2.5 h-2.5' strokeWidth={3} />
          </span>
        ) : null}
      </span>
      <span className='flex flex-col gap-0.5'>
        <span className='font-display text-xs font-medium uppercase tracking-[0.08em] text-text-tertiary'>Step {n}</span>
        <span className='font-display text-body-sm text-text-primary leading-snug'>{label}</span>
      </span>
    </li>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className='flex items-center justify-between gap-4 py-2.5'>
      <dt className='text-text-tertiary shrink-0'>{label}</dt>
      <dd className='text-text-primary text-right'>{children}</dd>
    </div>
  );
}
