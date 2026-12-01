import type { Meta, StoryObj } from '@storybook/react';
import { TermsDeclinedCard } from '@/components/legal/TermsDeclinedCard';

const meta: Meta<typeof TermsDeclinedCard> = {
  title: 'Organisms/Legal/TermsDeclinedCard',
  component: TermsDeclinedCard,
  tags: ['autodocs'],
  argTypes: {
    contactHref: { control: 'text' },
    onBackToHome: { action: 'back-to-home' },
    onSignInAgain: { action: 'sign-in-again' },
  },
  decorators: [
    (Story) => (
      <div className='bg-text-black p-16 flex justify-center'>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof TermsDeclinedCard>;

/** The help link defaults to the support email. */
export const Default: Story = {};

/** Signing out after "Back to Corda.xyz": the CTA is locked. */
export const SigningOut: Story = {
  args: {
    busy: true,
    backToHomeLabel: 'Signing out…',
  },
};
