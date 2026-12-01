import type { Meta, StoryObj } from '@storybook/react';
import { DocumentsTab } from '@/components/vault/DocumentsTab';

const FACTSHEET_URL = '/documents/epic-vault-factsheet-2026-10.pdf';

const meta: Meta<typeof DocumentsTab> = {
  title: 'Organisms/Vault/DocumentsTab',
  component: DocumentsTab,
  tags: ['autodocs'],
  parameters: { layout: 'padded' },
};

export default meta;
type Story = StoryObj<typeof DocumentsTab>;

/** An environment with a factsheet URL configured: the factsheet is the last row. */
export const Default: Story = {
  args: {},
  decorators: [
    (Story) => {
      window.ENV = { ...window.ENV, PUBLIC_EPIC_FACTSHEET_URL: FACTSHEET_URL };
      return <Story />;
    },
  ],
};

/** No factsheet URL configured: the deposit documents only. */
export const WithoutFactsheet: Story = {
  args: {},
  decorators: [
    (Story) => {
      const { PUBLIC_EPIC_FACTSHEET_URL: _unset, ...env } = window.ENV ?? {};
      window.ENV = env;
      return <Story />;
    },
  ],
};
