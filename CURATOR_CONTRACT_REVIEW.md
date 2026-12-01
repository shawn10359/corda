# Curator Contract UI Review

## Demo scope on this branch

- The New Vault, Vault Config, and SPC settlement pages can create pre-submit simulations for core vault instructions.
- Simulations are IDL-driven and post to the curator BFF at `POST /api/curator/actions` with `actionType: pre_submit_simulation`.
- If the BFF is offline, the UI keeps the simulation in local demo state so the flow can still be shown.
- The default admin/RBAC signer for the demo is `Gn6EMRPQqYsVvmMwCSRkRfyChN6eC5MWFAUuXgXPfx3e`.

## Contract-backed flows now represented

- Vault setup: `initialize_vault`.
- Authority handoff: `set_authority` is visible as the vault-level effect, but production handoff should use `rbac::bind_vault`.
- Config: `update_vault_config`, `pause`, `resume`, `add_to_vtoken_whitelist`.
- Deposit batch settlement: `create_deposit_snapshot`, `seal_deposit_snapshot`, `settle_from_deposit_snapshot`.
- Redemption batch settlement: `create_redemption_snapshot`, `seal_snapshot`, `settle_from_snapshot`.

## RBAC notes

- The vault program is designed to rotate `vault.authority` from the bootstrap signer to the RBAC program's `VaultAuthority` PDA.
- The RBAC PDA is derived at `[b"vault_authority", vault]` under `programs/rbac`, whose program id is `4nuAcGWtRWa6gTN1kc9jEX5u3HmbbnnZZ9u8wW8FKJPs`.
- Once the vault is bound, privileged vault operations should be submitted through the matching RBAC proxy instruction. The proxy checks `VaultAuthority.permissions[vault_ix_discriminator] == signer` and CPI-calls the vault with the PDA signer seeds.
- `VaultAuthority.admin` is the admin that grants or revokes per-instruction permissions. For this demo that admin is `Gn6EMRPQqYsVvmMwCSRkRfyChN6eC5MWFAUuXgXPfx3e`.
- The RBAC program currently grants one signer per vault instruction. The UI therefore represents normal privileged operations as `1 of 1` instead of pretending a multisig/timelock exists in the contract.
- The curator UI derives the RBAC vault authority PDA, reads `VaultAuthority.admin`, reads the selected permission slot from chain, and prepares the RBAC proxy transaction for supported operations.
- Admin operations — `set_vault_ix_permission`, `set_vault_authority_admin`, `set_rent_destination`, `set_expiry_window` — are out-of-band. Neither the curator UI nor the curator BFF holds the admin key, so both work unchanged against a vault whose admin is an address they cannot sign for. When the selected instruction has no granted signer, the UI reports that a grant is needed rather than offering to make one.
- `reclaim_rent` is the exception: it is admin-adjacent but permissionless, so the BFF appends it to every operation that closes a PDA rather than leaving it to be run separately. It takes no signer and can only credit the destination the authority PDA already stores, so it adds neither an authority nor a reachable address to those transactions.

## Privy status

- Live Privy is enabled only when `VITE_PRIVY_APP_ID` is set. The provided wallet `Gn6EMRPQqYsVvmMwCSRkRfyChN6eC5MWFAUuXgXPfx3e` is now the default curator authority and RBAC admin fallback, not the Privy app id.
- The frontend uses only the public Privy app id. The app secret and JWKS URL should stay in the BFF for token verification and must not be exposed through Vite.
- The transaction panel relies on Privy login and Privy Solana wallet state. It disables Review/Approve unless the connected Privy wallet matches the signer required by the next on-chain step.
- There is no path that signs a proxied operation on the caller's behalf: the BFF only builds transactions, and the wallet holding the rbac grant signs them in the browser. The two vToken whitelist instructions are the exception, driven by the KYC webhook rather than by anyone's session. RBAC grants remain an offline/bootstrap step signed by `rbac-admin.json`, which the BFF never mounts.
- Embedded transaction panels prepare real RBAC proxy transactions instead of Memo approvals for supported operations.
- `/curator/new/review` and reusable contract operation cards still use the pre-submit simulation surface. Treat those as review/navigation surfaces until they are converted to the same real transaction panel.
- Some legacy mock workflow forms still mutate local demo state without opening Privy, including KYC approve/reject, document actions, investor ticket submission, and a few older security/NAV modals. Treat those as product-state demos, not contract transaction demos, until they are converted to `ContractSimulationCard` or `PrivyTransactionPanel`.

