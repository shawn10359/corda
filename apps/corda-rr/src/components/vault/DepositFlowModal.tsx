import { Fragment } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { cn } from '@/lib/utils';
import { useVault } from '@/components/providers/VaultProvider';
import { useInvestorProfile } from '@/components/providers/InvestorProfileProvider';
import { formatUsdcAmount, formatVTokenAmount, formatVTokenPrice, truncateAddress } from '@/lib/format';
import { NETWORK_FEE_ROW, depositFeeRow, estimateFee } from '@/lib/fee-rows';
import { ReviewStep } from '@/components/vault/transaction-flow/ReviewStep';
import { InProgressStep } from '@/components/vault/transaction-flow/InProgressStep';
import { ConfirmedStep } from '@/components/vault/transaction-flow/ConfirmedStep';
import { DepositReceivedNotice } from '@/components/vault/transaction-flow/DepositReceivedNotice';
import { FailedStep } from '@/components/vault/transaction-flow/FailedStep';
import { useDepositFlow, type DepositModalStep } from '@/components/vault/transaction-flow/useDepositFlow';
import { useSignatory } from '@/components/vault/transaction-flow/useSignatory';
import { SignatureField } from '@/components/vault/transaction-flow/SignatureField';
import { solanaExplorerTransactionUrl } from '@/lib/solana-explorer';
import { getNavCutoffInfo } from '@/lib/cutoff';
import { VaultInfo } from '@/lib/types';
import type { KycSubjectType } from '@/lib/kyc';
import { DepositLegalDocumentKey, LEGAL_DOCUMENTS, REQUIRED_DOCUMENTS } from '@/lib/legal-documents';
import { WALLET_APPROVAL_PROMPT, getDisplayMessageForTransactionError, getDisplayTitleForTransactionError, isUserRejectedError } from '@/lib/transaction-error';

/** One offering document named inside the acknowledgement sentence.
 *  `stopPropagation` stops a click on the link from toggling the checkbox
 *  whose label wraps it. */
function DocumentLink({ documentKey }: { documentKey: DepositLegalDocumentKey }) {
  const document = LEGAL_DOCUMENTS[documentKey];
  return (
    <a href={document.href} target='_blank' rel='noreferrer' className='text-brand-orange hover:underline' onClick={(e) => e.stopPropagation()}>
      {document.title}
    </a>
  );
}

function ReviewingStepContent({
  isRedeemable,
  vault,
  amount,
  estimatedVTokens,
  priority,
  walletAddress,
  flow,
  subject,
}: { vault: VaultInfo } & Pick<DepositFlowModalProps, 'isRedeemable' | 'amount' | 'priority' | 'walletAddress' | 'estimatedVTokens'> & {
    flow: ReturnType<typeof useDepositFlow>;
    subject: KycSubjectType | null;
  }) {
  const redeemable = isRedeemable ?? vault.isRedeemable;

  // NAV cut-off + next-day-NAV rollover messaging for the subscription
  // flow. Hardcoded schedule (@/lib/navSchedule, no backend signal yet);
  // recomputed each render so it reflects the wall clock.
  const navCutoff = getNavCutoffInfo(new Date(), undefined, vault.vtokenName);

  const reviewSummaryRows = [
    depositFeeRow(estimateFee(amount, vault.feePercent)),
    NETWORK_FEE_ROW,
    {
      label: 'Estimated price',
      value: `$${formatVTokenPrice(vault.vtokenPrice)} USD`,
    },
    {
      label: 'Price date',
      value: navCutoff.navDateLabel,
    },
    {
      label: 'Transaction Priority',
      value: 'Normal',
    },
    { label: 'Destination Wallet', value: walletAddress, mono: true },
  ];
  return (
    <ReviewStep
      title='Review Your Deposit'
      amountLabel='Deposit Amount'
      amount={formatUsdcAmount(amount)}
      unit={vault.stablecoinName}
      amountAsCard
      vaultName={vault.name}
      balanceText={`Bal: ${formatUsdcAmount(amount)} ${vault.stablecoinName}`}
      summaryRows={reviewSummaryRows}
      totalLabel='Total estimate receive'
      totalValue={`${formatVTokenAmount(estimatedVTokens)} ${vault.vtokenName}`}
      acceptances={[
        {
          label: (
            <>
              I have read and accept the{' '}
              {REQUIRED_DOCUMENTS.map((key, index) => (
                <Fragment key={key}>
                  {index > 0 && (index === REQUIRED_DOCUMENTS.length - 1 ? ' and ' : ', ')}
                  <DocumentLink documentKey={key} />
                </Fragment>
              ))}
              .
            </>
          ),
          checked: flow.tosAccepted,
          onChange: (accepted) => REQUIRED_DOCUMENTS.forEach((key) => flow.setDocumentAccepted(key, accepted)),
        },
      ]}
      infoBanner={{
        variant: navCutoff.isPastCutoff ? 'warning' : 'info',
        title: navCutoff.title,
        subtitle: navCutoff.subtitle,
      }}
      warningBanner={
        redeemable
          ? undefined
          : {
              variant: 'warning',
              title: `Funds are not redeemable until ${vault.lockDate}`,
              subtitle: 'All deposits locked during invite-only phase.',
            }
      }
      confirmLabel='Confirm Deposit'
      signature={
        <SignatureField
          value={flow.typedName}
          onChange={flow.setTypedName}
          signatory={flow.signatory ?? null}
          subject={subject}
          entity={{
            investorName: flow.investorName,
            onInvestorNameChange: flow.setInvestorName,
            signatoryTitle: flow.signatoryTitle,
            onSignatoryTitleChange: flow.setSignatoryTitle,
            authorityConfirmed: flow.authorityConfirmed,
            onAuthorityConfirmedChange: flow.setAuthorityConfirmed,
          }}
        />
      }
      confirmDisabled={!flow.nameAccepted}
      onCancel={flow.handleClose}
      onConfirm={flow.handleDeposit}
    />
  );
}

