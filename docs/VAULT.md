# Vault

How the on-chain vault works, derived from the current `programs/vault`, `programs/rbac`, `programs/oracle_wrapper`, and `packages/vault-core` source. 

## Programs

| Program          | ID                                             | Purpose                                                                                                                                          |
|------------------|------------------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------|
| `vault`          | `EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa` | Investor proposals, curator settlement, fee transfers, whitelist/freeze controls, batch snapshots, direct offsetting, pause flags, emergency stop. |
| `rbac`           | `4nuAcGWtRWa6gTN1kc9jEX5u3HmbbnnZZ9u8wW8FKJPs` | Per-vault, per-instruction permission gating. Owns the PDA that becomes the vault's `authority`.                                                 |
| `oracle_wrapper` | `HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob` | Price adapter the vault calls to read the vToken price from a configured feed.                                                                   |

`packages/vault-core` is a shared crate holding the `Vault` state, proposal/snapshot accounts, errors, events, constants, and the pure accounting math used by both `vault` and `rbac`.

There is no `tokenizer` or `liquidity` program in the workspace. `transfer_to_tokenizer` offramps USDC to a pinned token account (`offramp_destination`).

## Actors

| Actor                | Responsibility                                                                                                                                      |
|----------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------|
| Bootstrap authority  | Signs `initialize_vault`; the initial value of `vault.authority`. Expected to be rotated to the RBAC PDA via `rbac::bind_vault`.                    |
| RBAC admin           | Grants/revokes per-instruction permissions on the vault and rotates itself.                                                                         |
| Authority holder(s)  | Whoever RBAC has granted a given vault instruction to (curator/operator/compliance roles). Called "curator" below for settlement-side instructions. |
| Compliance authority | Signs investor Ed25519 attestations; can engage the emergency stop.                                                                                 |
| Investor             | Creates investment and redemption proposals after whitelist + attestation checks.                                                                   |
| Protocol payer       | Pays the fee on every transaction the services submit and the rent for every account they create, so no authority and no investor holds SOL. Filled into the `payer` account on each `init` path, and set as `vault_authority.rent_destination` — by a `set_rent_destination` riding on the bind transaction — so reclaimed rent returns to it. |
| Fee recipient        | Pinned USDC token account that receives all entry/exit fees.                                                                                        |

## State accounts

All vault-owned accounts are PDAs. The `Vault` and `VaultAuthority` accounts are zero-copy because of their size.

### `Vault` — `packages/vault-core/src/state/vault.rs`
- Seeds: `[b"vault", vault_id]`. Size pinned at 560 bytes.
- Identity / authorities: `vault_id`, `authority` (gates every privileged instruction), `compliance_authority` (attestation signer).
- Token accounts: `stablecoin_mint`, `vtoken_mint`, `stablecoin_vault`, `vtoken_vault` (redemption escrow), `fee_recipient` (pinned), `offramp_destination` (pinned).
- Flow counters: `pending_deposit_stablecoin`, `pending_offramped_stablecoin`, `vtoken_to_redeem`, plus `outstanding_inbound/outbound_volume_usdc` and `_tx_count`, and `last_inbound/outbound_at`/`_volume_usdc`.
- Config: `min_investment`, `entry_fee_bps`, `exit_fee_bps`.
- Controls: `deposits_paused`, `redemptions_paused` (both set by `initialize_vault`), `emergency_stop` (stored as `u8`; use the helper methods).
- Pricing: `vtoken_oracle_wrapper_config`, `vtoken_price_feed`. The oracle program is pinned to the compile-time `oracle_wrapper::ID` rather than stored per-vault; a default config means no oracle is wired.

There is **no on-chain AUM/TVL field**. The vault never derives price from its balances; it reads price from the oracle wrapper (or a sealed snapshot).

### `InvestmentProposal` — `packages/vault-core/src/state/investment_proposal.rs`
Seeds `[b"investment_proposal", vault, investor, proposal_id]`. Fields: `vault`, `investor`, `stablecoin_amount`, `proposal_id`, `status`, `created_at`, `updated_at`, `bump`, `netted_stablecoin` (amount already crossed via offsetting).

### `RedemptionProposal` — `packages/vault-core/src/state/redemption_proposal.rs`
Seeds `[b"redemption_proposal", vault, investor, proposal_id]`. Fields as above plus `vtoken_amount`, `expected_stablecoin_amount` (for outstanding-volume tracking), `offset_vtokens`.

`ProposalStatus`: `Pending`, `Accepted`, `Rejected`, `Settled`, `Cancelled`, `Expired`.

