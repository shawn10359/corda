import type { Meta, StoryObj } from '@storybook/react';
import { InlineMarketingBanner } from '@/components/vault/InlineMarketingBanner';

const meta: Meta<typeof InlineMarketingBanner> = {
  title: 'Vault/InlineMarketingBanner',
  component: InlineMarketingBanner,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <div className='w-[1100px] p-6 bg-surface-base'>
        <Story />
      </div>
    ),
  ],
};
export default meta;
type Story = StoryObj<typeof meta>;

export const Placeholder: Story = {
  args: {
    slides: [{ id: '1' }],
  },
};

export const Carousel: Story = {
  args: {
    slides: [
      { id: '1', caption: 'Featured: Private Credit Vault' },
      { id: '2', caption: 'Coming soon: Wellington Management' },
      { id: '3', caption: 'Coming soon: Hamilton Lane' },
    ],
  },
};
