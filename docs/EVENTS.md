# Vault Events

Events are defined in `programs/vault/src/events.rs` with Anchor's `#[event]` macro. This file documents the current event surface and omits older AUM/fee-accrual events that are no longer implemented.

## Deposit And Investment

### `DepositCreated`

Emitted by `create_investment_proposal`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `investor` | `Pubkey` | Depositing investor |
| `proposal_id` | `u64` | Investment proposal id |
| `stablecoin_amount` | `u64` | USDC deposited, native units |
| `timestamp` | `i64` | Unix timestamp |

### `StablecoinOfframped`

Emitted by `transfer_to_tokenizer` when USDC is moved from `stablecoin_vault` to pinned `offramp_destination`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `proposal_id` | `u64` | Investment proposal id |
| `stablecoin_amount` | `u64` | USDC transferred out, native units |
| `timestamp` | `i64` | Unix timestamp |

### `InvestmentRejected`

Emitted by `reject_investment`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `investor` | `Pubkey` | Refunded investor |
| `proposal_id` | `u64` | Rejected proposal id |
| `stablecoin_refunded` | `u64` | USDC returned, native units |
| `timestamp` | `i64` | Unix timestamp |

### `InvestmentSettled`

Emitted by `settle_investment`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `investor` | `Pubkey` | Investor receiving vTokens |
| `proposal_id` | `u64` | Settled proposal id |
| `stablecoin_amount` | `u64` | Original proposal amount, native units |
| `vtokens_minted` | `u64` | vTokens minted to investor |
| `vtoken_price` | `u64` | Price used for settlement, 6 decimal fixed point |
| `fee_profit` | `u64` | Current entry fee amount, despite the historical field name |
| `timestamp` | `i64` | Unix timestamp |

### `DepositRedemptionOffset`

Emitted by `offset_deposit_redemption`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `depositor` | `Pubkey` | Investor on the deposit side |
| `redeemer` | `Pubkey` | Investor on the redemption side |
| `deposit_proposal_id` | `u64` | Deposit proposal id |
| `redemption_proposal_id` | `u64` | Redemption proposal id |
| `stablecoin_amount` | `u64` | Gross USDC amount offset |
| `vtoken_amount` | `u64` | Gross vToken amount represented by the match |
| `vtokens_burned` | `u64` | Entry-fee vTokens burned from escrow |
| `vtokens_minted` | `u64` | Net vTokens delivered to the depositor |
| `stablecoin_paid` | `u64` | Net USDC delivered to the redeemer |
| `entry_fee` | `u64` | Offset entry fee paid to `fee_recipient` |
| `exit_fee` | `u64` | Offset exit fee paid to `fee_recipient` |
| `vtoken_price` | `u64` | Price used for the match |
| `deposit_settled` | `bool` | Whether the deposit side was fully consumed |
| `redemption_settled` | `bool` | Whether the redemption side was fully consumed |
| `timestamp` | `i64` | Unix timestamp |

## Redemptions

### `RedemptionCreated`

Emitted by `create_redemption_proposal`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `investor` | `Pubkey` | Redeeming investor |
| `proposal_id` | `u64` | Redemption proposal id |
| `vtoken_amount` | `u64` | vTokens moved into escrow |
| `expected_stablecoin_amount` | `u64` | Creation-time gross USDC estimate used for outstanding tracking |
| `timestamp` | `i64` | Unix timestamp |

### `RedemptionCancelled`

Emitted by `cancel_redemption_proposal`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `investor` | `Pubkey` | Investor receiving escrowed vTokens back |
| `proposal_id` | `u64` | Cancelled proposal id |
| `vtokens_refunded` | `u64` | vTokens returned from escrow |
| `timestamp` | `i64` | Unix timestamp |

### `RedemptionSettled`

Emitted by `settle_redemption`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `investor` | `Pubkey` | Investor receiving USDC |
| `proposal_id` | `u64` | Settled proposal id |
| `vtokens_burned` | `u64` | Unmatched vTokens burned from escrow |
| `stablecoin_paid` | `u64` | Net USDC paid after exit fee |
| `vtoken_price` | `u64` | Price used for settlement |
| `exit_fee` | `u64` | USDC exit fee sent to `fee_recipient` |
| `timestamp` | `i64` | Unix timestamp |

## Batch Deposit Events

### `DepositSnapshotCreated`

Emitted by `create_deposit_snapshot`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `snapshot_id` | `u64` | Snapshot id |
| `timestamp` | `i64` | Unix timestamp |

### `ProposalAddedToDepositSnapshot`

Emitted once for each deposit proposal added by `add_to_deposit_snapshot`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `snapshot_id` | `u64` | Snapshot id |
| `proposal_id` | `u64` | Deposit proposal id |
| `stablecoin_amount` | `u64` | Proposal USDC amount |
| `timestamp` | `i64` | Unix timestamp |

