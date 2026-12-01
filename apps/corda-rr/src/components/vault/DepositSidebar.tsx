import { useState } from 'react';
import { AlertTriangle, ArrowDown, ExternalLink, Info } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useVault } from '@/components/providers/VaultProvider';
import { useWalletBalances } from '@/components/providers/useWalletBalances';
import { useOptionalWallet } from '@/components/providers/WalletProvider';
import { estimateRedemptionFees } from '@/lib/mock-data';
import { KYC_MOCK } from '@/lib/kyc';
import { multiliquidPaused, multiliquidSwapUrl } from '@/lib/multiliquid';
import { isBelowMinimumRedemption, vtokenPriceInUsdc } from '@/lib/vault-pricing';
import { isApprovalExpiredError, isUserRejectedError } from '@/lib/transaction-error';
import { formatUsdcAmount, formatVTokenAmount, formatVTokenPrice, truncateAddress, formatFeePair, formatNumber } from '@/lib/format';
import { DepositFlowModal } from '@/components/vault/DepositFlowModal';
import { DepositToast, type ToastStatus } from '@/components/vault/DepositToast';
import { RedemptionFlowModal } from '@/components/vault/RedemptionFlowModal';
import { MultiliquidNotice, MultiliquidRedeemButton, RedeemRoutePicker, type RedeemRoute } from '@/components/vault/MultiliquidRedeemOption';
import type { TransactionPriority } from '@/components/ui/PriorityToggle';
import type { RedemptionMethod } from '@/components/vault/transaction-flow/useRedemptionFlow';
import { type DepositModalStep } from '@/components/vault/transaction-flow/useDepositFlow';
import InfoIcon from '@/components/ui/InfoIcon';

export type VaultLifecycleState = 'open' | 'closed' | 'disconnected';

type Mode = 'deposit' | 'redeem';

/** Which of the vault's two tokens a field shows — its label comes from the
 *  mint's metadata, so the icon cannot be picked by comparing the label. */
type TokenKind = 'stablecoin' | 'vtoken';

export function maximumTokenInputValue(balance: number): string {
  const floored = Math.floor(balance * 1_000_000) / 1_000_000;
  return floored.toFixed(6).replace(/\.?0+$/, '');
}

export interface DepositSidebarProps {
  className?: string;
  walletAddress?: string;
  /** Override of vault.isRedeemable — defaults to the static vault value. */
  isRedeemable?: boolean;
  /** Whether deposits are allowed (vault not deposit-paused). Defaults to allowed. */
  isDepositable?: boolean;
  /** Overall vault availability state. */
  vaultState?: VaultLifecycleState;
  /** Called when the "Connect Wallet" CTA is clicked in the disconnected state. */
  onConnectWallet?: () => void;
  /** Initial selected mode. */
  defaultMode?: Mode;
}

