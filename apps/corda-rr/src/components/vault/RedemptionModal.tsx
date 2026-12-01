import { useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { estimateRedemptionFees } from '@/lib/mock-data';
import { vtokenPriceInUsdc } from '@/lib/vault-pricing';
import { useVault } from '@/components/providers/VaultProvider';
import { useWalletBalances } from '@/components/providers/useWalletBalances';
import { useOptionalWallet } from '@/components/providers/WalletProvider';
import { TokenInput } from '@/components/ui/TokenInput';
import { formatUsdcAmount, formatNumber, floorUsdc, truncateAddress } from '@/lib/format';
import { MethodSelector } from '@/components/vault/MethodSelector';
import { RedemptionFlowModal } from '@/components/vault/RedemptionFlowModal';
import type { RedemptionMethod } from '@/components/vault/transaction-flow/useRedemptionFlow';

const vTokenIcon = <img src='/icons/vtoken.png' alt='' width={20} height={20} className='shrink-0' />;

export interface RedemptionModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  walletAddress?: string;
}

export function RedemptionModal({ open, onOpenChange, walletAddress }: RedemptionModalProps) {
  const vault = useVault();
  const wallet = useOptionalWallet();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<RedemptionMethod>('instant');
  const [showFlow, setShowFlow] = useState(false);
  // Explicit prop wins (stories); otherwise the live connected wallet.
  const displayAddress = walletAddress ?? (wallet?.publicKey ? truncateAddress(wallet.publicKey) : '');
  const { vtoken: vtokenBalance } = useWalletBalances();

  const numericAmount = parseFloat(amount.replace(/,/g, '')) || 0;
  const priceInUsdc = vtokenPriceInUsdc(vault.vtokenPrice, vault.usdcUsdPrice);
  const fees = estimateRedemptionFees(numericAmount, method, {
    exitFeePercent: vault.exitFeePercent,
    vtokenPrice: priceInUsdc ?? 0,
  });
  const usdcEstimate = numericAmount > 0 && priceInUsdc !== null ? Math.max(numericAmount * priceInUsdc - (fees ?? 0), 0) : 0;

  const validationError =
    numericAmount > 0 && priceInUsdc === null
      ? `${vault.stablecoinName}/USD price unavailable`
      : numericAmount > vtokenBalance
        ? `Insufficient ${vault.vtokenName} balance`
        : null;

  const canRedeem = numericAmount > 0 && !validationError;

  return (
    <>
      <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className='fixed inset-0 bg-black/40 backdrop-blur-sm z-50 animate-corda-overlay-fade' />
          <div className='fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none'>
            <DialogPrimitive.Content
              className={cn(
                'bg-white dark:bg-surface-primary-panel border border-border-subtle dark:border-lines-base rounded-xl shadow-modal',
                'w-[440px] max-h-[90vh] overflow-y-auto pointer-events-auto',
                'animate-corda-overlay-fade focus:outline-none'
              )}
              onOpenAutoFocus={(e) => e.preventDefault()}
            >
              <div className='px-7 py-7 flex flex-col gap-4'>
                <div className='flex items-center justify-between'>
                  <DialogPrimitive.Title className='font-display font-medium text-body-lg text-text-black dark:text-text-primary'>Redeem</DialogPrimitive.Title>
                  <DialogPrimitive.Close asChild>
                    <button
                      type='button'
                      className='w-8 h-8 rounded-full bg-surface-warm-white dark:bg-surface-sublabel text-text-gray dark:text-text-secondary hover:text-text-black dark:hover:text-text-primary hover:bg-surface-warm-white/80 dark:hover:bg-surface-sublabel flex items-center justify-center transition-colors'
                      aria-label='Close redemption'
                    >
                      <X className='w-4 h-4' />
                    </button>
                  </DialogPrimitive.Close>
                </div>

                <TokenInput
                  value={amount}
                  onChange={setAmount}
                  label='Amount'
                  balance={`Balance: ${formatNumber(vtokenBalance, 2)} ${vault.vtokenName}`}
                  onMaxClick={() => setAmount(floorUsdc(vtokenBalance).toFixed(2))}
                  tokenName={vault.vtokenName}
                  tokenIcon={vTokenIcon}
                  error={validationError}
                />

                <MethodSelector<RedemptionMethod>
                  label='Method'
                  value={method}
                  onChange={setMethod}
                  options={[
                    {
                      id: 'instant',
                      title: 'Instant',
                      // TODO(PROT-2448): no capacity source yet — omit the
                      // fabricated figure rather than invent a number.
                      subtitle: 'Subject to available capacity',
                    },
                    {
                      id: 'standard',
                      title: 'Standard',
                      subtitle: 'Takes 1-3 business days',
                    },
                  ]}
                />

                <button
                  type='button'
                  onClick={() => canRedeem && setShowFlow(true)}
                  disabled={!canRedeem}
                  className={cn(
                    'w-full h-[51px] rounded-lg font-display font-medium text-body-md transition-colors',
                    canRedeem ? 'bg-text-black text-white hover:bg-text-charcoal cursor-pointer' : 'bg-text-light-gray text-white cursor-not-allowed'
                  )}
                >
                  Redeem
                </button>

                <div className='bg-surface-warm-white dark:bg-surface-sublabel rounded-xl px-5 py-4 space-y-2'>
                  <div className='flex items-center justify-between'>
                    <span className='font-display text-label-md text-text-gray dark:text-text-secondary'>Fees</span>
                    <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>
                      {canRedeem ? `${fees} ${vault.stablecoinName}` : '—'}
                    </span>
                  </div>
                  <div className='flex items-center justify-between'>
                    <span className='font-display text-label-md text-text-gray dark:text-text-secondary'>You&apos;ll receive (est.)</span>
                    <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>
                      {canRedeem ? `${formatUsdcAmount(usdcEstimate)} ${vault.stablecoinName}` : '—'}
                    </span>
                  </div>
                  <div className='flex items-center justify-between'>
                    <span className='font-display text-label-md text-text-gray dark:text-text-secondary'>Estimated value</span>
                    <span className='font-display text-label-md text-text-gray dark:text-text-secondary'>
                      {canRedeem ? `≈ $${formatUsdcAmount(usdcEstimate * (vault.usdcUsdPrice ?? 0))}` : '—'}
                    </span>
                  </div>
                </div>
              </div>
            </DialogPrimitive.Content>
          </div>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      <RedemptionFlowModal
        open={showFlow && priceInUsdc !== null}
        onOpenChange={setShowFlow}
        amount={numericAmount}
        method={method}
        usdcEstimate={usdcEstimate}
        fees={fees ?? 0}
        walletAddress={displayAddress}
        onComplete={() => setAmount('')}
      />
    </>
  );
}
