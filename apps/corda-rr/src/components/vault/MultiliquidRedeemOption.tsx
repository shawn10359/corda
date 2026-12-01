import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowUpRight, Clock, Droplets, ShieldAlert, TrendingDown } from 'lucide-react';
import { LeaveSiteDialog, LeaveSiteDisclosure } from '@/components/ui/LeaveSiteDialog';
import { cn } from '@/lib/utils';
import { formatUsdcAmount } from '@/lib/format';
import { getNavCutoffInfo } from '@/lib/cutoff';
import { MULTILIQUID } from '@/lib/partners';

/* ══════════════════════════════════════════════════════════════
   Redeem routes (PROT-3664)
   ------------------------------------------------------------
   When the Multiliquid link is on, the Redeem box offers two routes
   as a pair of selectable tiles above the submit button:

   - Standard (the default): T+2 at NAV less the redemption fee,
     through the Corda app's own redemption flow.
   - Multiliquid: an instant swap to USDC at a discount to NAV, on
     Multiliquid's site.

   Picking Multiliquid turns the submit button into "Redeem instantly
   via Multiliquid", which opens a leave-site notice; continuing opens
   Multiliquid's swap app in a new tab and leaves the Corda tab on
   the Redeem box. DepositSidebar decides whether the routes show
   (link switched on, investor eligible, redeem mode, vault open).

   When the link is paused (Metalayer paused, or its liquidity ran
   out) the Multiliquid tile stays but can't be picked, so investors
   know the route exists and that the standard route still works.

   TODO(PROT-3688): placeholder copy. Final text comes from Mike and
   Arun, with legal sign-off (Kate / Ursula), before the link is
   switched on in any real environment.
   ══════════════════════════════════════════════════════════════ */

export type RedeemRoute = 'standard' | 'multiliquid';

export interface RedeemRoutePickerProps {
  value: RedeemRoute;
  onChange: (route: RedeemRoute) => void;
  /** Standard redemption fee, formatted, e.g. "0.40". */
  fee: string;
  /** USDC the standard route would pay for the amount entered, after fees.
   *  0 or omitted when no amount is entered. */
  standardReceiveUsdc?: number;
  /** Multiliquid can't be picked, from `multiliquidPaused()`. */
  paused?: boolean;
  className?: string;
}

export function RedeemRoutePicker({ value, onChange, fee, standardReceiveUsdc = 0, paused = false, className }: RedeemRoutePickerProps) {
  const hasAmount = standardReceiveUsdc > 0;
  const refs = useRef<Record<RedeemRoute, HTMLButtonElement | null>>({ standard: null, multiliquid: null });

  // Arrow keys move between the two routes, as in a native radio group.
  const onKeyDown = (event: KeyboardEvent) => {
    if (paused || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const next: RedeemRoute = value === 'standard' ? 'multiliquid' : 'standard';
    onChange(next);
    refs.current[next]?.focus();
  };

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <p id='redeem-route-label' className='font-display font-medium text-label-sm text-text-secondary'>
        How do you want to be paid?
      </p>
      <div role='radiogroup' aria-labelledby='redeem-route-label' className='grid grid-cols-2 gap-2' onKeyDown={onKeyDown}>
        <RouteTile
          buttonRef={(el) => {
            refs.current.standard = el;
          }}
          selected={value === 'standard'}
          onSelect={() => onChange('standard')}
          badge={
            <span className='w-5 h-5 rounded-md bg-surface-sublabel inline-flex items-center justify-center text-text-secondary'>
              <Clock className='w-3 h-3' aria-hidden='true' />
            </span>
          }
          name='Standard'
          headline='T+2'
          lines={[`NAV less ${fee}%`, hasAmount ? `≈ ${formatUsdcAmount(standardReceiveUsdc)} USDC` : 'In the Corda app']}
        />
        <RouteTile
          buttonRef={(el) => {
            refs.current.multiliquid = el;
          }}
          selected={value === 'multiliquid'}
          onSelect={() => onChange('multiliquid')}
          disabled={paused}
          badge={<img src={MULTILIQUID.logo} alt='' width={20} height={20} className='w-5 h-5 rounded-md' />}
          name={MULTILIQUID.name}
          headline={paused ? 'Paused' : 'Instant'}
          lines={paused ? ['Back soon', "Standard isn't affected"] : ['Discount to NAV', 'Quoted on Multiliquid']}
        />
      </div>
    </div>
  );
}

interface RouteTileProps {
  buttonRef: (el: HTMLButtonElement | null) => void;
  selected: boolean;
  onSelect: () => void;
  disabled?: boolean;
  badge: ReactNode;
  name: string;
  headline: string;
  lines: string[];
}

