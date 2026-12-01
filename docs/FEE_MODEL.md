# Current Fee And Pricing Model

This document describes the current on-chain implementation. The vault no longer has AUM-delta settlement, `fees_owed`, management fees, performance fees, high-water-mark accounting, or an `accrue_fees` instruction.

## Price Source

The vault fetches vToken price from `oracle_wrapper` through remaining accounts. The price is 6 decimal fixed point:

```text
$1.00 = 1_000_000
```

Settlement can also use a sealed snapshot price:
- Deposit settlements and deposit/redemption matches can use `DepositSnapshot.vtoken_price`.
- Redemption settlements can use `RedemptionSnapshot.vtoken_price`.

## Entry Fee

Entry fee is charged on investment settlement:

```text
entry_fee = stablecoin_amount * entry_fee_bps / 10_000
investor_net = stablecoin_amount - entry_fee
vtokens_minted = investor_net * 1_000_000 / vtoken_price
```

The event field is currently named `fee_profit`, but in the current implementation it is the computed entry fee amount.

`settle_investment` attempts to transfer the entry fee from `stablecoin_vault` to the pinned `fee_recipient`, capped to the USDC currently available in the vault account. This matters when an investment was fully offramped before settlement.

## Exit Fee

Exit fee is charged on redemption settlement:

```text
gross_stablecoin = vtoken_amount * vtoken_price / 1_000_000
exit_fee = gross_stablecoin * exit_fee_bps / 10_000
investor_payout = gross_stablecoin - exit_fee
```

`settle_redemption` requires the vault USDC account to hold at least `gross_stablecoin`. It transfers `investor_payout` to the investor, transfers `exit_fee` to the pinned `fee_recipient`, and burns the redeemed vTokens from escrow.

## Fee Recipient

The current vault has one pinned USDC `fee_recipient` account. It does not split fees between curator and protocol recipients on-chain.

The admin can update `fee_recipient` with `update_vault_config`.

## Maximum Fees

Both fee rates are bounded by constants in `packages/vault-core/src/constants.rs`:

```text
ENTRY_FEE_MAX_BPS = 1_000
EXIT_FEE_MAX_BPS = 1_000
```

That is 10% for entry fee and 10% for exit fee.

## Direct Offsetting

`offset_deposit_redemption` applies the same economic fees as normal settlement:

```text
offset_vtokens_gross = matched_usdc * 1_000_000 / vtoken_price
entry_fee = matched_usdc * entry_fee_bps / 10_000
depositor_vtokens = (matched_usdc - entry_fee) * 1_000_000 / vtoken_price
burn_vtokens = offset_vtokens_gross - depositor_vtokens
exit_fee = matched_usdc * exit_fee_bps / 10_000
redeemer_payout = matched_usdc - exit_fee
```

The depositor receives post-entry-fee vTokens from redemption escrow. The entry-fee vToken amount is burned. The redeemer receives post-exit-fee USDC. The fee recipient receives `entry_fee + exit_fee` in USDC.

## Not Implemented In Current Vault

The following older concepts are not part of the current vault program surface:
- `update_aum`
- `accrue_fees`
- `fees_owed`
- Management fee accrual
- Performance fee accrual
- High water mark tracking
- AUM-based TVL price computation
- AUM-delta settlement with `new_aum`
