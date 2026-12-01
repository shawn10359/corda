import type { Meta, StoryObj } from '@storybook/react';
import { FactsheetCard } from '@/components/vault/FactsheetCard';

const meta: Meta<typeof FactsheetCard> = {
  title: 'Organisms/Vault/FactsheetCard',
  component: FactsheetCard,
  tags: ['autodocs'],
  parameters: { layout: 'padded' },
  // The card reads its URL from window.ENV, as it does in the deployed app.
  decorators: [
    (Story) => {
      window.ENV = { ...window.ENV, PUBLIC_EPIC_FACTSHEET_URL: '/documents/epic-vault-factsheet-2026-10.pdf' };
      return (
        <div className='max-w-[400px]'>
          <Story />
        </div>
      );
    },
  ],
};

export default meta;
type Story = StoryObj<typeof FactsheetCard>;

export const Default: Story = {
  args: {},
};
