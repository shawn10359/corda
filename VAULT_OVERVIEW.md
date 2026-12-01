# Vault Program Overview

This overview reflects the current `programs/vault` and `programs/oracle_wrapper` source. It intentionally does not describe older AUM-delta, `fees_owed`, management/performance fee, aToken, receipt-token, tokenizer-program, or liquidity-program designs.

## Programs

| Program | Purpose |
|---|---|
| `vault` | Main vault program. Handles investor proposals, curator settlement, fee transfers, whitelist controls, batch snapshots, offsetting, pause flags, and emergency stop. |
| `oracle_wrapper` | Price adapter used by the vault to fetch the vToken price from a configured feed. Tests can use local test mode and `update_token_price`. |

The current workspace does not contain a `tokenizer` or `liquidity` Anchor program. The `transfer_to_tokenizer` vault instruction offramps USDC to a configured token account named `offramp_destination`.

## Actors

| Actor | Role |
|---|---|
| Admin | Initializes vaults, updates config, manages whitelist and freeze/thaw controls, pauses/resumes flows, and lifts emergency stop. |
| Compliance authority | Signs investor attestations and can engage the emergency stop. |
| Investor | Creates investment and redemption proposals after whitelist and attestation checks. |
| Curator | Rejects or settles proposals, offramps deposits, returns redemption liquidity, performs batch snapshot work, and matches deposits against redemptions. |
| Fee recipient | Pinned USDC token account that receives entry and exit fees. |

## Core State

The zero-copy `Vault` account tracks:
- Identity and authorities: `vault_id`, `admin`, `curator`, `compliance_authority`.
- Token accounts: `stablecoin_mint`, `vtoken_mint`, `usdc_vault`, `vtoken_vault`, `fee_recipient`, `offramp_destination`.
- Flow counters: `pending_deposit_usdc`, `pending_offramped_usdc`, `vtoken_to_redeem`, outstanding inbound/outbound volume and counts.
- Config: `min_investment`, `entry_fee_bps`, `exit_fee_bps`.
- Controls: deposit pause flag, redemption pause flag (both set by `initialize_vault`, cleared by `resume` when the vault goes live), and vault-wide emergency stop.
- Pricing integration: `vtoken_oracle_wrapper_config` and `vtoken_price_feed`. The oracle program itself is not stored — it is pinned to the compile-time `oracle_wrapper::ID`.

There is no AUM field in the current vault state. vToken price is fetched from `oracle_wrapper` through remaining accounts at proposal/settlement time, or frozen into a sealed snapshot for batch flows.

## Admin Functions

- `initialize_vault`
- `update_vault_config`
- `pause`
- `resume`
- `engage_emergency_stop`
- `lift_emergency_stop`
- `add_to_vtoken_whitelist`
- `remove_from_vtoken_whitelist`
- `freeze_vtoken_account`
- `thaw_vtoken_account`

`update_vault_config` can run while the emergency stop is engaged so compromised authorities or destinations can be rotated during incident response.

## Investor Functions

- `create_investment_proposal`
- `create_redemption_proposal`

Both proposal-creation instructions require:
- A whitelist marker PDA for the investor and vToken mint.
- A gateway/compliance Ed25519 attestation signed by `compliance_authority`.
- The relevant flow to be open and the vault not emergency-stopped.

## Curator Functions

Investment flow:
- `reject_investment`
- `transfer_to_tokenizer`
- `settle_investment`
- `offset_deposit_redemption`
- `create_deposit_snapshot`
- `add_to_deposit_snapshot`
- `seal_deposit_snapshot`
- `settle_from_deposit_snapshot`
- `finalize_deposit_snapshot`
- `discard_deposit_snapshot`

Redemption flow:
- `settle_redemption`
- `cancel_redemption_proposal`
- `create_redemption_snapshot`
- `add_to_redemption_snapshot`
- `seal_snapshot`
- `settle_from_snapshot`
- `finalize_redemption_snapshot`
- `discard_redemption_snapshot`

## Investment Flow

1. Investor calls `create_investment_proposal`.
   - USDC transfers from the investor to `usdc_vault`.
   - Proposal status is `Pending`.
   - `pending_deposit_usdc` and outstanding inbound counters increase.

2. Curator can reject before offramping or offsetting.
   - `reject_investment` only accepts untouched `Pending` proposals.
   - USDC is refunded to the investor and counters are released.

3. Curator can offramp the non-offset amount.
   - `transfer_to_tokenizer` sends USDC from `usdc_vault` to pinned `offramp_destination`.
   - Proposal status becomes `Accepted`.
   - `pending_deposit_usdc` decreases and `pending_offramped_usdc` increases.
   - The instruction is idempotent for already accepted proposals.

4. Curator settles.
   - `settle_investment` prices the remaining USDC amount at the live oracle price, or a sealed deposit snapshot price if provided.
   - Entry fee is `remaining_usdc * entry_fee_bps / 10_000`.
   - Investor receives vTokens for `remaining_usdc - entry_fee`.
   - The fee recipient is paid from available `usdc_vault` balance, capped by that balance.
   - Pending/offramped and outstanding inbound counters are cleared for the settled remainder.

## Redemption Flow

1. Investor calls `create_redemption_proposal`.
   - vTokens transfer from the investor to `vtoken_vault` escrow.
   - The current oracle price is used to record `expected_usdc_amount` for outstanding-volume tracking.
   - Proposal status is `Pending`.

2. Curator can cancel before any offsetting.
   - `cancel_redemption_proposal` requires `offset_vtokens == 0`.
   - Escrowed vTokens are returned and outstanding outbound counters are released.

3. Curator settles.
   - `settle_redemption` pays only the unmatched remainder.
   - Price comes from the live oracle or a sealed redemption snapshot.
   - Gross USDC is `vtoken_amount * price / 1_000_000`.
   - Exit fee is `gross_usdc * exit_fee_bps / 10_000`.
   - Investor receives `gross_usdc - exit_fee`.
   - Fee recipient receives the exit fee.
   - Remaining escrowed vTokens are burned and counters are released.

## Offsetting And Batch Settlement

`offset_deposit_redemption` directly crosses a pending deposit with a pending redemption:
- The offset USDC amount is priced at the oracle or sealed deposit snapshot price.
- Depositor receives post-entry-fee vTokens from redemption escrow.
- The entry-fee vToken amount is burned from escrow.
- Redeemer receives post-exit-fee USDC from `usdc_vault`.
- Fee recipient receives entry fee plus exit fee in USDC.
- Proposal counters are reduced; fully offset proposals are settled/closed.

Batch snapshot flows freeze a price for a settlement cycle:
- Deposit snapshots accumulate pending, unnetted investment proposals, seal at one price, and settle each proposal proportionally from sealed totals.
- Redemption snapshots accumulate pending, unmatched redemption proposals, seal at one price, and settle each proposal proportionally from sealed totals.
- Discard instructions close audit-only snapshots when settlement happened through offsetting and per-proposal settlement instead.

## Pricing Model

The vault does not compute vToken price from on-chain TVL or AUM. It calls `oracle_wrapper::fetch_price` with:
- The oracle wrapper program account.
- The wrapper config PDA.
- The configured vToken price feed account.

The price uses 6 decimal fixed point:
```text
$1.00 = 1_000_000
vTokens minted = net_usdc * 1_000_000 / price
USDC gross payout = vtoken_amount * price / 1_000_000
```

Sealed snapshots store `vtoken_price` so all proposals in the same batch use the same price even if the live feed changes before every per-proposal settlement executes.
