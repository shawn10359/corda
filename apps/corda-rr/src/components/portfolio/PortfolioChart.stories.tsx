/* ══════════════════════════════════════════════════════════════
   This file carries no series fixture. To see the chart against
   real indexer data, seed one investor with
   `scripts/run-investor-pnl-seed.sh` (NAV history plus settled
   deposits and a redemption) and open /portfolio with that wallet
   connected — `LOCALNET.md` and `docs/ENVIRONMENTS.md` cover both
   localnet and devnet. `--undo` removes everything it added.
   ══════════════════════════════════════════════════════════════ */

import type { Meta, StoryObj } from '@storybook/react';
import { PortfolioChart } from '@/components/portfolio/PortfolioChart';

const meta: Meta<typeof PortfolioChart> = {
  title: 'Organisms/Portfolio/PortfolioChart',
  component: PortfolioChart,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      // Themed rather than a fixed warm-white: the panel is rendered in
      // both themes, and a hardcoded light backdrop puts a dark panel on
      // a light page in the dark-mode screenshot.
      <div className='bg-surface-base' style={{ width: 1000, padding: 24 }}>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof PortfolioChart>;

/** Pinned so the "now" edge — and every screenshot taken of it — is
 *  stable. Mid-morning on the last posted day. */
const NOW = Date.parse('2026-08-26T14:00:00Z');

/** Disconnected wallet, or before the first `useInvestorPnl` poll. */
export const NoHistory: Story = {
  args: { points: [], nowMs: NOW },
};
