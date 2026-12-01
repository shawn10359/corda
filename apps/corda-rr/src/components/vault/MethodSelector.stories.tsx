import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { MethodSelector } from '@/components/vault/MethodSelector';

const meta: Meta<typeof MethodSelector> = {
  title: 'Organisms/Vault/MethodSelector',
  component: MethodSelector,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div style={{ width: 360, padding: 20, background: '#fff' }}>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof MethodSelector>;

const options = [
  {
    id: 'instant' as const,
    title: 'Instant',
    subtitle: 'Remaining Capacity:\n123,456 USDC',
  },
  {
    id: 'standard' as const,
    title: 'Standard',
    subtitle: 'Takes 1-3 business days',
  },
];

function InstantActiveDemo() {
  const [value, setValue] = useState<'instant' | 'standard'>('instant');
  return <MethodSelector label='Method' value={value} onChange={setValue} options={options} />;
}

function StandardActiveDemo() {
  const [value, setValue] = useState<'instant' | 'standard'>('standard');
  return <MethodSelector label='Method' value={value} onChange={setValue} options={options} />;
}

function WithDisabledDemo() {
  const [value, setValue] = useState<'instant' | 'standard'>('instant');
  return <MethodSelector label='Method' value={value} onChange={setValue} options={[options[0], { ...options[1], disabled: true }]} />;
}

export const InstantActive: Story = {
  name: 'Instant active (default)',
  render: () => <InstantActiveDemo />,
};

export const StandardActive: Story = {
  name: 'Standard active',
  render: () => <StandardActiveDemo />,
};

export const WithDisabled: Story = {
  name: 'Standard disabled',
  render: () => <WithDisabledDemo />,
};
