import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { TokenInput } from '@/components/ui/TokenInput';
import { VAULT } from '@/lib/mock-data';

const meta: Meta<typeof TokenInput> = {
  title: 'Atoms/TokenInput',
  component: TokenInput,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 380 }}>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof TokenInput>;

function TokenInputDemo(props: Partial<React.ComponentProps<typeof TokenInput>>) {
  const [value, setValue] = useState(props.value ?? '');
  return <TokenInput label='Amount' balance='Balance: 12,480.50 USDC' onMaxClick={() => setValue('12480.50')} {...props} value={value} onChange={setValue} />;
}

export const Default: Story = {
  render: () => <TokenInputDemo />,
};

export const WithValue: Story = {
  render: () => <TokenInputDemo value='10,043.23' />,
};

export const WithError: Story = {
  render: () => <TokenInputDemo value='100' error={`Minimum deposit is ${VAULT.minDeposit} USDC`} />,
};

export const Disabled: Story = {
  render: () => <TokenInputDemo value='500' disabled />,
};
