import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { VaultSwitcher } from '@/components/vault/VaultSwitcher';

const meta: Meta<typeof VaultSwitcher> = {
  title: 'Vault/VaultSwitcher',
  component: VaultSwitcher,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <div className='p-12 bg-hero-gradient rounded-xl'>
        <Story />
      </div>
    ),
  ],
};
export default meta;
type Story = StoryObj<typeof meta>;

const OPTIONS = [
  { id: 'flagship', name: 'EPIC Yield Vault' },
  { id: 'v2', name: 'Placeholder Vault Name' },
  { id: 'v3', name: 'Placeholder Vault Name' },
];

export const Default: Story = {
  render: () => {
    const [v, setV] = useState('flagship');
    return <VaultSwitcher value={v} onChange={setV} options={OPTIONS} />;
  },
};
