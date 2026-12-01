import type { PortfolioTransaction, VaultInfo } from '@/lib/types';
import { formatUsdcAmount, formatVTokenAmount, truncateAddress } from '@/lib/format';
import { NETWORK_FEE_ROW, depositFeeRow, estimateFee, priceUsedRow, redemptionFeeRow } from '@/lib/fee-rows';
import type { TransactionDetailModalProps, TxStatus as ModalTxStatus, TxFieldRow } from '@/components/vault/TransactionDetailModal';
import { solanaExplorerTransactionUrl } from '@/lib/solana-explorer';

/** Map our domain transaction statuses to the modal's stepper statuses. */
function mapStatus(status: PortfolioTransaction['status']): ModalTxStatus {
  switch (status) {
    case 'completed':
      return 'completed';
    case 'processing':
      return 'confirming';
    default:
      return 'pending';
  }
}

function statusPill(status: ModalTxStatus): TxFieldRow['statusPill'] {
  if (status === 'completed') return { label: 'Completed', tone: 'success' };
  if (status === 'failed') return { label: 'Failed', tone: 'failed' };
  return { label: 'Pending', tone: 'pending' };
}

function fmtDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

/** Unit labels and fee rates, taken from the vault so they follow the mints' metadata and config. */
type VaultTerms = Pick<VaultInfo, 'stablecoinName' | 'vtokenName' | 'feePercent' | 'exitFeePercent'>;

/** A Transaction ID row with copy button, plus its Solana Explorer link row. */
function txIdRows(label: string, hash: string | undefined): TxFieldRow[] {
  const explorerUrl = solanaExplorerTransactionUrl(hash ?? '');
  return [
    {
      label,
      value: hash ? `${hash.slice(0, 11)}...${hash.slice(-9)}` : '—',
      copyable: hash || undefined,
    },
    ...(explorerUrl ? [{ label: '', value: '', externalLink: explorerUrl }] : []),
  ];
}

/**
 * Build modal props from a portfolio PortfolioTransaction (lighter data).
 * `walletAddress` is the connected investor's wallet; the Address row is
 * omitted without one rather than showing a placeholder.
 */
export function portfolioTxToModalProps(
  tx: PortfolioTransaction,
  { stablecoinName, vtokenName, feePercent, exitFeePercent }: VaultTerms,
  walletAddress?: string | null
): Omit<TransactionDetailModalProps, 'open' | 'onOpenChange'> {
  const status = mapStatus(tx.status);
  const settled = tx.status === 'completed';
  // Pending rows have no settled fee yet; a pending redemption's amount is
  // the gross expected value, so the estimate matches what settlement deducts.
  const depositFee = tx.fees ?? (settled ? undefined : estimateFee(tx.amount, feePercent));
  const redemptionFee = tx.fees ?? (settled ? undefined : estimateFee(tx.amount, exitFeePercent));
  const isDeposit = tx.type === 'deposit';

  return {
    variant: isDeposit ? 'deposit' : 'redemption',
    status,
    callout: isDeposit
      ? {
          label: `${vtokenName} arrives:`,
          value: status === 'completed' ? 'Received' : 'T+1 business day',
        }
      : {
          label: 'Estimated settlement:',
          value: 'Within 3 business days',
        },
    amountRows: isDeposit
      ? [
          { label: 'Deposit Amount', value: `${formatUsdcAmount(tx.amount)} ${stablecoinName}` },
          { label: `${vtokenName} Received`, value: tx.vtokenAmount != null ? formatVTokenAmount(tx.vtokenAmount) : '—' },
          depositFeeRow(depositFee),
          NETWORK_FEE_ROW,
          priceUsedRow(tx.navRate, vtokenName, 'deposit'),
        ]
      : [
          { label: 'Redemption Amount', value: tx.vtokenAmount != null ? `${formatVTokenAmount(tx.vtokenAmount)} ${vtokenName}` : '—' },
          redemptionFeeRow(redemptionFee, { exitFeePercent, stablecoinName, settled }),
          NETWORK_FEE_ROW,
          priceUsedRow(tx.navRate, vtokenName, 'redemption'),
        ],
    detailRows: [
      { label: 'Status', value: '', statusPill: statusPill(status) },
      // Always the investor's own request; settlement gets its own rows below.
      { label: isDeposit ? 'Deposited on' : 'Requested on', value: fmtDate(tx.timestamp) },
      ...(tx.settledDate ? [{ label: 'Settled on', value: fmtDate(tx.settledDate) }] : []),
      ...(walletAddress ? [{ label: 'Address', value: truncateAddress(walletAddress), copyable: walletAddress }] : []),
      ...txIdRows('Transaction ID', tx.txHash),
      // A redemption's payout is a second transaction the investor may want
      // to check; a deposit's settlement steps are internal, so not shown.
      ...(!isDeposit && tx.settledTxHash ? txIdRows('Settlement Transaction ID', tx.settledTxHash) : []),
    ],
  };
}
