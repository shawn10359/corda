# Auditor Guide

This is the starting point for reviewing the current vault implementation. It is intentionally short and points to current source/docs only.

## Scope

Current on-chain programs:
- `programs/vault`: main vault program.
- `programs/oracle_wrapper`: vToken price adapter used by the vault.

Supporting Rust package:
- `packages/vault-core`: shared state, errors, constants, permission helpers, and fee/pricing math.

Out of scope for the current on-chain workspace:
- No `tokenizer` Anchor program.
- No `liquidity` Anchor program.
- No aToken or receipt-token flow.
- No AUM field, `update_aum`, `accrue_fees`, `fees_owed`, management fee, performance fee, or high-water-mark accounting.

## Recommended Reading Order

1. `VAULT_OVERVIEW.md`
   - Current actors, state, instruction groups, and flow summaries.

2. `docs/FEE_MODEL.md`
   - Current entry/exit fee formulas and oracle-priced settlement behavior.

3. `docs/BATCH_SETTLEMENT.md`
   - Deposit snapshots, redemption snapshots, and direct deposit/redemption offsetting.

4. `docs/EVENTS.md`
   - Current event surface and fields.

5. Source files:
   - `programs/vault/src/lib.rs`
   - `programs/vault/src/instructions/`
   - `packages/vault-core/src/state/`
   - `packages/vault-core/src/vault_operations/`
   - `programs/oracle_wrapper/src/`

## Key Security Areas

- Authority model:
  - Admin-only config, pause/resume, whitelist, freeze/thaw, and emergency-stop lift.
  - Admin or compliance authority can engage emergency stop.
  - Curator-only settlement, rejection, offramping, offsetting, and snapshot operations.

- Compliance gating:
  - Investment and redemption proposal creation require a whitelist marker PDA.
  - Proposal creation also verifies an Ed25519 compliance attestation from `compliance_authority`.
  - The attestation proves the investor's address passed AML screening. It is bound to the
    program, vault, investor, action, amount and proposal id, and expires at `expires_at`, which
    the investor gateway sets 5 minutes out by default.
  - The attestation is not a one-use approval, so reusing one is not a vulnerability. The
    gateway signs one for any investor who passes screening, for any amount, which means a reused
    attestation grants nothing a fresh request would not.
  - The witness nonce is never consumed and plays no part in replay protection. It stays in the
    signed message because removing it would change the format every signer produces.
    See [Compliance attestation](docs/VAULT.md#compliance-attestation).

- Pinned destinations:
  - Fees always go to the vault's pinned `fee_recipient`.
  - `transfer_to_tokenizer` sends USDC only to the pinned `offramp_destination`.

- Pricing:
  - The vault fetches vToken price through `oracle_wrapper`.
  - Batch snapshots freeze `vtoken_price` so all proposals in a cycle use the same price.

- Accounting counters:
  - `pending_deposit_usdc`
  - `pending_offramped_usdc`
  - `vtoken_to_redeem`
  - outstanding inbound/outbound volume and transaction counts

- Offsetting:
  - `offset_deposit_redemption` is not fee-free.
  - It applies entry and exit fees, moves post-fee assets, burns entry-fee vTokens, and updates proposal counters.

## Test Commands

Build:
```bash
./scripts/build-programs.sh --oracle-mode local
```

Rust formatting:
```bash
cargo fmt --check
```

Full Anchor test flow:
```bash
npm run test
```

If a local validator is already running:
```bash
npm run test:skip
```

Vitest-only suites need generated IDLs and Anchor provider env:
```bash
./scripts/build-idls.sh --oracle-mode local
export ANCHOR_PROVIDER_URL=http://127.0.0.1:8899
export ANCHOR_WALLET="$(pwd)/.keys/payer.json"
npm run test:vitest
```

## Checking Deployed Programs

Deployed programs are built reproducibly. [Checking the programs on
chain](docs/ENVIRONMENTS.md#checking-the-programs-on-chain) shows how to rebuild a deploy and
compare each program with its program data on chain.

## Current Caveats

- Some UI/test names still use historical words such as "tokenizer" for local offramp destinations. Protocol docs should be treated as authoritative for current on-chain scope.
