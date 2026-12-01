import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { PublicKey } from '@solana/web3.js';

import { getCuratorNetwork, getCuratorRpcUrl } from '../../chain/contracts/runtime';

interface SolanaAddressLinkProps {
  address?: string | null;
  children?: ReactNode;
  className?: string;
  title?: string;
}

export function isSolanaAddress(value?: string | null): value is string {
  if (!value?.trim()) return false;

  try {
    new PublicKey(value.trim());
    return true;
  } catch {
    return false;
  }
}

export function shortSolanaAddress(value?: string | null) {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) return 'Not indexed';
  return trimmed.length > 18 ? `${trimmed.slice(0, 6)}...${trimmed.slice(-6)}` : trimmed;
}

export function solanaExplorerAddressUrl(address: string) {
  const network = getCuratorNetwork();
  const clusterQuery =
    network === 'mainnet'
      ? ''
      : network === 'localnet'
        ? `?cluster=custom&customUrl=${encodeURIComponent(getCuratorRpcUrl())}`
        : `?cluster=${encodeURIComponent(network)}`;

  return `https://explorer.solana.com/address/${encodeURIComponent(address.trim())}${clusterQuery}`;
}

export default function SolanaAddressLink({ address, children, className, title }: SolanaAddressLinkProps) {
  const value = address?.trim() ?? '';
  const content = children ?? shortSolanaAddress(value);

  if (!isSolanaAddress(value)) {
    return (
      <span className={className} title={title}>
        {content}
      </span>
    );
  }

  const linkTitle = title ?? `Open ${shortSolanaAddress(value)} in Solana Explorer`;
  const linkLabel = `Open ${shortSolanaAddress(value)} in Solana Explorer`;

  return (
    <a
      data-solana-address={value}
      href={solanaExplorerAddressUrl(value)}
      target='_blank'
      rel='noreferrer'
      className={`inline-flex min-w-0 max-w-full items-center gap-1.5 hover:text-[#ff5637] ${className ?? ''}`}
      title={linkTitle}
      aria-label={linkLabel}
    >
      <span className='min-w-0'>{content}</span>
      <ExternalLink size={12} className='shrink-0' aria-hidden='true' />
    </a>
  );
}