export function DepositSidebar({
  className,
  walletAddress,
  isRedeemable,
  isDepositable,
  vaultState = 'open',
  onConnectWallet,
  defaultMode = 'deposit',
}: DepositSidebarProps) {
  const vault = useVault();
  const wallet = useOptionalWallet();
  const redeemable = isRedeemable ?? vault.isRedeemable;
  const depositable = isDepositable ?? true;
  // Explicit prop wins (stories); otherwise the live connected wallet
  // drives the destination-wallet display. Never a hardcoded placeholder.
  const displayAddress = walletAddress ?? (wallet?.publicKey ? truncateAddress(wallet.publicKey) : '');
  const { usdc: stablecoinBalance, vtoken: vtokenBalance } = useWalletBalances();
  const [mode, setMode] = useState<Mode>(defaultMode);
  // Redeem route (PROT-3664): standard unless the investor picks Multiliquid.
  const [route, setRoute] = useState<RedeemRoute>('standard');
  const [multiliquidNoticeOpen, setMultiliquidNoticeOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [redeemMethod] = useState<RedemptionMethod>('instant');
  const priority: TransactionPriority = 'normal';
  const [showDepositFlow, setShowDepositFlow] = useState(false);
  const [showRedemptionFlow, setShowRedemptionFlow] = useState(false);
  const [toastStatus, setToastStatus] = useState<ToastStatus | null>(null);
  const [toastTxHash, setToastTxHash] = useState<string | undefined>();
  const [resumeStep, setResumeStep] = useState<DepositModalStep | undefined>();
  // Bumped to remount the deposit modal, so a new deposit can't inherit a
  // failed attempt's step, acknowledgements or idempotency key.
  const [depositFlowKey, setDepositFlowKey] = useState(0);

  const numericAmount = parseFloat(amount.replace(/,/g, '')) || 0;
  const priceInUsdc = vtokenPriceInUsdc(vault.vtokenPrice, vault.usdcUsdPrice);
  const redemptionFees = estimateRedemptionFees(numericAmount, redeemMethod, {
    exitFeePercent: vault.exitFeePercent,
    vtokenPrice: priceInUsdc ?? 0,
  });
  const estimatedReceive =
    priceInUsdc === null
      ? 0
      : mode === 'deposit'
        ? numericAmount > 0
          ? numericAmount / priceInUsdc
          : 0
        : numericAmount > 0
          ? Math.max(numericAmount * priceInUsdc - (redemptionFees ?? 0), 0)
          : 0;

  const validationError =
    numericAmount > 0 && priceInUsdc === null
      ? `${vault.stablecoinName}/USD price unavailable`
      : mode === 'deposit'
        ? numericAmount > 0 && numericAmount < vault.minDeposit
          ? `Minimum deposit is ${vault.minDeposit} ${vault.stablecoinName}`
          : numericAmount > stablecoinBalance
            ? 'Insufficient balance'
            : null
        : numericAmount > 0 && vault.vtokenPrice !== null && isBelowMinimumRedemption(numericAmount, vault.vtokenPrice, vault.minDeposit)
          ? `Minimum redemption is ${formatNumber(vault.minDeposit, 0)} USD`
          : numericAmount > vtokenBalance
            ? `Insufficient ${vault.vtokenName} balance`
            : null;

  const canSubmit = numericAmount > 0 && !validationError && vaultState === 'open' && (mode === 'deposit' ? depositable : redeemable);

  const clearToast = () => {
    setToastStatus(null);
    setToastTxHash(undefined);
    setResumeStep(undefined);
  };

  /** Drops a failed attempt and its toast; the next open is Step 1. */
  const abandonFailedDeposit = () => {
    clearToast();
    setDepositFlowKey((key) => key + 1);
  };

  const handleSubmit = () => {
    if (!canSubmit) return;
    if (mode === 'deposit') {
      // A new deposit, not a resume: the amount may have changed since
      // the failure, so it goes back through review.
      if (resumeStep?.type === 'failed') abandonFailedDeposit();
      setShowDepositFlow(true);
    } else setShowRedemptionFlow(true);
  };

  const stepToToastStatus = (step: DepositModalStep): ToastStatus | null => {
    if (step.type === 'review') {
      return null;
    }
    if (step.type === 'failed' && isUserRejectedError(step.error)) {
      return 'cancelled';
    }
    if (step.type === 'failed' && isApprovalExpiredError(step.error)) {
      return 'expired';
    }
    return step.type;
  };

  const handleMinimize = (step: DepositModalStep) => {
    const status = stepToToastStatus(step);
    if (status) {
      setToastStatus(status);
      setResumeStep(step);
      setToastTxHash(step.type === 'confirming' || step.type === 'confirmed' ? step.result.txHash : undefined);
    }
  };

  const inputBalanceLabel =
    mode === 'deposit'
      ? `Available: ${formatUsdcAmount(stablecoinBalance)} ${vault.stablecoinName}`
      : `Available: ${formatVTokenAmount(vtokenBalance)} ${vault.vtokenName}`;

  const receiveBalanceLabel =
    mode === 'deposit'
      ? `Your ${vault.vtokenName} balance: ${formatVTokenAmount(vtokenBalance)} ${vault.vtokenName}`
      : `Your ${vault.stablecoinName} balance: ${formatUsdcAmount(stablecoinBalance)} ${vault.stablecoinName}`;

  const submitLabel =
    vaultState === 'disconnected'
      ? 'Connect Wallet'
      : vaultState === 'closed'
        ? 'Vault closed'
        : mode === 'deposit'
          ? depositable
            ? 'Deposit'
            : 'Deposits paused'
          : redeemable
            ? 'Redeem'
            : 'Redemptions paused';

  const submitDisabled = !canSubmit && vaultState !== 'disconnected' && vaultState !== 'closed';

  // Instant exit via Multiliquid (PROT-3664). Off unless switched on for this
  // environment. Eligibility is the vault whitelist the EntryGate and the
  // on-chain redemption already enforce — no second source of truth. The
  // dev-only KYC mock stands in for it where no whitelist webhook runs.
  const multiliquidEligible = KYC_MOCK || (wallet?.kycApproved ?? false);
  const multiliquidUrl = mode === 'redeem' && vaultState === 'open' && multiliquidEligible ? multiliquidSwapUrl() : null;
  const multiliquidIsPaused = multiliquidPaused();
  // The Multiliquid route only counts while its tile is on screen and pickable.
  const activeRoute: RedeemRoute = multiliquidUrl && !multiliquidIsPaused ? route : 'standard';

  return (
    <>
      <div className={cn('flex flex-col gap-3', className)}>
        {vaultState === 'closed' ? (
          <section className='rounded-xl border bg-surface-primary-panel border-lines-base p-5 flex flex-col gap-3'>
            <h3 className='font-display font-medium text-label-lg text-text-primary'>Vault is currently closed</h3>
            <p className='font-display text-body-sm text-text-secondary'>Deposits and Redemptions are temporarily unavailable for this vault.</p>
            <button
              type='button'
              className='self-stretch h-10 rounded-md border border-lines-base font-display font-medium text-label-md text-text-primary hover:bg-surface-sublabel transition-colors'
            >
              View Details
            </button>
          </section>
        ) : null}

        <section className={cn('rounded-xl border bg-white dark:bg-surface-base', 'border-border-med dark:border-lines-base', 'p-5 flex flex-col gap-4')}>
          {/* Top: Deposit / Redeem toggle + network pill */}
          <div className='flex items-center justify-between gap-3'>
            <div role='tablist' aria-label='Action' className='inline-flex items-center h-9 p-1 rounded-round bg-surface-sublabel'>
              {(['deposit', 'redeem'] as const).map((m) => (
                <button
                  key={m}
                  type='button'
                  role='tab'
                  aria-selected={mode === m}
                  onClick={() => {
                    setMode(m);
                    setRoute('standard');
                    setAmount('');
                  }}
                  className={cn(
                    'h-7 px-4 rounded-round font-display font-medium text-label-sm transition-colors',
                    mode === m ? 'bg-brand-orange text-white' : 'text-text-secondary hover:text-text-primary'
                  )}
                >
                  {m === 'deposit' ? 'Deposit' : 'Redeem'}
                </button>
              ))}
            </div>
            <span className='inline-flex items-center gap-1.5 h-9 pl-1 pr-3 rounded-md bg-text-black/85 text-white font-display font-medium text-label-sm'>
              <img src='/icons/solana-badge.svg' alt='' className='w-5 h-5' />
              {vault.network}
            </span>
          </div>

          {/* Input + Receive cards with overlapping swap arrow.
              Wrapped in a relative container so the arrow can sit on the
              boundary between the two cards (overlapping both). */}
          <div className='relative flex flex-col gap-2'>
            <AmountField
              variant='input'
              label={`Enter ${mode === 'deposit' ? vault.stablecoinName : vault.vtokenName} Amount`}
              value={amount}
              onChange={setAmount}
              balanceLabel={inputBalanceLabel}
              onBalanceClick={mode === 'redeem' ? () => setAmount(maximumTokenInputValue(vtokenBalance)) : undefined}
              balanceAriaLabel={mode === 'redeem' ? `Use maximum available ${vault.vtokenName}` : undefined}
              /* usdEstimate={`≈$ ${formatUsdcAmount(
                mode === "deposit" ? numericAmount : numericAmount * vault.vtokenPrice,
              )}`} */
              token={mode === 'deposit' ? vault.stablecoinName : vault.vtokenName}
              tokenKind={mode === 'deposit' ? 'stablecoin' : 'vtoken'}
              error={validationError}
            />

            <div className='relative'>
              <AmountField
                variant='receive'
                label='Estimated Receive Amount'
                labelInfo
                value={
                  activeRoute === 'multiliquid'
                    ? ''
                    : estimatedReceive > 0
                      ? mode === 'deposit'
                        ? formatVTokenAmount(estimatedReceive)
                        : formatUsdcAmount(estimatedReceive)
                      : ''
                }
                // Multiliquid quotes its own price on its site.
                placeholder={activeRoute === 'multiliquid' ? '—' : priceInUsdc === null ? 'Unavailable' : '0'}
                readOnly
                balanceLabel={receiveBalanceLabel}
                /* usdEstimate={`≈$ ${formatUsdcAmount(
                  mode === "deposit"
                    ? estimatedReceive * vault.vtokenPrice
                    : estimatedReceive,
                )}`} */
                token={mode === 'deposit' ? vault.vtokenName : vault.stablecoinName}
                tokenKind={mode === 'deposit' ? 'vtoken' : 'stablecoin'}
              />

              {/* Anchor to this card so input errors do not change the arrow position. */}
              <button
                type='button'
                aria-label='Swap direction'
                onClick={() => {
                  setMode((m) => (m === 'deposit' ? 'redeem' : 'deposit'));
                  setRoute('standard');
                  setAmount('');
                }}
                className='absolute left-1/2 -top-1 -translate-x-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-brand-orange text-text-black flex items-center justify-center hover:opacity-80 transition-opacity shadow-lg ring-4 ring-white dark:ring-surface-base'
              >
                <ArrowDown className='w-4 h-4' />
              </button>
            </div>
          </div>

          {/* Redemption-method selector hidden (PROT-2551). Redemptions run on
              the "instant" default; restore this block to offer the choice.
          {mode === "redeem" ? (
            <MethodSelector<RedemptionMethod>
              value={redeemMethod}
              onChange={setRedeemMethod}
              options={[
                {
                  id: "instant",
                  title: "Instant",
                  // TODO(PROT-2448): instant-redemption capacity has no
                  // on-chain/BFF source yet — omit the fabricated figure
                  // rather than show a made-up capacity.
                  subtitle: "Subject to available capacity",
                },
                {
                  id: "standard",
                  title: "Standard",
                  subtitle: "1-3 business days",
                },
              ]}
            />
          ) : null}
          */}

          {/* Rate line — right-aligned per Figma */}
          <div className='flex items-center justify-end gap-1.5 text-text-secondary'>
            <span className='font-display text-body-sm'>
              1 {vault.vtokenName} = {formatVTokenPrice(vault.vtokenPrice)} USD
            </span>
            <InfoIcon
              infoText={`The latest NAV per ${vault.vtokenName}. Your ${mode === 'deposit' ? 'subscription' : 'redemption'} is priced at the NAV set after the next cut-off.`}
              tone='dark'
            />
          </div>

          {multiliquidUrl ? (
            <RedeemRoutePicker
              value={activeRoute}
              onChange={setRoute}
              fee={formatFeePair(vault.redeemPercent)}
              standardReceiveUsdc={estimatedReceive}
              paused={multiliquidIsPaused}
            />
          ) : null}

          {/* Submit: the standard redemption, or into Multiliquid when that route is picked. */}
          {activeRoute === 'multiliquid' ? (
            <MultiliquidRedeemButton onClick={() => setMultiliquidNoticeOpen(true)} />
          ) : (
            <button
              type='button'
              onClick={vaultState === 'disconnected' ? onConnectWallet : handleSubmit}
              disabled={submitDisabled}
              className={cn(
                'h-12 w-full rounded-md font-display font-medium text-label-md transition-colors',
                submitDisabled ? 'bg-control-disabled-dark text-text-tertiary cursor-not-allowed' : 'bg-white text-text-black hover:bg-gray-100'
              )}
            >
              {submitLabel}
            </button>
          )}

          {/* Fees callout (deposit mode, amount > 0) */}
          {mode === 'deposit' && numericAmount > 0 && vaultState === 'open' ? (
            <div className='rounded-md border border-lines-base px-4 py-3 text-center'>
              <div className='flex gap-2 flex-wrap items-center justify-start'>
                <span>Mint {formatFeePair(vault.mintPercent)}%</span>
                <span>·</span>
                <span className='flex items-center gap-1'>
                  Redeem {formatFeePair(vault.redeemPercent)}%{' '}
                  <InfoIcon
                    infoText={`Redemption fee ${formatFeePair(vault.redeemPercent)}%. Platform fee ${formatFeePair(vault.platformFeePercent)}% p.a.`}
                    tone='dark'
                  />
                </span>
                <span>·</span>
                <span> Platform {formatFeePair(vault.platformFeePercent)}%</span>
              </div>
            </div>
          ) : null}

          {/* Warning banner — only when an amount is entered (Figma hides it in empty state). */}
          {mode === 'deposit' && !redeemable && vaultState === 'open' && numericAmount > 0 ? (
            <div className='rounded-md bg-status-warning/10 border border-status-warning/20 px-4 py-3 flex items-center gap-2.5'>
              <AlertTriangle className='w-4 h-4 text-status-warning shrink-0' />
              <span className='font-display text-body-sm text-status-warning'>Funds are not redeemable until {vault.lockDate}</span>
            </div>
          ) : null}
        </section>

        {/* <a
          href="#"
          className="self-stretch flex items-center justify-between rounded-xl border border-border-med dark:border-lines-base bg-white dark:bg-surface-base px-5 py-4 hover:border-text-tertiary transition-colors"
        >
          <span className="font-display font-medium text-label-md text-text-black dark:text-text-primary">
            Need support?
          </span>
          <ExternalLink className="w-4 h-4 text-text-gray dark:text-text-secondary" />
        </a> */}
      </div>

      {multiliquidUrl ? (
        <MultiliquidNotice
          open={multiliquidNoticeOpen}
          onOpenChange={setMultiliquidNoticeOpen}
          swapUrl={multiliquidUrl}
          vtokenName={vault.vtokenName}
          fee={formatFeePair(vault.redeemPercent)}
        />
      ) : null}

      <DepositFlowModal
        key={depositFlowKey}
        open={showDepositFlow && priceInUsdc !== null}
        onOpenChange={setShowDepositFlow}
        amount={numericAmount}
        estimatedVTokens={estimatedReceive}
        priority={priority}
        walletAddress={displayAddress}
        isRedeemable={redeemable}
        onComplete={() => {
          setAmount('');
          setResumeStep(undefined);
        }}
        onMinimize={handleMinimize}
        resumeStep={resumeStep}
      />

      <RedemptionFlowModal
        open={showRedemptionFlow && priceInUsdc !== null}
        onOpenChange={setShowRedemptionFlow}
        amount={numericAmount}
        method={redeemMethod}
        usdcEstimate={estimatedReceive}
        fees={redemptionFees ?? 0}
        walletAddress={displayAddress}
        onComplete={() => setAmount('')}
      />

      {toastStatus && !showDepositFlow && (
        <div className='fixed bottom-6 right-6 z-50'>
          <DepositToast
            status={toastStatus}
            txHash={toastTxHash}
            onOpen={() => {
              setToastStatus(null);
              setShowDepositFlow(true);
            }}
            onDismiss={() => {
              if (resumeStep?.type === 'failed') abandonFailedDeposit();
              else clearToast();
            }}
            onRetry={() => {
              // Restart at Step 1 rather than re-sign: the sidebar amount
              // may have been edited since the failed attempt.
              abandonFailedDeposit();
              setShowDepositFlow(true);
            }}
          />
        </div>
      )}
    </>
  );
}

function AmountField({
  variant,
  label,
  labelInfo,
  value,
  onChange,
  placeholder = '0',
  readOnly,
  balanceLabel,
  onBalanceClick,
  balanceAriaLabel,
  usdEstimate,
  token,
  tokenKind,
  error,
}: {
  /** "input" = darker bg (#1B1A1A graphic-black). "receive" = slightly lighter bg (#272626 surface-base). */
  variant: 'input' | 'receive';
  label: string;
  labelInfo?: boolean;
  value: string;
  onChange?: (v: string) => void;
  placeholder?: string;
  readOnly?: boolean;
  balanceLabel: string;
  onBalanceClick?: () => void;
  balanceAriaLabel?: string;
  usdEstimate?: string;
  token: string;
  tokenKind: TokenKind;
  error?: string | null;
}) {
  return (
    <div
      className={cn(
        'rounded-md border px-5 py-5 min-h-[140px] flex flex-col gap-3 transition-colors',
        // Two-tone treatment — input is the darker primary block; receive is a step up.
        // bg-graphic-black = #1b1a1a (primary-panel), bg-control-input = #333 (static dark).
        variant === 'input' ? 'bg-graphic-black' : 'bg-control-input',
        error ? 'border-semantic-error/60' : 'border-white/[0.06] focus-within:border-brand-orange'
      )}
    >
      <span className='inline-flex items-center gap-1.5 font-display font-medium text-label-md text-white'>
        {label}
        {labelInfo ? <Info className='w-3.5 h-3.5 text-white/50' /> : null}
      </span>

      <div className='flex items-center justify-between gap-3'>
        <input
          type='text'
          inputMode='decimal'
          value={value}
          readOnly={readOnly}
          onChange={(e) => onChange?.(e.target.value.replace(/[^0-9.,]/g, ''))}
          placeholder={placeholder}
          aria-label={label}
          className={cn(
            'flex-1 min-w-0 bg-transparent border-0 outline-none',
            // 48px / regular weight — measured directly from the wireframe.
            // Avoid font-medium; the digit should look LIGHT, not bold.
            'font-display font-normal text-[48px] leading-[1] tracking-[-0.01em]',
            'placeholder:text-white/40',
            error ? 'text-semantic-error' : 'text-white'
          )}
        />
        <TokenPill token={token} kind={tokenKind} />
      </div>

      <div className='flex items-center justify-between mt-auto'>
        {onBalanceClick ? (
          <button
            type='button'
            onClick={onBalanceClick}
            aria-label={balanceAriaLabel}
            className='font-display text-body-sm text-white/55 hover:text-white underline-offset-2 hover:underline'
          >
            {balanceLabel}
          </button>
        ) : (
          <span className='font-display text-body-sm text-white/55'>{balanceLabel}</span>
        )}
        {usdEstimate ? <span className='font-display text-body-sm text-white/55'>{usdEstimate}</span> : null}
      </div>
      {error ? <p className='font-display text-body-sm text-semantic-error'>{error}</p> : null}
    </div>
  );
}

function TokenPill({ token, kind }: { token: string; kind: TokenKind }) {
  return (
    <span className='shrink-0 inline-flex items-center gap-1.5 h-8 pl-1 pr-3 rounded-round bg-white/10'>
      <img src={kind === 'stablecoin' ? '/icons/usdc-token.svg' : '/icons/vault-icon.svg'} alt='' className='w-6 h-6 rounded-full' />
      <span className='font-display font-medium text-label-sm text-white'>{token}</span>
    </span>
  );
}