### `VaultWhitelistEntry` — `packages/vault-core/src/state/whitelist.rs`
Seeds `[b"vault_whitelist_entry", vtoken_mint, owner]`. A marker PDA with no payload beyond the discriminator — **its existence is the whitelist signal**. Owned by the vault program. Anchor rejects a missing PDA with `AccountNotInitialized` and a foreign-owned one with `AccountOwnedByWrongProgram`, both before the `owner = crate::ID @ NotWhitelisted` constraint can rename them; and anyone may pre-fund the address, so off-chain code has to check owner and discriminator rather than existence. It is checked at **proposal-creation time only**, not on settle/match/batch/cancel.

### `DepositSnapshot` / `RedemptionSnapshot` — `packages/vault-core/src/state/*_snapshot.rs`
Seeds `[b"deposit_snapshot", vault, snapshot_id]` / `[b"redemption_snapshot", vault, snapshot_id]`. Hold the frozen `vtoken_price`, aggregate totals, counts, fee totals, and a `sealed` flag for batch cycles.

### `VaultAuthority` (RBAC) — `programs/rbac/src/state.rs`
Seeds `[b"vault_authority", vault]`. Zero-copy. Fields: `vault`, `admin`, `bump`, `permissions: [Pubkey; 64]`, `rent_destination`. `permissions[i]` is the key allowed to invoke the vault instruction with discriminator `i`; `Pubkey::default()` means "not granted" (fail-closed). This PDA doubles as the vault's `authority` and signs CPIs into the vault.

## Access control

Three layers stack:

1. **Authority signer** — every privileged vault instruction requires `vault.authority == authority.key()` and the authority to sign. At init this is the bootstrap signer.
2. **RBAC** — `rbac::bind_vault` creates the `VaultAuthority` PDA and atomically CPIs `vault::set_authority` so the PDA becomes `vault.authority`. Afterwards privileged instructions are reached only through RBAC proxy instructions, which check `permissions[disc]` for the caller and re-sign the CPI with the PDA seeds. The permission table starts empty (every proxy uncallable until the admin grants it). Granting/revoking is `set_vault_ix_permission(disc, key)`; `Pubkey::default()` revokes. Admin rotates via `set_vault_authority_admin` (co-signed by old + new admin).
3. **Investor gates** — proposal creation additionally requires the whitelist marker PDA and a valid compliance attestation.

Rent payer is kept distinct from `authority` (`payer` signer) because under RBAC the authority is a program PDA and cannot fund `CreateAccount`.

### Going live
`initialize_vault` sets both pause flags, so a new vault takes nothing from investors until 
someone calls `resume`. Everything else in setup — the fee escrow, `bind_vault` and its 
permission table, the whitelist — runs across several transactions under keys held by different 
custodians, and the vault stays shut for all of it. Opening it is therefore a decision of its
own, and on any deployment that has been bound it goes through `rbac::resume` under a granted
permission. `protocol-init` never does it: the permission goes to a wallet outside the cluster,
so a curator opens the vault from the UI once the deploy has finished.

### Emergency stop
`emergency_stop` is a hard kill switch separate from the granular pause flags. Almost all
instructions are gated on `vault_active()` and fail closed while engaged. The exempt set —
runnable while stopped, so incident response can rotate compromised keys/destinations — is
`initialize_vault`, `engage_emergency_stop`, `lift_emergency_stop`, `update_vault_config`, and
`set_authority`. This GATED/EXEMPT classification is pinned by the `vault_active_contract.rs` test.

## Compliance attestation

`programs/vault/src/attestation.rs`. Both proposal-creation instructions require an Ed25519 signature-verification instruction in the same transaction. The verifier:
- Scans the instruction sysvar for exactly one Ed25519 program instruction (tolerates inserted compute-budget instructions; zero or >1 is rejected).
- Rebuilds the expected message: domain `CORDA_COMPLIANCE_ATTESTATION_V1` ‖ program id ‖ vault ‖ investor ‖ action byte (0 = investment, 1 = redemption) ‖ amount ‖ request_id ‖ expires_at ‖ 32-byte nonce.
- Requires the signed public key to equal `vault.compliance_authority` and the signed message to match exactly, and `expires_at >= now`.

The runtime verifies the signature itself; the program only checks the signed key + message bytes.

The attestation proves on-chain that the investor's address passed AML screening shortly before
the proposal was created. It is not a one-use approval or a per-approval limit, because the
investor gateway signs one for any investor who passes screening, for whatever amount they ask.
Reusing an attestation therefore gains nothing that requesting a new one would not.

The nonce is not needed for any of this. The program checks it only as part of the signed message
and never records it as used, so it does not stop an attestation being reused. It stays in the
message because removing it would change the bytes that the gateway and every client sign, and
keeping it costs nothing. A later program version could still consume it.

Reuse is unlikely in practice anyway, because the proposal PDA blocks it. The signed `request_id`
is the proposal id in the PDA's seeds, so creating a proposal again with the same attestation
fails while that proposal exists. Investment proposals are never closed, which makes an
investment attestation single-use. A redemption proposal is closed only when the curator settles,
cancels or fully offsets it, and settlement normally takes far longer than the 5-minute expiry
the gateway uses by default. Even inside that window, a recreated proposal has the same investor,
vault and amount as the screened one, and still needs the investor's whitelist marker.

