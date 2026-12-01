import type { Meta, StoryObj } from '@storybook/react';
import { AlertActionBanner } from '@/components/vault/AlertActionBanner';

const meta: Meta<typeof AlertActionBanner> = {
  title: 'Vault/AlertActionBanner',
  component: AlertActionBanner,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className='min-h-[200px] bg-surface-base'>
        <Story />
      </div>
    ),
  ],
};
export default meta;
type Story = StoryObj<typeof meta>;

export const Single: Story = {
  args: {
    items: [
      {
        id: '1',
        tone: 'error',
        title: 'Placeholder',
        timestamp: '02/01/2025 12:44 PM',
        ctaLabel: 'View Details',
        ctaHref: '#',
      },
    ],
  },
};

export const Multiple: Story = {
  args: {
    items: [
      {
        id: '1',
        tone: 'error',
        title: 'Placeholder',
        timestamp: '02/01/2025 12:44 PM',
        ctaLabel: 'View Details/CTA',
        ctaHref: '#',
      },
      {
        id: '2',
        tone: 'error',
        title: 'Placeholder',
        timestamp: '02/01/2025 12:44 PM',
        ctaLabel: 'View Details/CTA',
        ctaHref: '#',
      },
    ],
  },
};
