# Corda Protocol MVP (Solana / Anchor)

Early-stage Solana/Anchor workspace for the Corda Protocol MVP. The repo contains the current on-chain vault program, a small oracle-wrapper program used for vToken pricing, tests, local development scripts, and supporting off-chain services.

## Current Scope

On-chain programs in `programs/`:
- `vault`: investor deposit/redemption proposals, curator settlement, direct deposit/redemption matching, batch snapshots, whitelist controls, pause controls, and emergency stop.
- `rbac`: per-vault, per-instruction permission gating. Owns the PDA that becomes the vault's `authority`, so privileged vault instructions are reached through RBAC proxies that check a per-instruction permission table. See `docs/VAULT.md` for the access-control model.
- `oracle_wrapper`: price adapter used by the vault to fetch the current vToken price. Local tests can initialize it in test mode with an admin-updated price feed.

There is no `tokenizer` or `liquidity` Anchor program in the current workspace. The vault instruction named `transfer_to_tokenizer` sends USDC to the vault's configured `offramp_destination` token account; that destination is an external/off-chain integration point, not a program in this repo.

Off-chain services:
- `services/indexer/`: Kotlin/Ktor transaction indexer for vault activity.
- `services/investor-gateway/`: Kotlin/Ktor compliance gateway that screens investors and signs on-chain compliance attestations.
- `apps/curator-ui/`: curator/investor product app, including its Rust/Axum BFF under `apps/curator-ui/backend/`.
- [`apps/transaction-parser/`](apps/transaction-parser/README.md): standalone Rust binary with an embedded page for inspecting Vault/RBAC transactions. After generating the program IDLs, run `cargo run --locked -p transaction-parser` and open http://127.0.0.1:3000; no frontend build or local validator is needed.

## Quickstart

1. Install prerequisites: Rust, Node.js, Python 3, and the Solana + Anchor versions
   `Anchor.toml` pins, via `agave-install` and `avm` (see `docs/LOCAL_DEV.md`).
2. Check the toolchain and install JavaScript dependencies, via the same script
   CI/CD uses:
   ```bash
   ./scripts/install-dependencies.sh
   ```
3. Optionally generate local wallets and program IDs:
   ```bash
   npm run setup
   ```
4. Run tests:
   ```bash
   npm run test
   ```

If you already have a local validator running, use:
```bash
npm run test:skip
```

## Local Development

Start localnet:
```bash
npm run localnet
```

Airdrop to test wallets:
```bash
npm run airdrop -- payer 10
```

Start indexer backend:
```bash
npm run local-indexer
```

Start investor gateway backend:
```bash
npm run local-investor-gateway
```

Start curator backend:
```bash
npm run local-curator-backend
```

More detail lives in `docs/LOCAL_DEV.md` and `docs/WALLETS.md`.

## Current Protocol Docs

- `AUDITOR_GUIDE.md`: concise starting point and review map for Halborn/auditors.
- `VAULT_OVERVIEW.md`: audit-oriented overview of the current vault and oracle-wrapper programs.
- `docs/FEE_MODEL.md`: current entry/exit fee math and pricing source.
- `docs/BATCH_SETTLEMENT.md`: current snapshot and matching flows.
- `docs/EVENTS.md`: current vault events and fields.
- `docs/STRUCTURE.md`: repo layout.
- `docs/ENVIRONMENTS.md`: the deployed devnet environments and how to read their configuration.

Historical docs that described AUM-delta settlement, `fees_owed`, management/performance fees, aTokens, and receipt-token flows were removed because they no longer match the current program surface.

## Program IDs and Keys

- Program IDs live in `Anchor.toml` and each program's `declare_id!`.
- Keep real deployment keys out of the repo. Any local test keypairs under `target/deploy/` are development fixtures only.
- Share public program IDs freely, but use a secure channel for any real key material.

## License

See `LICENSE`.