function InProgressStepContent({
  amount,
  estimatedFees,
  estimatedVTokens,
  vault,
  walletAddress,
  flow,
  stage,
}: { vault: VaultInfo; estimatedFees: number; stage: 'submitting' | 'confirming' } & Pick<
  DepositFlowModalProps,
  'amount' | 'estimatedVTokens' | 'walletAddress'
> & {
    flow: ReturnType<typeof useDepositFlow>;
  }) {
  const inProgressSummaryRows = [
    { label: 'Deposit Amount', value: `${formatUsdcAmount(amount)} ${vault.stablecoinName}` },
    { label: `${vault.vtokenName} Received`, value: formatVTokenAmount(estimatedVTokens) },
    depositFeeRow(estimatedFees),
    NETWORK_FEE_ROW,
    { label: 'Wallet', value: walletAddress, mono: true, copyable: true },
  ];
  return (
    <div className='h-full overflow-y-auto'>
      <InProgressStep
        title='Deposit details'
        showProgressBar
        stage={stage}
        confirmations={flow.confirmations}
        requiredConfirmations={flow.requiredConfirmations}
        bannerText={flow.step.type === 'submitting' ? WALLET_APPROVAL_PROMPT : 'Waiting for network confirmation'}
        summaryRows={inProgressSummaryRows}
        transactionId={
          flow.step.type === 'confirming'
            ? {
                label: 'Transaction ID',
                short: truncateAddress(flow.step.result.txHash),
                explorerUrl: solanaExplorerTransactionUrl(flow.step.result.txHash),
              }
            : undefined
        }
        showNotificationPrefs
        notifications={flow.notifications}
        onNotificationsToggle={flow.toggleNotifications}
        showCopyDetails={flow.step.type === 'confirming'}
        onClose={flow.handleClose}
      />
    </div>
  );
}

function ConfirmedStepContent({
  amount,
  estimatedFees,
  vtokensResult,
  vault,
  walletAddress,
  txHash,
  flow,
}: { txHash: string; vtokensResult: number; vault: VaultInfo; estimatedFees: number } & Pick<DepositFlowModalProps, 'amount' | 'walletAddress'> & {
    flow: ReturnType<typeof useDepositFlow>;
  }) {
  const depositDate = new Date().toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
  const explorerUrl = solanaExplorerTransactionUrl(txHash);

  // NAV cut-off + next-day-NAV rollover messaging for the subscription
  // flow. Hardcoded schedule (@/lib/navSchedule, no backend signal yet);
  // recomputed each render so it reflects the wall clock.
  const navCutoff = getNavCutoffInfo(new Date(), undefined, vault.vtokenName);

  return (
    <div className='h-full overflow-y-auto'>
      <ConfirmedStep
        title='Deposit details'
        successHeading='Deposit received'
        successBody={<DepositReceivedNotice stablecoinName={vault.stablecoinName} vtokenName={vault.vtokenName} />}
        walletPillShort={truncateAddress(txHash)}
        walletPillFull={txHash}
        explorerUrl={explorerUrl}
        primaryRow={{
          label: 'Deposit Amount',
          value: `${formatUsdcAmount(amount)} ${vault.stablecoinName}`,
        }}
        detailRows={[
          {
            label: 'Total estimate receive',
            value: `${formatVTokenAmount(vtokensResult)} ${vault.vtokenName}`,
          },
          {
            label: `${vault.vtokenName} price`,
            value: `${formatVTokenPrice(vault.vtokenPrice)} ${vault.stablecoinName}`,
          },
          {
            label: 'Price date',
            value: navCutoff.navDateLabel,
          },
          {
            label: 'Deposit Address',
            value: walletAddress,
            mono: true,
          },
          depositFeeRow(estimatedFees),
          NETWORK_FEE_ROW,
          { label: 'Deposited on', value: depositDate },
        ]}
        showNotificationPrefs
        notifications={flow.notifications}
        onNotificationsToggle={flow.toggleNotifications}
        secondaryAction={{
          label: 'Go to Portfolio',
          onClick: flow.handleClose,
        }}
        primaryAction={{ label: 'Done', onClick: flow.handleClose }}
        trackLink={explorerUrl ? { label: 'Track Deposit', href: explorerUrl } : undefined}
      />
    </div>
  );
}