## What is real vs demo-only

- Real: generated vault and RBAC IDLs are vendored in the repo and used to describe available instructions.
- Real: local/devnet program ids and vault/RBAC PDA derivations are wired into the curator UI.
- Real: Privy login is configured through the public app id, and the transaction panel signs/submits through Privy Solana wallet APIs.
- Real: embedded transaction panels read live vault authority, RBAC admin, permission slots, and pause/redemption flags directly from Solana account data.
- Real: `/curator/config` now decodes the live Vault PDA for min investment, fees, price tolerance, authority, compliance authority, token accounts, fee recipient, offboard destination, oracle wiring, and pause flags. On a fresh validator with no vault account it shows the uninitialized state instead of local defaults.
- Real: transaction previews now prefer decoded vault state for config args and vault-pinned account addresses when the vault exists.
- Real: embedded transaction panels can build RBAC proxy transactions for `pause`, `resume`, `update_vault_config`, `engage_emergency_stop`, and `lift_emergency_stop`.
- Real: the UI reads `VaultAuthority.admin` from chain and displays it. It never builds a transaction signed by that admin.
- Demo-only: local product state changes such as registry handoff, KYC queue approvals, NAV tables, and some management actions are UI/BFF state, not confirmed vault state.
- Not implemented yet: creating the full localnet vault fixture from the admin UI. A fresh validator with only deployed programs still needs `initialize_vault` plus mint/token/oracle account setup before RBAC can be bound.
- Not implemented yet: RBAC proxy submission for settlement/proposal flows that require runtime proposal, snapshot, token, and indexer-selected accounts.

## IDL regeneration status

- `anchor build` regenerated the local Anchor IDLs on June 15, 2026.
- `apps/corda-rr/src/lib/chain/idl/vault.json` now matches the current vault source for the previously flagged fields and instructions.
- `UpdateVaultConfigParams` now includes `price_tolerance_bps`.
- `InitializeVaultParams` now includes `price_tolerance_bps`, `stablecoin_oracle_wrapper_config`, and `stablecoin_feed`.
- `settle_investment`, `settle_redemption`, `set_deposit_snapshot_totals`, and `set_redemption_snapshot_totals` are now represented in the vendored vault IDL.
- `apps/corda-rr/src/lib/chain/idl/rbac.json` was added from the generated RBAC IDL so the next send path can target RBAC proxy instructions directly.

## UI decisions that need review

- The current Create Vault UI asks for human product metadata and a registry address, but the contract needs token accounts, mint authority/freeze authority setup, oracle wrapper config/feed accounts, fee recipient, offboard destination, and the authority signer. The UI now previews those accounts, but it does not collect every real initialization field.
- The SPC page has a table-level settlement model, while the contract settles individual proposal accounts from a sealed snapshot. The UI now shows the snapshot path, but a real submit flow needs proposal selection from the indexer.
- The Config page now reads current values from the vault account, but it does not yet provide a polished edit form for choosing new `UpdateVaultConfigParams` values. Product-only fields should remain off-chain metadata.

## Remaining contract work

- Add an end-to-end vault initialization flow or localnet seed script that creates mints, token accounts, oracle wrapper config/feed accounts, and calls `initialize_vault`.
- Replace remaining placeholder account addresses with values from initialized vault state and indexer proposal rows.
- Convert the Create Vault, Vault Config, NAV, KYC, and management surfaces that still mutate local UI/BFF state into contract transaction surfaces where a real contract instruction exists.
- Keep RPC `simulateTransaction` before every send path.