## Instruction surface (`programs/vault/src/lib.rs`)

Discriminators are stable (used as the RBAC permission index).

**Config:** `initialize_vault` (0), `update_vault_config` (1), `set_authority` (2), `pause` (3), `resume` (4), `engage_emergency_stop` (30), `lift_emergency_stop` (31).

**Whitelist / freeze:** `add_to_vtoken_whitelist` (5), `remove_from_vtoken_whitelist` (6), `freeze_vtoken_account` (7), `thaw_vtoken_account` (8). Freeze/thaw use the SPL freeze authority and apply to any holder, bypassing the whitelist marker.

**Investment:** `create_investment_proposal` (9), `reject_investment` (10), `offset_deposit_redemption` (11), `settle_investment` (12), `transfer_to_tokenizer` (13).

**Batch deposit:** `create_deposit_snapshot` (14), `add_to_deposit_snapshot` (15), `seal_deposit_snapshot` (16), `settle_from_deposit_snapshot` (17), `finalize_deposit_snapshot` (18), `discard_deposit_snapshot` (19).

**Redemption:** `create_redemption_proposal` (20), `settle_redemption` (21), `cancel_redemption_proposal` (22).

**Batch redemption:** `create_redemption_snapshot` (23), `add_to_redemption_snapshot` (24), `seal_snapshot` (25), `settle_from_snapshot` (26), `finalize_redemption_snapshot` (27), `discard_redemption_snapshot` (28).

## Pricing

Price is USDC-per-vToken in 6-decimal fixed point: `PRICE_PRECISION = 1_000_000`, so $1.00 = `1_000_000`. The fund admin / oracle supplies this price; the vault never computes it from balances.

```
vTokens = usdc * 1_000_000 / price          (Vault::stablecoin_to_vtokens)
usdc    = vtokens * price / 1_000_000        (Vault::vtokens_to_stablecoin)
```

`resolve_price` (`offset_deposit_redemption.rs`): if a sealed `DepositSnapshot` belonging to this vault is supplied, its frozen `vtoken_price` is used; otherwise the live price is read from the oracle wrapper via remaining accounts. Price must be `> 0` (`InvalidNav`). Sealing freezes the price for an entire batch cycle so all per-proposal settlements use one consistent number.

## Fees

`packages/vault-core/src/vault_operations/accounting.rs`. Entry and exit fees are flat basis points, each capped at `ENTRY_FEE_MAX_BPS` / `EXIT_FEE_MAX_BPS` = 1000 (10%); `BPS_DENOMINATOR = 10_000`.

- Entry: `entry_fee = deposit * entry_fee_bps / 10_000`; investor receives vTokens for `deposit - entry_fee`.
- Exit: `exit_fee = gross_stablecoin * exit_fee_bps / 10_000`; investor receives `gross_stablecoin - exit_fee`.

All fees are paid in USDC to the pinned `fee_recipient`. There are no management or performance fees on-chain. In `settle_investment` the fee transfer is capped to the available `stablecoin_vault` balance.

## Flows

### Investment (single proposal)
1. **`create_investment_proposal`** — checks emergency stop, deposits open, attestation, whitelist marker, `stablecoin_amount >= min_investment`. Transfers USDC investor→`stablecoin_vault`, creates the `Pending` proposal, increments `pending_deposit_stablecoin` and outstanding-inbound counters, emits `DepositCreated`.
2. **`reject_investment`** (optional) — only untouched `Pending` proposals; refunds USDC, releases counters, emits `InvestmentRejected`.
3. **`transfer_to_tokenizer`** (optional) — moves the non-offset USDC from `stablecoin_vault` to the pinned `offramp_destination`, status → `Accepted`, shifts `pending_deposit_stablecoin` → `pending_offramped_stablecoin`. Idempotent for already-`Accepted` proposals.
4. **`settle_investment`** — prices the remaining (`stablecoin_amount - netted_stablecoin`) at the live oracle or a supplied sealed snapshot, mints `investor_net / price` vTokens to the investor, pays the entry fee to `fee_recipient` (capped to vault balance), clears the relevant pending/offramped + outstanding-inbound counters, status → `Settled`, emits `InvestmentSettled`.

