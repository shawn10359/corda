import type { Meta, StoryObj } from '@storybook/react';
import { FooterBar } from '@/components/ui/FooterBar';

const meta: Meta<typeof FooterBar> = {
  title: 'Molecules/FooterBar',
  component: FooterBar,
  tags: ['autodocs'],
  parameters: {
    layout: 'fullscreen',
  },
};

export default meta;
type Story = StoryObj<typeof FooterBar>;

export const Default: Story = {};
