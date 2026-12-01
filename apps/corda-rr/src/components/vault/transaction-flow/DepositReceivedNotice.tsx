import { EARLY_CLOSE_CUTOFF_HOUR_ET, EARLY_CLOSE_DATES_ET, STANDARD_CUTOFF_HOUR_ET, etParts, formatEtHour } from '@/lib/navSchedule';
import { cutoffIntervalMinutes } from '@/lib/cutoff';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "27 Nov, 24 Dec": this ET year's early-close days, from the shared schedule. */
export function earlyCloseDaysLabel(now: Date): string {
  const year = String(etParts(now).year);
  return EARLY_CLOSE_DATES_ET.filter((d) => d.startsWith(year))
    .map((d) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`)
    .join(', ');
}

export interface DepositReceivedNoticeProps {
  stablecoinName: string;
  vtokenName: string;
  now?: Date;
  /** Minutes between cut-offs, or null for the daily schedule. Defaults to the deployment's. */
  intervalMinutes?: number | null;
}

/** What happens after a signed deposit (Product wording, PROT-4057). */
export function DepositReceivedNotice({ stablecoinName, vtokenName, now = new Date(), intervalMinutes = cutoffIntervalMinutes() }: DepositReceivedNoticeProps) {
  if (intervalMinutes !== null) {
    return (
      <div className='flex flex-col gap-2 text-left'>
        <p>
          Your {stablecoinName} has been sent to the vault. Cut-offs run every {intervalMinutes} minutes, so this deposit joins the batch at the next one and{' '}
          {vtokenName} arrives once that batch settles.
        </p>
        <p>
          Until then, your deposit shows as <em>Awaiting {vtokenName}</em>.
        </p>
      </div>
    );
  }
  const cutoff = formatEtHour(STANDARD_CUTOFF_HOUR_ET);
  const earlyCutoff = formatEtHour(EARLY_CLOSE_CUTOFF_HOUR_ET);
  return (
    <div className='flex flex-col gap-2 text-left'>
      <p>
        Your {stablecoinName} has been sent to the vault. {vtokenName} arrives T+1:
      </p>
      <ul className='list-disc pl-5 flex flex-col gap-1'>
        <li>
          <strong>Before {cutoff} on a business day:</strong> priced at that day&apos;s close, {vtokenName} arrives the next business day.
        </li>
        <li>
          <strong>Later, at weekends or on US market holidays:</strong> priced at the next business day&apos;s close, {vtokenName} arrives the business day
          after.
        </li>
      </ul>
      <p>
        Until then, your deposit shows as <em>Awaiting {vtokenName}</em>.
      </p>
      <p className='text-label-sm italic'>
        Early close ({earlyCloseDaysLabel(now)}): {earlyCutoff} cut-off. Large subscriptions may take up to T+3. See the offering documents.
      </p>
    </div>
  );
}