### Redemption (single proposal)
1. **`create_redemption_proposal`** — emergency-stop/pause/attestation/whitelist checks; transfers vTokens investor→`vtoken_vault` escrow; records `expected_stablecoin_amount` at the current price for outstanding tracking; `Pending`; emits `RedemptionCreated`.
2. **`cancel_redemption_proposal`** (optional) — requires `offset_vtokens == 0`; returns escrowed vTokens, releases outstanding-outbound counters, emits `RedemptionCancelled`.
3. **`settle_redemption`** — pays the unmatched remainder: `gross = vtokens * price / 1e6`, `exit_fee = gross * exit_fee_bps / 1e4`, investor gets `gross - exit_fee`, `fee_recipient` gets the exit fee, remaining escrowed vTokens are burned, counters released, emits `RedemptionSettled`.

### Direct offsetting — `offset_deposit_redemption`
Crosses a `Pending` deposit against a `Pending` redemption instead of touching external assets. For a chosen `stablecoin_amount` (≤ deposit remaining):
- Price from oracle or sealed deposit snapshot; `vtoken_count_gross = stablecoin_to_vtokens(stablecoin_amount, price)` must be ≤ redemption remaining vTokens.
- Burns `vtoken_count_gross` from escrow (primary-market burn), mints the post-entry-fee vTokens to the depositor.
- Transfers post-exit-fee USDC from `stablecoin_vault` to the redeemer.
- Transfers entry + exit fee (USDC) to `fee_recipient`.
- Bumps `deposit.netted_stablecoin` and `redemption.offset_vtokens`; fully-crossed proposals are `Settled` (the redemption PDA is closed, rent to the authority). Net supply change equals an equivalent settle-redemption + settle-investment pair at the same price. Emits `DepositRedemptionOffset`.

### Batch settlement
Snapshots freeze one price across many proposals.

- **Deposit:** `create_deposit_snapshot` → `add_to_deposit_snapshot` (accumulates pending, un-netted proposals) → `seal_deposit_snapshot` (freezes price, computes aggregate vTokens + entry fee) → `settle_from_deposit_snapshot` per proposal (proportional share of sealed totals) → `finalize_deposit_snapshot` (closes, emits `BatchDepositFinalized`).
- **Redemption:** `create_redemption_snapshot` → `add_to_redemption_snapshot` → `seal_snapshot` → `settle_from_snapshot` per proposal → `finalize_redemption_snapshot`.
- **Discard:** `discard_deposit_snapshot` / `discard_redemption_snapshot` close an audit-only snapshot with no settled-count check and no vault-counter changes — used when the batch was actually handled via offsetting + per-proposal settlement.

## Events

Defined in `packages/vault-core/src/events.rs`; full field lists in `docs/EVENTS.md`. Summary:

- Investment: `DepositCreated`, `InvestmentRejected`, `Usdcofframped`, `InvestmentSettled`, `DepositRedemptionOffset`.
- Redemption: `RedemptionCreated`, `RedemptionCancelled`, `RedemptionSettled`.
- Batch: `DepositSnapshotCreated`, `ProposalAddedToDepositSnapshot`, `BatchDepositSnapshotSealed`, `BatchDepositFinalized`, and the redemption-side equivalents (`RedemptionSnapshotCreated`, `ProposalAddedToRedemptionSnapshot`, `BatchSnapshotSealed`, `BatchRedemptionFinalized`).
- Operational: `VtokenWhitelistAdded/Removed`, `VaultPaused`, `VaultResumed`, `EmergencyStopEngaged`, `EmergencyStopLifted`.

## Errors

`packages/vault-core/src/errors.rs` (`VaultError`). Notable: `DepositsPaused` / `RedemptionsPaused`, `EmergencyStopEngaged` / `VaultFrozen`, `Unauthorized`, `BelowMinimumInvestment`, `InvalidFeeConfiguration`, `InvalidNav`, `ProposalAlreadyProcessed`, `ProposalNotApproved`, `CannotRejectNettedProposal`, `CannotCancelOffsetRedemption`, `FullyNettedDeposit`, `NetAmountExceedsRemaining`, `NotWhitelisted`, the attestation family (`ComplianceAuthorityNotConfigured`, `AttestationExpired`, `InvalidAttestationSigner/Message/Instruction`, `MissingAttestationInstruction`), `MathOverflow`, `InsufficientBalance`, and the oracle family (`PriceOracleNotConfigured/Failure/AccountMissing`).

## Tests

- `tests/vault/*.test.ts` — integration (Vitest): config/pause/emergency stop, price feed, investment (single + batch), redemption (single + batch), NAV pricing, auto-investment, destination constraints, receipt inventory, freeze/whitelist, fee model, netting/offsetting.
- `packages/vault-tests/tests/vault_active_contract.rs` — pins every instruction as GATED or EXEMPT under emergency stop.
- `packages/rbac-tests/tests/*.rs` — bind, admin rotation, per-instruction permission gating, proxy coverage, operator flows, rent reclaim.

## Related docs

`docs/FEE_MODEL.md`, `docs/BATCH_SETTLEMENT.md`, `docs/EVENTS.md`, `docs/STRUCTURE.md`, and the root `VAULT_OVERVIEW.md`.
