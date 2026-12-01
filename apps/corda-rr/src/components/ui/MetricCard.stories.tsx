import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { MetricCard } from '@/components/ui/MetricCard';
import { Sparkline } from '@/components/ui/Sparkline';
import { TogglePills } from '@/components/ui/TogglePills';
import { TARGET_YIELD_CALLOUT, ITD_RETURN_CALLOUT } from '@/lib/yield-callouts';

const SAMPLE_BARS = [18, 14, 22, 19, 17, 28, 32, 26, 30, 35, 42, 38, 45, 50, 48, 52, 55, 49, 58, 60, 56, 62, 66, 64, 70, 68, 72, 74, 71, 76];

const meta: Meta<typeof MetricCard> = {
  title: 'Molecules/MetricCard',
  component: MetricCard,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 360 }}>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof MetricCard>;

export const TVL: Story = {
  args: {
    label: 'TVL',
    value: '$13.6M',
    delta: '+1.1M (30D)',
    deltaTone: 'positive',
    showInfo: true,
  },
};

export const VTokenPrice: Story = {
  args: {
    label: 'vToken Price',
    value: '1.221',
    unit: 'USDC',
    delta: '+0.42% (30D)',
    deltaTone: 'positive',
    showInfo: true,
  },
};

export const YieldWithToggle: Story = {
  render: () => {
    const [range, setRange] = useState('7d');
    return (
      <MetricCard
        label='Yield p.a.'
        value='8.23'
        unit='%'
        delta='+1.2% (30D)'
        deltaTone='positive'
        showInfo
        headerRight={
          <TogglePills
            options={[
              { label: '7D', value: '7d' },
              { label: '30D', value: '30d' },
            ]}
            value={range}
            onChange={setRange}
            size='sm'
          />
        }
      />
    );
  },
};

export const Hero: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 1100, padding: 24 }}>
        <Story />
      </div>
    ),
  ],
  render: () => {
    const [range, setRange] = useState('7d');
    return (
      <MetricCard
        variant='hero'
        label='Yield p.a.'
        value='8.23'
        unit='%'
        delta='+1.2% (30D)'
        showInfo
        infoText='Yield p.a. based on the trailing window.'
        headerRight={
          <TogglePills
            options={[
              { label: '7D', value: '7d' },
              { label: '30D', value: '30d' },
            ]}
            value={range}
            onChange={setRange}
            size='sm'
            tone='onGradient'
          />
        }
      />
    );
  },
};

export const YieldCallouts: Story = {
  render: () => (
    <div style={{ width: 'min(900px, calc(100vw - 48px))', padding: 24 }}>
      <MetricCard
        variant='hero'
        label='Target Yield'
        value='10.00'
        unit='%'
        showInfo
        infoText={TARGET_YIELD_CALLOUT}
        secondaryStat={{
          label: 'Cumulative inception-to-date return',
          value: '+5.00%',
          infoText: ITD_RETURN_CALLOUT,
        }}
        chart={<Sparkline data={SAMPLE_BARS} />}
      />
    </div>
  ),
};

export const Neutral: Story = {
  args: {
    label: 'Yield Earned',
    value: '$845.00',
  },
};

export const Row: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 1080, padding: 24 }}>
        <Story />
      </div>
    ),
  ],
  render: () => (
    <div className='grid grid-cols-4 gap-3'>
      <MetricCard
        label='Total Value Locked'
        value='$12,345.00'
        delta='+7.35%'
        deltaTone='positive'
        showInfo
        infoText='Sum of deposited principal plus yield earned across all vaults.'
      />
      <MetricCard label='Cost Basis' value='$11,500.00' />
      <MetricCard label='Yield Earned' value='$845.00' />
      <MetricCard label='Avg. Yield' value='7.35%' />
    </div>
  ),
};
