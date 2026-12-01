import { Clock } from 'lucide-react';

/* ══════════════════════════════════════════════════════════════
   KycReviewStartNotice
   ------------------------------------------------------------
   Tells investors on the welcome step when KYC and KYB reviews
   start and the hours applications are reviewed in. The start
   sentence is temporary: once reviews start, delete its <p> and
   keep the hours.
   ══════════════════════════════════════════════════════════════ */

// One string so it can be edited in one place: the ET hours move to
// 02:30–11:00 when US daylight saving starts on 14 Mar 2027, and the
// days may grow to include weekends.
export const KYC_REVIEW_HOURS =
  'We review applications Monday to Friday, 06:30–15:00 UTC (01:30–10:00 ET). Applications sent outside these hours are reviewed on the next working day.';

export function KycReviewStartNotice() {
  return (
    <div role='note' className='flex items-start gap-3 w-full rounded-xl border border-brand-orange bg-brand-orange/10 px-4 py-3 text-left'>
      <Clock aria-hidden className='w-5 h-5 shrink-0 mt-0.5 text-brand-orange' />
      <div className='flex flex-col gap-2 font-display text-label-sm leading-normal text-text-black dark:text-text-primary'>
        <p>We start reviewing KYC and KYB applications on Thursday 19 November. You can apply now.</p>
        <p>{KYC_REVIEW_HOURS}</p>
      </div>
    </div>
  );
}
