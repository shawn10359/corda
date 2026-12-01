import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { ModeToggleView } from '@/components/ui/ModeToggle';
import type { Theme } from '@/components/providers/ThemeProvider';

const meta: Meta<typeof ModeToggleView> = {
  title: 'Atoms/ModeToggle',
  component: ModeToggleView,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof ModeToggleView>;

function ControlledDemo({ initial = 'dark' as Theme }) {
  const [theme, setTheme] = useState<Theme>(initial);
  return (
    <div className='flex flex-col items-start gap-4'>
      <ModeToggleView value={theme} onChange={setTheme} />
      <p className='font-display text-body-md text-text-gray dark:text-text-secondary'>Current: {theme}</p>
    </div>
  );
}

export const Default: Story = {
  render: () => <ControlledDemo />,
};

export const LightInitial: Story = {
  render: () => <ControlledDemo initial='light' />,
};
