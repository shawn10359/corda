import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useNavigate } from 'react-router';
import { cn } from '@/lib/utils';
import { useVault } from '@/components/providers/VaultProvider';
import { formatUsdcAmount, formatVTokenAmount, formatVTokenPrice, truncateAddress } from '@/lib/format';
import { NETWORK_FEE_ROW, redemptionFeeRow } from '@/lib/fee-rows';
import { ReviewStep } from '@/components/vault/transaction-flow/ReviewStep';
import { REDEMPTION_ACCEPTANCE_TEXT } from '@/lib/legal-documents';
import { InProgressStep } from '@/components/vault/transaction-flow/InProgressStep';
import { ConfirmedStep } from '@/components/vault/transaction-flow/ConfirmedStep';
import { FailedStep } from '@/components/vault/transaction-flow/FailedStep';
import { useRedemptionFlow, type RedemptionMethod } from '@/components/vault/transaction-flow/useRedemptionFlow';
import { solanaExplorerTransactionUrl } from '@/lib/solana-explorer';
import type { VaultInfo } from '@/lib/types';
import { WALLET_APPROVAL_PROMPT, getDisplayMessageForTransactionError, getDisplayTitleForTransactionError, isUserRejectedError } from '@/lib/transaction-error';

const vTokenIcon = <img src='/icons/vtoken.png' alt='' width={28} height={28} className='shrink-0' />;

type SummaryRow = {
  label: string;
  value: string;
  hasInfo?: boolean;
  info?: string;
  mono?: boolean;
};

function ReviewingStepContent({
  amount,
  usdcEstimate,
  summaryRows,
  flow,
}: { summaryRows: SummaryRow[] } & Pick<RedemptionFlowModalProps, 'amount' | 'usdcEstimate'> & {
    flow: ReturnType<typeof useRedemptionFlow>;
  }) {
  const { stablecoinName } = useVault();
  return (
    <ReviewStep
      title='Review your Redemption'
      amountLabel='Redemption Amount'
      amount={formatVTokenAmount(amount)}
      tokenIcon={vTokenIcon}
      receiveText={`You receive ≈ ${formatUsdcAmount(usdcEstimate)} ${stablecoinName}`}
      amountAsCard
      summaryRows={summaryRows}
      totalLabel='Total estimate receive'
      totalValue={`${formatUsdcAmount(usdcEstimate)} ${stablecoinName}`}
      acceptances={[
        {
          label: (
            <>
              I understand this redemption is subject to the{' '}
              <a href='/terms-of-service' target='_blank' rel='noreferrer' className='text-brand-orange hover:underline'>
                Terms of Service
              </a>
              .
              <br />
              See full{' '}
              <a href='/privacy-policy' target='_blank' rel='noreferrer' className='text-brand-orange hover:underline'>
                Privacy Notice
              </a>
              .
            </>
          ),
          checked: flow.tosAccepted,
          onChange: flow.setTosAccepted,
        },
        {
          label: REDEMPTION_ACCEPTANCE_TEXT,
          checked: flow.redemptionTermsAccepted,
          onChange: flow.setRedemptionTermsAccepted,
        },
      ]}
      confirmLabel='Confirm Redemption'
      onCancel={flow.handleClose}
      onConfirm={flow.handleRedemption}
    />
  );
}

function InProgressStepContent({
  amount,
  vault,
  summaryRows,
  flow,
}: { vault: VaultInfo; summaryRows: SummaryRow[] } & Pick<RedemptionFlowModalProps, 'amount'> & {
    flow: ReturnType<typeof useRedemptionFlow>;
  }) {
  return (
    <InProgressStep
      title='Submitting Redemption Request'
      bannerText={WALLET_APPROVAL_PROMPT}
      bannerIcon='spinner'
      summaryRows={[{ label: 'Redemption Amount', value: `${formatVTokenAmount(amount)} ${vault.vtokenName}` }, ...summaryRows]}
      onClose={flow.handleClose}
    />
  );
}

