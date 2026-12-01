import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';

import { transactionStepIsActive, transactionStepStatusLabel, type TransactionOutcome, type TransactionStepState } from './transactionFeedback';

function transactionExplorerUrl(signature: string, rpcUrl: string) {
  const localnet = rpcUrl.includes('localhost') || rpcUrl.includes('127.0.0.1');
  const query = localnet ? `?cluster=custom&customUrl=${encodeURIComponent(rpcUrl)}` : rpcUrl.toLowerCase().includes('mainnet') ? '' : '?cluster=devnet';
  return `https://explorer.solana.com/tx/${encodeURIComponent(signature)}${query}`;
}

export function TransactionStepProgress({ steps, rpcUrl, provider = 'DFNS' }: { steps: TransactionStepState[] | null; rpcUrl: string; provider?: string }) {
  if (!steps?.length) return null;

  const completedCount = steps.filter((step) => step.status === 'confirmed').length;

  return (
    <section className='grid gap-3 rounded-[10px] border border-[#eeeeee] bg-white p-3' aria-live='polite'>
      {steps.length > 1 ? (
        <p className='m-0 text-[12px] font-semibold text-[#555555]'>
          {completedCount} of {steps.length} transactions confirmed
        </p>
      ) : null}

      <ol className='grid gap-2'>
        {steps.map((step, index) => {
          const isActive = transactionStepIsActive(step);
          const isConfirmed = step.status === 'confirmed';
          const isFailed = step.status === 'failed';
          const isUnknown = step.status === 'unknown';
          return (
            <li
              key={`${index}-${step.label}`}
              className={`flex items-start gap-3 rounded-[8px] border px-3 py-2 ${
                isFailed
                  ? 'border-red-200 bg-red-50'
                  : isUnknown
                    ? 'border-amber-200 bg-amber-50'
                    : isActive
                      ? 'border-blue-200 bg-blue-50'
                      : isConfirmed
                        ? 'border-emerald-200 bg-emerald-50'
                        : 'border-[#eeeeee] bg-[#fbfbfb]'
              }`}
            >
              <span
                className={`grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-bold ${
                  isFailed
                    ? 'bg-red-600 text-white'
                    : isActive
                      ? 'bg-blue-600 text-white'
                      : isConfirmed
                        ? 'bg-emerald-600 text-white'
                        : 'bg-[#eeeeee] text-[#555555]'
                }`}
              >
                {isActive ? (
                  <Loader2 size={13} className='motion-safe:animate-spin' aria-hidden='true' />
                ) : isConfirmed ? (
                  <CheckCircle2 size={14} aria-hidden='true' />
                ) : isFailed || isUnknown ? (
                  <AlertCircle size={14} aria-hidden='true' />
                ) : (
                  index + 1
                )}
              </span>
              <span className='min-w-0'>
                <strong className='block text-[12px] font-semibold text-[#111111]'>{step.label}</strong>
                <span
                  className={`mt-0.5 block text-[11px] ${isFailed ? 'text-red-800' : isActive ? 'text-blue-800' : isConfirmed ? 'text-emerald-800' : 'text-[#777777]'}`}
                >
                  {transactionStepStatusLabel(step.status, provider)}
                </span>
                {step.signature ? (
                  <a
                    href={transactionExplorerUrl(step.signature, rpcUrl)}
                    target='_blank'
                    rel='noreferrer'
                    className='mt-1 inline-block text-[12px] font-semibold text-[#555555] underline'
                  >
                    View on Solana Explorer
                  </a>
                ) : null}
                <details className='mt-2 text-[11px] text-[#666666]'>
                  <summary className='w-fit cursor-pointer'>Diagnostics</summary>
                  {step.updatedAt ? (
                    <time dateTime={step.updatedAt} className='mt-2 block'>
                      {step.updatedAt}
                    </time>
                  ) : null}
                  {step.signature ? <span className='mt-1 block break-all font-mono'>{step.signature}</span> : null}
                  {step.status === 'awaiting-approval' ? (
                    <p className='m-0 mt-2 leading-5'>No signature received. Check the pending request and connected session in {provider}.</p>
                  ) : null}
                </details>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function transactionMessageSummary(message: string) {
  const normalized = message.replace(/^(?:send signed curator transaction|Transaction failed):\s*/i, '').trim();
  const anchorMessage = normalized.match(/Error Message:\s*(.+?)(?=\s+Program (?:return|log)\b|$)/i)?.[1]?.trim();
  if (anchorMessage) return anchorMessage.replace(/\s+/g, ' ');
  const withoutLogs = normalized.split(/;\s*\d+\s+log messages?:/i)[0]?.trim() || normalized;
  if (withoutLogs.length <= 220) return withoutLogs;
  return `${withoutLogs.slice(0, 217).trimEnd()}…`;
}

export function TransactionOutcomeMessage({
  inline = false,
  message,
  secondaryMessage,
  outcome = 'notice',
}: {
  inline?: boolean;
  message?: string;
  secondaryMessage?: string | null;
  outcome?: TransactionOutcome;
}) {
  if (!message && !secondaryMessage) return null;

  const messageIsError = outcome === 'failed';
  const confirmed = outcome === 'confirmed';
  const heading = outcome === 'unknown' ? 'Confirmation unknown' : messageIsError ? 'Transaction failed' : confirmed ? 'Transaction confirmed' : null;
  const summary =
    outcome === 'unknown'
      ? 'Check the transaction on Solana before submitting again.'
      : message && messageIsError
        ? transactionMessageSummary(message)
        : message;
  const hasTechnicalDetails = Boolean(message && summary && summary !== message);

  return (
    <div
      className={`${inline ? 'mt-2 basis-full' : 'mt-4'} w-full min-w-0 max-w-full overflow-hidden rounded-[10px] border p-3 text-[12px] ${messageIsError ? 'border-red-200 bg-red-50' : confirmed ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'}`}
      role='status'
    >
      {message ? (
        <div className='flex min-w-0 items-start gap-2'>
          {confirmed ? (
            <CheckCircle2 className='mt-0.5 shrink-0 text-emerald-600' size={14} aria-hidden='true' />
          ) : (
            <AlertCircle className='mt-0.5 shrink-0' size={14} aria-hidden='true' />
          )}
          <div className='min-w-0 flex-1'>
            {heading ? (
              <strong className={`block font-semibold ${messageIsError ? 'text-red-900' : confirmed ? 'text-emerald-900' : 'text-amber-900'}`}>
                {heading}
              </strong>
            ) : null}
            <p
              className={`m-0 mt-0.5 min-w-0 break-words leading-5 [overflow-wrap:anywhere] ${messageIsError ? 'text-red-800' : confirmed ? 'text-emerald-800' : 'text-amber-800'}`}
            >
              {summary}
            </p>
          </div>
        </div>
      ) : null}
      {hasTechnicalDetails ? (
        <details className='mt-2 min-w-0 rounded-[7px] border border-red-200/80 bg-white/70'>
          <summary className='cursor-pointer px-2 py-1.5 text-[11px] font-semibold text-red-800'>Technical details</summary>
          <pre className='m-0 max-h-48 overflow-auto whitespace-pre-wrap break-all border-t border-red-100 px-2 py-2 font-mono text-[10px] leading-4 text-red-900'>
            {message}
          </pre>
        </details>
      ) : null}
      {secondaryMessage ? <p className='m-0 mt-2 min-w-0 break-words [overflow-wrap:anywhere] text-[#777777]'>{secondaryMessage}</p> : null}
    </div>
  );
}