function RouteTile({ buttonRef, selected, onSelect, disabled = false, badge, name, headline, lines }: RouteTileProps) {
  return (
    <button
      ref={buttonRef}
      type='button'
      role='radio'
      aria-checked={selected}
      aria-label={`${name}: ${headline}, ${lines.join(', ')}`}
      tabIndex={selected ? 0 : -1}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        'relative rounded-xl border p-3 text-left flex flex-col gap-2 transition-colors',
        'focus-visible:outline-2 focus-visible:outline-brand-orange focus-visible:outline-offset-2',
        selected
          ? 'border-brand-orange bg-brand-orange/5 ring-1 ring-inset ring-brand-orange'
          : 'border-border-med dark:border-lines-base hover:border-text-tertiary dark:hover:border-text-tertiary',
        disabled && 'opacity-60 cursor-not-allowed hover:border-border-med dark:hover:border-lines-base'
      )}
    >
      <span className='flex items-center justify-between gap-2'>
        <span className='inline-flex items-center gap-1.5 min-w-0 font-display font-medium text-label-sm text-text-primary'>
          {badge}
          <span className='truncate'>{name}</span>
        </span>
        <RadioDot selected={selected} />
      </span>
      <span className='font-display text-heading-sm text-text-primary'>{headline}</span>
      <span className='flex flex-col gap-0.5'>
        {lines.map((line) => (
          <span key={line} className='font-display text-body-sm text-text-secondary tabular-nums'>
            {line}
          </span>
        ))}
      </span>
    </button>
  );
}

function RadioDot({ selected }: { selected: boolean }) {
  return (
    <span
      aria-hidden='true'
      className={cn(
        'w-4 h-4 shrink-0 rounded-full border-2 inline-flex items-center justify-center transition-colors',
        selected ? 'border-brand-orange' : 'border-text-tertiary'
      )}
    >
      {selected ? <span className='w-2 h-2 rounded-full bg-brand-orange' /> : null}
    </span>
  );
}

/** The submit button when the Multiliquid route is picked. */
export function MultiliquidRedeemButton({ onClick }: { onClick: () => void }) {
  return (
    <div className='flex flex-col gap-2'>
      <button
        type='button'
        onClick={onClick}
        className='group h-12 w-full rounded-md font-display font-medium text-label-md text-white inline-flex items-center justify-center gap-2 ring-1 ring-inset ring-white/10 hover:brightness-125 transition-[filter]'
        style={{ background: `linear-gradient(180deg, #1C1A4A 0%, ${MULTILIQUID.brand} 100%)` }}
      >
        <img src={MULTILIQUID.logo} alt='' width={20} height={20} className='w-5 h-5 rounded-md' />
        Redeem instantly via Multiliquid
        <ArrowUpRight
          className='w-4 h-4 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5'
          style={{ color: MULTILIQUID.accent }}
          aria-hidden='true'
        />
      </button>
      <p className='font-display text-body-sm text-text-secondary text-center'>Opens Multiliquid in a new tab. You'll enter the amount there.</p>
    </div>
  );
}

export interface MultiliquidNoticeProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Validated https URL from `multiliquidSwapUrl()`. */
  swapUrl: string;
  /** vToken display name, e.g. "EPIC". */
  vtokenName: string;
  /** Standard redemption fee, formatted, e.g. "0.40". */
  fee: string;
  /** Fixed clock for the cut-off line (stories, tests). Defaults to now. */
  now?: Date;
}

/** The leave-site notice for Multiliquid. */
export function MultiliquidNotice({ open, onOpenChange, swapUrl, vtokenName, fee, now }: MultiliquidNoticeProps) {
  return (
    <LeaveSiteDialog
      open={open}
      onOpenChange={onOpenChange}
      href={swapUrl}
      partner={MULTILIQUID}
      description={`You'll swap your ${vtokenName} for USDC on Multiliquid's site. Multiliquid's own terms and fees apply.`}
    >
      <LeaveSiteDisclosure icon={ShieldAlert}>R3 and Corda are not the counterparty to your swap.</LeaveSiteDisclosure>
      <LeaveSiteDisclosure icon={TrendingDown}>
        Instant swaps are priced at a discount to NAV, and the discount isn't guaranteed. Standard redemption settles in T+2 at NAV less the {fee}% redemption
        fee.
      </LeaveSiteDisclosure>
      <LeaveSiteDisclosure icon={Droplets}>Instant liquidity is limited. Larger swaps may be filled at end of day instead.</LeaveSiteDisclosure>
      <CutoffNote now={now} />
    </LeaveSiteDialog>
  );
}

/** Reads the clock, so it renders only inside the open dialog — never
 *  during SSR, where the server's zone and time would leak into the copy. */
function CutoffNote({ now }: { now?: Date }) {
  // Multiliquid's end-of-day liquidity keeps the daily schedule in every deployment.
  const { isPastCutoff, cutoffLabel } = getNavCutoffInfo(now, undefined, undefined, null);
  return (
    <LeaveSiteDisclosure icon={Clock}>
      {isPastCutoff
        ? `Today's ${cutoffLabel} cut-off has passed, so end-of-day liquidity settles the next business day.`
        : `Swaps in before the ${cutoffLabel} cut-off on a business day get end-of-day liquidity. Later swaps settle the next business day.`}
    </LeaveSiteDisclosure>
  );
}
