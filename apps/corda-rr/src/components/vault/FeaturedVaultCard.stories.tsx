import type { Meta, StoryObj } from '@storybook/react';
import { FeaturedVaultCard, FeaturedVaultAmountField, FeaturedVaultPreviewTiles } from '@/components/vault/FeaturedVaultCard';
import { VAULT } from '@/lib/mock-data';

const meta: Meta<typeof FeaturedVaultCard> = {
  title: 'Vault/FeaturedVaultCard',
  component: FeaturedVaultCard,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <div className='w-[340px] bg-surface-warm-white dark:bg-surface-base p-6'>
        <Story />
      </div>
    ),
  ],
};
export default meta;
type Story = StoryObj<typeof meta>;

const baseInfo = [
  { label: 'Strategy', value: 'Private Credit' },
  { label: 'Access', value: 'Accredited' },
  { label: 'Term', value: '12-36 months' },
  { label: 'Chain', value: 'Solana' },
];

export const OpenForDeposits: Story = {
  args: {
    name: 'Private Credit Vault',
    manager: 'Private Credit Product',
    status: 'Open for Deposits',
    monogramTone: 'warm',
    tagLabel: 'Flagship Vault',
    primarySlot: <FeaturedVaultAmountField placeholder='Amount' />,
    info: baseInfo,
    cta: { label: 'Deposit Now', variant: 'primary' },
    footerNote: `Minimum deposit: ${VAULT.minDeposit} USDC`,
  },
};

export const ComingSoon: Story = {
  args: {
    name: 'Wellington Management',
    manager: 'Private Credit Product',
    status: 'Coming Soon',
    monogramTone: 'neutral',
    tagLabel: 'Flagship Vault',
    primarySlot: (
      <FeaturedVaultPreviewTiles
        tiles={[
          { title: 'Diversified exposure', subtitle: 'Institutional Strategy' },
          { title: 'Target Yield', subtitle: 'Premium risk-adjusted' },
        ]}
      />
    ),
    info: baseInfo,
    cta: { label: 'Get notified', variant: 'dark' },
    footerNote: 'Launch date to be announced',
  },
};

export const LiveLegacy: Story = {
  args: {
    name: 'Legacy Vault',
    manager: 'Private Credit Product',
    status: 'Live',
    monogramTone: 'navy',
    info: baseInfo,
    cta: { label: 'Request Now', variant: 'orange' },
  },
};
