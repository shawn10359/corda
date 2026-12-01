import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { getNavCutoffInfo, type NavCutoffInfo } from '@/lib/cutoff';
import { REDEMPTION_ACCEPTANCE_TEXT } from '@/lib/legal-documents';
import { ReviewStep } from '@/components/vault/transaction-flow/ReviewStep';

const meta: Meta<typeof ReviewStep> = {
  title: 'Organisms/Vault/Transaction Flow/ReviewStep',
  component: ReviewStep,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <DialogPrimitive.Root open>
        <div
          style={{
            width: 480,
            margin: '0 auto',
            background: '#fff',
            borderRadius: 20,
          }}
        >
          <Story />
        </div>
      </DialogPrimitive.Root>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof ReviewStep>;

const usdcIcon = <img src='/icons/usdc.png' alt='USDC' width={28} height={28} />;
const vTokenIcon = <img src='/icons/vtoken.png' alt='vToken' width={28} height={28} />;

function DepositDemo() {
  const [tos, setTos] = useState(false);
  return (
    <ReviewStep
      title='Review your Deposit'
      amountLabel='Deposit Amount'
      amount='10,043.23'
      tokenIcon={usdcIcon}
      receiveText='You receive ≈ 9,308.83 vTokens'
      amountAsCard
      summaryRows={[
        { label: 'Deposit amount', value: '10,043.23 USDC' },
        { label: 'Receive amount', value: '9,308.83 vTokens' },
        { label: 'Estimated fees', value: '~$0.82', hasInfo: true },
        { label: 'vToken Price', value: '1.079 USDC' },
        { label: 'NAV date', value: 'August 18, 2026', hasInfo: true },
        { label: 'Transaction Priority', value: 'Normal', hasInfo: true },
        { label: 'Destination Wallet', value: 'CrdXk7mA...9f2e', mono: true },
      ]}
      totalLabel='Total estimate receive'
      totalValue='9,308.83 vTokens'
      acceptances={[
        {
          label: 'I understand this deposit is subject to the Terms of Service.',
          checked: tos,
          onChange: setTos,
        },
      ]}
      infoBanner={{
        variant: 'info',
        title: "Priced at today's NAV",
        subtitle:
          "Confirm before the 1:00 PM ET cut-off to lock today's NAV (September 2, 2026). Deposits and redemptions after the cut-off roll over to the next business day's NAV.",
      }}
      warningBanner={{
        variant: 'warning',
        title: 'Funds are not redeemable until Q3 2026',
        subtitle: 'All deposits locked during invite-only phase.',
      }}
      confirmLabel='Confirm Deposit'
      onCancel={() => {}}
      onConfirm={() => {}}
    />
  );
}

function RedemptionDemo() {
  const [tos, setTos] = useState(false);
  const [paymentInFull, setPaymentInFull] = useState(false);
  return (
    <ReviewStep
      title='Review your Redemption'
      amountLabel='Redemption Amount'
      amount='10,043.23'
      tokenIcon={vTokenIcon}
      receiveText='You receive ≈ 9,308.83 USDC'
      amountAsCard
      summaryRows={[
        { label: 'Estimated instant fees', value: '5 USDC', hasInfo: true },
        { label: 'vToken Price', value: '1.079 USDC' },
        {
          label: 'Redemption Mode',
          value: 'NAV-based redemption',
          hasInfo: true,
        },
        { label: 'Settlement Time', value: '1-3 business days' },
        { label: 'Destination Wallet', value: 'CrdXk7mA...9f2e', mono: true },
      ]}
      totalLabel='Total estimate receive'
      totalValue='9,308.83 USDC'
      acceptances={[
        {
          label: 'I understand this redemption is subject to the Terms of Service.',
          checked: tos,
          onChange: setTos,
        },
        {
          label: REDEMPTION_ACCEPTANCE_TEXT,
          checked: paymentInFull,
          onChange: setPaymentInFull,
        },
      ]}
      confirmLabel='Confirm Redemption'
      onCancel={() => {}}
      onConfirm={() => {}}
    />
  );
}

export const DepositConfig: Story = {
  name: 'Deposit configuration',
  render: () => <DepositDemo />,
};

export const RedemptionConfig: Story = {
  name: 'Redemption configuration',
  render: () => <RedemptionDemo />,
};

// Fixed clock, so the banner copy comes from the real cut-off rules.
function PastCutoffDemo({ navCutoff }: { navCutoff: NavCutoffInfo }) {
  const [tos, setTos] = useState(false);
  return (
    <ReviewStep
      title='Review your Deposit'
      amountLabel='Deposit Amount'
      amount='10,043.23'
      tokenIcon={usdcIcon}
      receiveText='You receive ≈ 9,308.83 vTokens'
      amountAsCard
      summaryRows={[
        { label: 'Estimated fees', value: '~$0.82', hasInfo: true },
        { label: 'vToken Price', value: '1.079 USDC' },
        { label: 'NAV date', value: navCutoff.navDateLabel, hasInfo: true },
        { label: 'Destination Wallet', value: 'CrdXk7mA...9f2e', mono: true },
      ]}
      totalLabel='Total estimate receive'
      totalValue='9,308.83 vTokens'
      acceptances={[
        {
          label: 'I understand this deposit is subject to the Terms of Service.',
          checked: tos,
          onChange: setTos,
        },
      ]}
      infoBanner={{
        variant: 'warning',
        title: navCutoff.title,
        subtitle: navCutoff.subtitle,
      }}
      confirmLabel='Confirm Deposit'
      onCancel={() => {}}
      onConfirm={() => {}}
    />
  );
}

export const PastCutoff: Story = {
  name: 'Deposit — after NAV cut-off',
  // Tuesday 3:00 PM ET.
  render: () => <PastCutoffDemo navCutoff={getNavCutoffInfo(new Date('2026-08-18T19:00:00Z'), 'America/New_York')} />,
};

export const PastCutoffBeforeEarlyClose: Story = {
  name: 'Deposit — after NAV cut-off, rolls to an early-close day',
  // Wednesday 23 December, 2:00 PM ET; Christmas Eve has an 11:00 AM ET cut-off.
  render: () => <PastCutoffDemo navCutoff={getNavCutoffInfo(new Date('2026-12-23T19:00:00Z'), 'America/New_York')} />,
};
