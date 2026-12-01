import { formatNumber, formatUsdcAmount } from '@/lib/format';
import { runtimeEnv } from '@/lib/runtime-env';
import { parseStructureTabMode, type StructureContent, type StructureTabMode } from '@/lib/structure-content';
import type { VaultInfo } from '@/lib/types';

type HedgeProvider = { inline: string; disclaimer: string };

/// The vault fields the copy is built from, so it cannot drift from them.
export type StructureVault = Pick<VaultInfo, 'minDeposit' | 'stablecoinName'>;

/// Whole amounts as "1,000", as in the approved design; anything else keeps its cents.
function formatMinDeposit(value: number): string {
  return Number.isInteger(value) ? formatNumber(value, 0) : formatUsdcAmount(value);
}

/// Server-only (see structure-content.ts). Copy is verbatim from the approved
/// design; the generic hedge disclaimer is the fallback wording from PROT-3925.
function content(provider: HedgeProvider, vault: StructureVault): StructureContent {
  return {
    title: 'Structure',
    intro: 'What you hold, who issues it, and how the issuer manages its exposure.',
    holdTitle: 'What you hold',
    hold: [
      { label: 'You', body: `Subscribe in ${vault.stablecoinName}, from ${formatMinDeposit(vault.minDeposit)}` },
      {
        label: 'The note',
        body: 'EPIC Tokenized Loan Note, issued by R3 SPC for Segregated Portfolio 1 (Cayman). 15-year term, unsecured, limited recourse.',
      },
      { label: 'Its value', body: 'Tracks MQAUTOR3 (MerQube), less fees.' },
    ],
    behindIssuer: 'Behind the issuer · holders have no rights or interest here',
    hedge: {
      title: 'How the issuer hedges',
      paragraphs: [
        `R3 SPC expects to hedge some or all of its exposure to the index, and may do so by buying financial instruments linked to the index, including from ${provider.inline}.`,
        provider.disclaimer,
      ],
    },
    rolesTitle: 'Who does what',
    roles: [
      { icon: 'issuer', label: 'Issuer', value: 'R3 SPC, Segregated Portfolio 1' },
      { icon: 'index', label: 'Index sponsor & calculation agent', value: 'MerQube, Inc.' },
      { icon: 'index', label: 'Index administrator', value: 'MerQube UK Limited' },
      { icon: 'nav', label: 'Administrator', value: 'NAV Fund Services' },
      { icon: 'check', label: 'Independent verification', value: 'HT Digital' },
      { icon: 'link', label: 'Onchain price feed', value: 'Chainlink, on Solana' },
      { icon: 'screening', label: 'Wallet screening', value: 'Hypernative' },
    ],
  };
}

const HEDGE_PROVIDERS: Record<Exclude<StructureTabMode, 'off'>, HedgeProvider> = {
  named: {
    inline: 'J.P. Morgan',
    disclaimer:
      'J.P. Morgan is not the issuer of the notes and has no role in operating the vault. Holders have no rights in any hedge instrument and no claim against J.P. Morgan.',
  },
  generic: {
    inline: 'a global bank',
    disclaimer:
      'That bank does not issue the notes, provides no liquidity to the vault and has no control over it. Holders have no rights in any hedge instrument and no claim on it.',
  },
};

/// The Structure tab's copy for this environment's `STRUCTURE_TAB`, or null
/// when the tab is off. Only what this returns reaches the browser.
export function structureContent(vault: StructureVault, mode: StructureTabMode = parseStructureTabMode(runtimeEnv('STRUCTURE_TAB'))): StructureContent | null {
  return mode === 'off' ? null : content(HEDGE_PROVIDERS[mode], vault);
}
