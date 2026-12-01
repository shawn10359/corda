import { formatFeePair, formatUsdcOwedAmount, formatVTokenPrice } from '@/lib/format';

/** Fee and price rows shared by the deposit/redemption flows and the transaction details. */
export interface FeeRow {
  label: string;
  value: string;
  info: string;
}

/** Corda pays the Solana fee, so the row states that instead of an amount. */
export const NETWORK_FEE_ROW: FeeRow = {
  label: 'Network fee',
  value: 'Covered by Corda Protocol',
  info: 'Solana transaction fee, paid by Corda Protocol.',
};

export function depositFeeRow(fee: number | undefined): FeeRow {
  return {
    label: 'Deposit fee',
    value: fee != null ? `$${formatUsdcOwedAmount(fee)}` : '—',
    info: 'Corda charges no deposit fee.',
  };
}

/** `settled` switches the estimate (gross × exit fee) to the fee actually deducted. */
export function redemptionFeeRow(
  fee: number | null | undefined,
  { exitFeePercent, stablecoinName, settled }: { exitFeePercent: number; stablecoinName: string; settled: boolean }
): FeeRow {
  const percent = `${formatFeePair(exitFeePercent)}%`;
  return {
    label: settled ? `Redemption fee (${percent})` : `Estimated redemption fee (${percent})`,
    value: fee != null ? `${formatUsdcOwedAmount(fee)} ${stablecoinName}` : '—',
    info: `Charged once, deducted from the ${stablecoinName} you receive.`,
  };
}

export function priceUsedRow(price: number | undefined, vtokenName: string, kind: 'deposit' | 'redemption'): FeeRow {
  return {
    label: 'Price update used',
    value: price != null ? `$${formatVTokenPrice(price)} per ${vtokenName}` : '—',
    info: `The ${vtokenName} price this ${kind} settled at.`,
  };
}

/** Entry or exit fee on a gross stablecoin amount, as the program charges it at settlement. */
export function estimateFee(grossStablecoin: number, feePercent: number): number {
  return (grossStablecoin * feePercent) / 100;
}
