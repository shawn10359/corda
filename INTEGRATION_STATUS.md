# Protocol integration — current state

A presentation-ready snapshot of where the protocol ↔ UI integration sits.

## In one line

The UI consumes the indexer and the investor-backend as two independent reads off the chain; the full investor lifecycle (deposit → redeem → portfolio → rewards) runs end-to-end against real on-chain state. Compliance, wallet, and rewards plumbing run against real (sandbox) systems. What's left is mostly polish and a handful of protocol-side hooks.

## Architecture

```
                      ┌──→ Indexer  ──┐
   Solana chain ──────┤               ├──→ UI
                      └──→ investor-backend ─┘
```

- **Indexer** (Kotlin + Postgres) streams chain events into projector tables — deposits, redemptions, vToken balances, prices, netting, performance snapshots. UI reads it for history, leaderboards, and per-investor positions.
- **investor-backend** (Rust) reads the vault account live off chain, signs compliance attestations, and proxies the Fuul rewards API. UI reads it for vault metadata, attestations on submit, and points.
- Each is independent — neither depends on the other.

---

## Live end-to-end

- **Deposit + redeem** — real on-chain proposals via a Privy wallet, real settlement by the batch loop, real fees from the vault account.
- **Per-investor portfolio** — positions, cost basis, realised + unrealised P&L, FIFO redemption accounting, time-weighted return.
- **Vault read model** — price, fees, status, mints, on-chain address all flow from the investor-backend into the UI.
- **Compliance pipeline** — whitelist PDA at proposal creation, attestation signed by the investor-backend, indexer streams every event. *Code is wired end-to-end; we don't yet have Hypernative access, so the screening hook is a stub.*
- **KYC + entry gate** — real Sumsub WebSDK, T&C, wallet connect, all behind a single gated layout. *Using a legacy Sumsub project for the sandbox creds and no webhook callback (we're not on devnet, so Sumsub can't reach us); status resolves via the in-SDK callback.*
- **Rewards** — Fuul points + leaderboard proxied through the investor-backend and surfaced on the UI. *Using a legacy Fuul project — points and leaderboard data reflect that project, not a Corda-owned one.*

## Still mocked or stubbed

- **Geo restriction** — no real geolocation source wired; the gate currently passes any region.
- **Invite tracking** — mocked against a hardcoded token allowlist; no real issuance, redemption, or revocation.
- **Session state in signed cookies** — invite acceptance, T&C, and KYC status all live in client-side signed cookies. Needs to move to a backend DB-backed session store for persistence, auditability, and cross-device continuity.
- Notifications bell, marketing copy, and a couple of "fee placeholder" rows.
- Sumsub webhook callback (works via in-SDK callback in dev; needs a tunnel for full e2e).
- Multi-vault UI surface — one vault wired, dropdown is a placeholder.

## Next high-level work

- **Sync with indexer** — finish moving the per-investor reads off the client. Some UI-side stitching (cashflow assembly, history pagination) still lives in the browser and needs to be pushed back to the indexer so the UI is a thin consumer. Requires indexer-side modifications first.
- **Integrate NAV via the investor-backend** — wire a real NAV source through the investor-backend (currently the UI displays the on-chain price proxy as NAV). investor-backend becomes the single read for price + NAV alongside vault metadata.

## Open for protocol development

- Indexer needs `?investor=` filters on deposits + redemptions (UI currently fetches a page and filters client-side).
- Indexer DTOs need to expose transaction signatures so the UI can deep-link to Solscan?
- Fuul event emission on settle (server-side from the investor-backend) — currently the leaderboard reflects whatever's seeded externally.
- investor-backend needs auth + webhook surfaces before any non-dev deploy.

---

## Smoke-test path

`./scripts/local-deploy.sh` (see [LOCALNET.md](LOCALNET.md)) → fund + whitelist a wallet (`./scripts/local-fund-investor.sh`, `./scripts/local-whitelist-investor.sh`) → start the UI → invite → T&C → KYC → wallet connect → deposit → settle → redeem → check positions + leaderboard.