function ConfirmedStepContent({
  amount,
  usdcEstimate,
  fees,
  method,
  vault,
  txHash,
  requestedAt,
  flow,
}: { vault: VaultInfo; fees: number; txHash: string; requestedAt: string } & Pick<RedemptionFlowModalProps, 'amount' | 'usdcEstimate' | 'method'> & {
    flow: ReturnType<typeof useRedemptionFlow>;
  }) {
  const navigate = useNavigate();
  const txShort = txHash ? truncateAddress(txHash) : '';
  const explorerUrl = solanaExplorerTransactionUrl(txHash);

  return (
    <ConfirmedStep
      title='Redemption Request Submitted'
      successHeading='Redemption Request Submitted'
      successBody='Your funds will be sent directly to your wallet once the curator processes your request. No further action is needed from you.'
      walletPillShort={txShort}
      walletPillFull={txHash}
      explorerUrl={explorerUrl}
      primaryRow={{
        label: 'Redemption Amount',
        value: `${formatVTokenAmount(amount)} ${vault.vtokenName}`,
      }}
      detailRows={[
        { label: 'Net Amount to Receive', value: `${formatUsdcAmount(usdcEstimate)} ${vault.stablecoinName}` },
        redemptionFeeRow(fees, { exitFeePercent: vault.exitFeePercent, stablecoinName: vault.stablecoinName, settled: false }),
        NETWORK_FEE_ROW,
        { label: 'Redemption Mode', value: 'NAV-based redemption' },
        { label: `${vault.vtokenName} price`, value: `$${formatVTokenPrice(vault.vtokenPrice)} per ${vault.vtokenName}` },
        { label: 'Expected Settlement', value: method === 'instant' ? 'Instant' : '1-3 business days' },
        { label: 'Requested on', value: requestedAt },
      ]}
      secondaryAction={{
        label: 'Go to Portfolio',
        onClick: () => {
          flow.handleClose();
          navigate('/portfolio');
        },
      }}
      primaryAction={{ label: 'Done', onClick: flow.handleClose }}
      trackLink={explorerUrl ? { label: 'Track Redemption', href: explorerUrl } : undefined}
    />
  );
}

export interface RedemptionFlowModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  amount: number;
  method: RedemptionMethod;
  usdcEstimate: number;
  fees: number;
  walletAddress: string;
  onComplete: () => void;
}

export function RedemptionFlowModal({ open, onOpenChange, amount, method, usdcEstimate, fees, walletAddress, onComplete }: RedemptionFlowModalProps) {
  const vault = useVault();
  const flow = useRedemptionFlow({
    open,
    request: { amount, method, usdcEstimate, fees, walletAddress },
    onOpenChange,
    onComplete,
  });
  // Once confirmed, every screen shows what was signed, not the form's
  // current values: the investor can edit the form after closing the modal
  // mid-request.
  const request = flow.request;

  const summaryRows: SummaryRow[] = [
    redemptionFeeRow(request.fees, { exitFeePercent: vault.exitFeePercent, stablecoinName: vault.stablecoinName, settled: false }),
    NETWORK_FEE_ROW,
    {
      label: `${vault.vtokenName} price`,
      value: `${formatVTokenPrice(vault.vtokenPrice)} ${vault.stablecoinName}`,
    },
    {
      label: 'Redemption Mode',
      value: vault.redemptionMode,
      hasInfo: true,
    },
    { label: 'Settlement Time', value: vault.settlementTime },
    { label: 'Destination Wallet', value: request.walletAddress, mono: true },
  ];

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => (next ? onOpenChange(true) : flow.handleClose())}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className='fixed inset-0 bg-black/40 backdrop-blur-sm z-50 animate-corda-overlay-fade' />
        <div className='fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none'>
          <DialogPrimitive.Content
            className={cn(
              'bg-white dark:bg-surface-primary-panel rounded-xl shadow-modal p-0 w-full animate-corda-overlay-fade',
              'focus:outline-none max-h-[90vh] overflow-y-auto pointer-events-auto',
              'max-w-[460px]'
            )}
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            {(() => {
              switch (flow.step.type) {
                case 'review':
                  return <ReviewingStepContent amount={request.amount} usdcEstimate={request.usdcEstimate} summaryRows={summaryRows} flow={flow} />;
                case 'submitting':
                  return <InProgressStepContent amount={request.amount} vault={vault} summaryRows={summaryRows} flow={flow} />;
                case 'submitted':
                  return (
                    <ConfirmedStepContent
                      amount={request.amount}
                      usdcEstimate={request.usdcEstimate}
                      fees={request.fees}
                      method={request.method}
                      vault={vault}
                      txHash={flow.step.result.txHash}
                      requestedAt={flow.step.result.requestedAt}
                      flow={flow}
                    />
                  );
                case 'failed':
                  return (
                    <FailedStep
                      title='Transaction Failed'
                      outcome={isUserRejectedError(flow.step.error) ? 'cancelled' : 'failed'}
                      failureHeading={getDisplayTitleForTransactionError(flow.step.error)}
                      message={getDisplayMessageForTransactionError(flow.step.error, 'redemption')}
                      retryVariant='split-dark'
                      onCancel={flow.handleClose}
                      onRetry={flow.handleRedemption}
                    />
                  );
              }
            })()}
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