export interface DepositFlowModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  amount: number;
  estimatedVTokens: number;
  priority: 'normal';
  walletAddress: string;
  /** When false, the review step shows a "funds are not redeemable" banner. */
  isRedeemable?: boolean;
  onComplete: () => void;
  /** Called when the modal closes mid-flow so the parent can show a toast */
  onMinimize?: (step: DepositModalStep) => void;
  /** When set, the modal reopens at this step (from the toast) */
  resumeStep?: DepositModalStep;
}

export function DepositFlowModal({
  open,
  onOpenChange,
  amount,
  estimatedVTokens,
  priority,
  walletAddress,
  isRedeemable,
  onComplete,
  onMinimize,
  resumeStep,
}: DepositFlowModalProps) {
  const vault = useVault();
  const { profile } = useInvestorProfile();
  const subject = profile?.kycSubjectType ?? null;
  const signatory = useSignatory(subject, open);
  const flow = useDepositFlow({
    amount,
    open,
    onOpenChange,
    onComplete,
    onMinimize,
    resumeStep,
    requiredDocuments: REQUIRED_DOCUMENTS,
    signatory,
  });

  // `vault.feePercent` is `entry_fee_bps / 100`.
  const estimatedFees = estimateFee(amount, vault.feePercent);

  return (
    <DialogPrimitive.Root
      open={open}
      // The X button, Escape and an overlay click close through the flow
      // too, so a closed mid-flow or failed deposit always reaches the
      // parent's toast instead of lingering in the hook.
      onOpenChange={(next) => (next ? onOpenChange(true) : flow.handleClose())}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className='fixed inset-0 bg-black/50 backdrop-blur-sm z-50 animate-corda-overlay-fade' />
        <div className='fixed inset-0 z-50 flex items-stretch justify-end pointer-events-none'>
          <DialogPrimitive.Content
            className={cn(
              'bg-white dark:bg-surface-primary-panel shadow-2xl p-0 w-full max-w-[480px]',
              'h-full flex flex-col overflow-hidden pointer-events-auto',
              'rounded-l-2xl',
              'animate-corda-slide-in-right',
              'focus:outline-none'
            )}
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            {(() => {
              switch (flow.step.type) {
                case 'review':
                  return (
                    <ReviewingStepContent
                      isRedeemable={isRedeemable}
                      vault={vault}
                      amount={amount}
                      estimatedVTokens={estimatedVTokens}
                      priority={priority}
                      walletAddress={walletAddress}
                      flow={flow}
                      subject={subject}
                    />
                  );
                case 'submitting':
                case 'confirming':
                  return (
                    <InProgressStepContent
                      amount={amount}
                      estimatedFees={estimatedFees}
                      estimatedVTokens={estimatedVTokens}
                      vault={vault}
                      walletAddress={walletAddress}
                      flow={flow}
                      stage={flow.step.type}
                    />
                  );
                case 'confirmed':
                  return (
                    <ConfirmedStepContent
                      amount={amount}
                      estimatedFees={estimatedFees}
                      vtokensResult={flow.step.result.vtokens}
                      vault={vault}
                      walletAddress={walletAddress}
                      txHash={flow.step.result.txHash}
                      flow={flow}
                    />
                  );
                case 'failed':
                  return (
                    <div className='h-full overflow-y-auto'>
                      <FailedStep
                        title='Deposit details'
                        outcome={isUserRejectedError(flow.step.error) ? 'cancelled' : 'failed'}
                        failureHeading={getDisplayTitleForTransactionError(flow.step.error)}
                        message={getDisplayMessageForTransactionError(flow.step.error, 'deposit')}
                        retryVariant='solid-dark'
                        onCancel={flow.handleClose}
                        onRetry={flow.handleDeposit}
                      />
                    </div>
                  );
              }
            })()}
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