### `BatchDepositSnapshotSealed`

Emitted by `seal_deposit_snapshot`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `snapshot_id` | `u64` | Snapshot id |
| `vtoken_price` | `u64` | Frozen settlement price |
| `total_stablecoin` | `u64` | Aggregate deposit USDC |
| `total_vtokens_to_mint` | `u64` | Aggregate vTokens to mint |
| `total_entry_fee` | `u64` | Aggregate entry fee |
| `proposal_count` | `u64` | Number of proposals in the snapshot |
| `timestamp` | `i64` | Unix timestamp |

### `BatchDepositFinalized`

Emitted by `finalize_deposit_snapshot`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `snapshot_id` | `u64` | Snapshot id |
| `total_stablecoin` | `u64` | Aggregate deposit USDC |
| `settled_count` | `u64` | Number of settled proposals |
| `timestamp` | `i64` | Unix timestamp |

### `DepositSnapshotDiscarded`

Emitted by `discard_deposit_snapshot`, which closes a snapshot as an audit-only record without
touching vault counters. The batch settled through the per-proposal path instead, so pair this
with the `InvestmentSettled` events carrying the same proposals to reconcile the batch.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `snapshot_id` | `u64` | Snapshot id |
| `total_stablecoin` | `u64` | Aggregate deposit USDC |
| `proposal_count` | `u64` | Number of proposals in the snapshot |
| `resolved_count` | `u64` | Members driven terminal by any path; equals `proposal_count` |
| `timestamp` | `i64` | Unix timestamp |

## Batch Redemption Events

### `RedemptionSnapshotCreated`

Emitted by `create_redemption_snapshot`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `snapshot_id` | `u64` | Snapshot id |
| `timestamp` | `i64` | Unix timestamp |

### `ProposalAddedToRedemptionSnapshot`

Emitted once for each redemption proposal added by `add_to_redemption_snapshot`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `snapshot_id` | `u64` | Snapshot id |
| `proposal_id` | `u64` | Redemption proposal id |
| `vtoken_amount` | `u64` | Proposal vToken amount |
| `timestamp` | `i64` | Unix timestamp |

### `BatchSnapshotSealed`

Emitted by `seal_snapshot`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `snapshot_id` | `u64` | Snapshot id |
| `vtoken_price` | `u64` | Frozen settlement price |
| `total_vtokens` | `u64` | Aggregate vTokens in the snapshot |
| `total_stablecoin_payout` | `u64` | Aggregate net USDC payout |
| `proposal_count` | `u64` | Number of proposals in the snapshot |
| `timestamp` | `i64` | Unix timestamp |

### `BatchRedemptionFinalized`

Emitted by `finalize_redemption_snapshot`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `snapshot_id` | `u64` | Snapshot id |
| `total_vtokens` | `u64` | Aggregate redeemed vTokens |
| `settled_count` | `u64` | Number of settled proposals |
| `timestamp` | `i64` | Unix timestamp |

### `RedemptionSnapshotDiscarded`

Emitted by `discard_redemption_snapshot`, which closes a snapshot as an audit-only record without
touching vault counters. The batch settled through the per-proposal path instead, so pair this
with the `RedemptionSettled` events carrying the same proposals to reconcile the batch.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `snapshot_id` | `u64` | Snapshot id |
| `total_vtokens` | `u64` | Aggregate vTokens in the snapshot |
| `proposal_count` | `u64` | Number of proposals in the snapshot |
| `resolved_count` | `u64` | Members driven terminal by any path; equals `proposal_count` |
| `timestamp` | `i64` | Unix timestamp |

## Operational Events

### `VtokenWhitelistAdded`

Emitted by `add_to_vtoken_whitelist`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `owner` | `Pubkey` | Whitelisted owner |
| `timestamp` | `i64` | Unix timestamp |

### `VtokenWhitelistRemoved`

Emitted by `remove_from_vtoken_whitelist`.

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `owner` | `Pubkey` | Removed owner |
| `timestamp` | `i64` | Unix timestamp |

### `VaultPaused`

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `deposits` | `bool` | Whether deposits were paused |
| `redemptions` | `bool` | Whether redemptions were paused |
| `timestamp` | `i64` | Unix timestamp |

### `VaultResumed`

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `deposits` | `bool` | Whether deposits were resumed |
| `redemptions` | `bool` | Whether redemptions were resumed |
| `timestamp` | `i64` | Unix timestamp |

### `EmergencyStopEngaged`

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `engaged_by` | `Pubkey` | Admin or compliance authority |
| `timestamp` | `i64` | Unix timestamp |

### `EmergencyStopLifted`

| Field | Type | Description |
|---|---|---|
| `vault` | `Pubkey` | Vault account |
| `lifted_by` | `Pubkey` | Admin |
| `timestamp` | `i64` | Unix timestamp |
