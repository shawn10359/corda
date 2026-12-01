# Batch Settlement And Offsetting

This document describes the current snapshot and direct-offsetting flows. Older batch docs that required `update_aum`, `fees_owed`, or AUM-delta settlement no longer apply.

## Deposit Snapshots

Deposit snapshots let the curator settle a group of pending, unnetted investment proposals at one frozen vToken price.

Flow:

1. `create_deposit_snapshot(snapshot_id)`
   - Creates an empty `DepositSnapshot` PDA.
   - Curator pays rent.

2. `add_to_deposit_snapshot`
   - Adds pending `InvestmentProposal` PDAs from remaining accounts.
   - Each proposal must belong to the vault, be `Pending`, and have `netted_stablecoin == 0`.
   - Snapshot accumulates `total_stablecoin` and `proposal_count`.

3. `seal_deposit_snapshot`
   - Fetches the live vToken price from `oracle_wrapper`.
   - Computes aggregate entry fee and aggregate vTokens to mint with the same math as single settlement.
   - Stores `vtoken_price`, `total_vtokens_to_mint`, and `total_entry_fee`.
   - Marks the snapshot sealed.

4. `settle_from_deposit_snapshot`
   - Settles one proposal at a time.
   - Computes that proposal's proportional share of `total_vtokens_to_mint` and `total_entry_fee`.
   - Mints vTokens, transfers the available fee share to `fee_recipient`, updates snapshot progress, and clears vault inbound counters for that proposal.

5. `finalize_deposit_snapshot`
   - Requires `settled_count == proposal_count`.
   - Emits finalization and closes the snapshot to the curator.

6. `discard_deposit_snapshot`
   - Closes an audit-only snapshot without touching vault counters.
   - Used when settlement happened through offsetting or per-proposal settlement instead.

## Redemption Snapshots

Redemption snapshots let the curator settle a group of pending, unmatched redemption proposals at one frozen vToken price.

Flow:

1. `create_redemption_snapshot(snapshot_id)`
   - Creates an empty `RedemptionSnapshot` PDA.

2. `add_to_redemption_snapshot`
   - Adds pending `RedemptionProposal` PDAs from remaining accounts.
   - Each proposal must belong to the vault, be `Pending`, and have `offset_vtokens == 0`.
   - Snapshot accumulates `total_vtokens` and `proposal_count`.

3. `seal_snapshot`
   - Fetches the live vToken price from `oracle_wrapper`.
   - Computes `total_gross`, `total_exit_fee`, and `total_stablecoin_payout`.
   - Stores the sealed `vtoken_price`.

4. `settle_from_snapshot`
   - Settles one proposal at a time.
   - Computes proportional payout and exit-fee share from sealed totals.
   - Transfers USDC to the investor, transfers fee share to `fee_recipient`, burns escrowed vTokens, and clears outstanding outbound volume for that proposal.

5. `finalize_redemption_snapshot`
   - Requires `settled_count == proposal_count`.
   - Decrements `vtoken_to_redeem` by `total_vtokens`.
   - Emits finalization and closes the snapshot to the curator.

6. `discard_redemption_snapshot`
   - Closes an audit-only snapshot without touching vault counters.
   - Used when settlement happened through offsetting or per-proposal settlement instead.

## Direct Deposit/Redemption Offsetting

`offset_deposit_redemption` directly crosses one pending deposit against one pending redemption.

The instruction:
- Uses the live oracle price or a sealed deposit snapshot price.
- Computes gross vTokens represented by `stablecoin_amount`.
- Applies the normal entry fee to the depositor side.
- Applies the normal exit fee to the redeemer side.
- Transfers post-entry-fee vTokens from redemption escrow to the depositor.
- Burns the entry-fee vToken amount from escrow.
- Transfers post-exit-fee USDC to the redeemer.
- Transfers entry plus exit fees in USDC to the pinned `fee_recipient`.
- Updates proposal-level `netted_stablecoin` and `offset_vtokens`.
- Settles/closes proposals that are fully offset.

Offsetting is a settlement shortcut. It avoids unnecessary external fund movement for the crossed amount, but it is not fee-free.

## Snapshot Restrictions

Snapshots intentionally reject partially offset proposals:
- Deposit snapshots reject proposals with `netted_stablecoin > 0`.
- Redemption snapshots reject proposals with `offset_vtokens > 0`.

This prevents sealed totals from double-counting amounts that have already been handled by offsetting.
