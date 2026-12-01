import { cn } from '@/lib/utils';

export type StepState = 'done' | 'active' | 'pending';

export interface StepperStep {
  label: string;
  state: StepState;
  /** Sub-line shown beneath the label, e.g. "Network confirmations: 6/12". */
  meta?: string;
  /** Percent (0-100) of partial fill when `state === "active"`. */
  progress?: number;
}

export interface StepperStripeProps {
  steps: StepperStep[];
  className?: string;
  /** Stripe bar height in px. Figma uses 36. */
  barHeight?: number;
}

export function StepperStripe({ steps, className, barHeight = 36 }: StepperStripeProps) {
  // Columns follow the number of steps so the stripe stays evenly divided
  // whether the caller supplies two steps (Submitted → Completed) or three.
  const gridStyle = {
    gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))`,
  };
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <div className='grid gap-4' style={gridStyle}>
        {steps.map((step, i) => (
          <StripeBar key={i} state={step.state} progress={step.progress} height={barHeight} />
        ))}
      </div>
      <div className='grid gap-4' style={gridStyle}>
        {steps.map((step, i) => (
          <div key={i} className='flex flex-col gap-1'>
            <div className='flex items-center gap-2'>
              <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', step.state === 'pending' ? 'border border-text-tertiary' : 'bg-brand-orange')} />
              <span className={cn('font-display text-label-sm', step.state === 'pending' ? 'text-text-tertiary' : 'text-text-black dark:text-text-primary')}>
                {step.label}
              </span>
            </div>
            {step.meta ? <span className='pl-3.5 font-display text-body-sm text-text-gray dark:text-text-secondary'>{step.meta}</span> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function StripeBar({ state, progress = 100, height }: { state: StepState; progress?: number; height: number }) {
  if (state === 'pending') {
    return <div className='rounded-md bg-stripe-light-gray opacity-80' style={{ height }} aria-hidden='true' />;
  }

  const clamped = Math.min(100, Math.max(0, state === 'done' ? 100 : progress));

  return (
    <div className='relative rounded-md overflow-hidden bg-brand-orange/15' style={{ height }} aria-hidden='true'>
      <div className='absolute inset-y-0 left-0 bg-brand-orange transition-[width] duration-500 ease-out' style={{ width: `${clamped}%` }} />
    </div>
  );
}
