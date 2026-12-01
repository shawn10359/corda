# Load test plan: app.corda.xyz

[PROT-3928](https://r3-cev.atlassian.net/browse/PROT-3928)

## Scope

corda-rr, investor-backend, indexer-query, Postgres, Helius. Curator out.

## Prereqs

- Check Helius plan rate limit (preprod and prod share a key)
- Turn on Sentry on preprod
- Preprod is behind Cloudflare: WAF skip rule on `x-corda-loadtest: 1` for the duration of the runs
- 149 test wallets created with `privy_siws.py` (see Auth)
- Exclude `/api/kyc/token` (Sumsub) and `/ingest/*` (PostHog proxy, would pollute analytics)
- Locust sets `corda_uk_notice_read=1` so the uksouth engines don't just hit the UK notice gate

## Targets

- 500 concurrent sustained
- 1,500 concurrent spike
- ~150 req/s at 500 users

Based on 20k launch-day visitors, 30% in the peak hour, ~5 min per visit.

## Journeys

| Journey | Weight | Flow |
|---|---|---|
| Browse | 60% | home → explore → legal → login |
| Investor | 40% | session → vault / portfolio / transactions, with the UI's polls running while they sit on each page |

Investor polls match the app:
- wallet-balances every 10s
- deposits and redemptions every 5s
- pnl every 30s
- rewards every 60s
- history every 4s

Deposit build is out for now. It needs a KYC-approved test investor and document acks.

## Runs

| Run | Load | Engines | Config |
|---|---|---|---|
| Smoke | 5 users, 5 min | 2 (checks the engine split) | `smoke.yaml` |
| Load | 500, hold 30 min | 2 | `load.yaml` |
| Spike | 100 → 1,500 in <1 min, hold 10 min | 6 | `spike.yaml` |
| Stress | 500 / 1k / 2k / 4k, 10 min each | 16 | `stress.yaml` |
| Soak | 500, 2 hrs | 2 | `soak.yaml` |

Engines assume ~250 users per engine. Adjust after the smoke run if engine CPU goes over 75%.

## Pass criteria

- Pages p95 < 1.5s
- APIs p95 < 800ms
- Errors < 1%
- No restarts/OOMKills

## Azure Load Testing setup

Step-by-step runbook (resource, identity, Key Vault, Cloudflare, creating and running tests): [tools/load-tests/README.md](../tools/load-tests/README.md#runbook).

| Thing | Value |
|---|---|
| Resource group | `rg-corda-loadtest` (uksouth) |
| ALT resource | `lt-corda` |
| Identity | user-assigned MI `id-corda-loadtest`, Key Vault Secrets User on `cp-preprod-kv` |
| Secret | `cp-preprod-kv` / `loadtest-privy-wallets` (149 test wallet seeds) |
| Access | Load Test Contributor for whoever runs it |

Example config (`load.yaml`):

```yaml
version: v0.1
testId: corda-app-load
displayName: corda preprod - load (500)
testType: Locust
testPlan: ../locustfile.py
engineInstances: 2
env:
  - name: LOCUST_HOST
    value: https://app.preprod.mainnet.corda.xyz
  - name: RUN_PROFILE
    value: load
  - name: PRIVY_APP_ID
    value: cmvp05ggm02ii0hk0vdvypesi
  - name: ENGINES
    value: "2"
secrets:
  - name: PRIVY_WALLETS
    value: https://cp-preprod-kv.vault.azure.net/secrets/loadtest-privy-wallets
keyVaultReferenceIdentity: <id-corda-loadtest resource id>
configurationFiles:
  - ../privy_siws.py
failureCriteria:
  clientMetrics:
    - percentage(error) > 1
    - page_home: p95(response_time_ms) > 1500
    - page_explore: p95(response_time_ms) > 1500
    - page_vault: p95(response_time_ms) > 1500
    - page_portfolio: p95(response_time_ms) > 1500
    - api_wallet_balances: p95(response_time_ms) > 800
    - api_investor_deposits: p95(response_time_ms) > 800
    - api_investor_redemptions: p95(response_time_ms) > 800
    - api_portfolio_history: p95(response_time_ms) > 800
autoStop:
  errorPercentage: 50
  timeWindow: 60
```

- Request names in `failureCriteria` match the `name=` on each request in `locustfile.py`
- Ramp/hold/steps for each run live in `PROFILES` in `locustfile.py`, picked by `RUN_PROFILE`
- ALT runs a separate Locust on every engine, so profiles are totals split by `ENGINES`, which must match `engineInstances`
- Every request sends `x-corda-loadtest: 1` so a Cloudflare WAF skip rule can let the run through

## Auth

- Deposits, redemptions, pnl and history need a Privy token for a user that owns the wallet
- Test users are Solana keypairs that sign in to Privy with Sign-In With Solana (`privy_siws.py`). First sign-in creates the user with the wallet linked
- No email, no KYC, no manual tokens. Engines sign in themselves and refresh before the 1h expiry
- Works because preprod's Privy app has wallet login on (the UI only shows email)
- 149 wallets, which is where preprod's Privy app hit its user cap (`max_accounts_reached`). Investor VUs share them round-robin: ~1–2 per wallet at 500 users, ~4 at the 1,500 spike. Still plenty of distinct Privy users, which matters because every protected call makes investor-backend fetch the user from Privy, cached 30s per user per corda-rr pod
- Preprod's Privy app is now full, so new sign-ups there fail until the cap is raised or test users are deleted
- Each virtual user gets its own session cookie from `POST /api/auth/session`
- Verified on preprod 11 Nov: 5-user local run, 155 requests, 0 errors. Another user's wallet correctly gets 403

## Environments

- All runs on preprod (`app.preprod.mainnet.corda.xyz`)
- Same charts as prod, but nginx ingress instead of Traefik and its own Privy app
- Preprod shares prod's Helius key, so keep an eye on Helius during stress
- Post in the channel before each run
- Kill switch: stop the run in the ALT portal or with `az load test-run stop`

## Timeline

- **Thu 12**: test wallets + KV secret, prereqs, ALT resource/identity, smoke on ALT
- **Fri 13**: load → spike → stress, fixes + rerun, soak in the afternoon
- **Mon 16**: write-up, follow-up tickets, clean up test users

## Expected follow-ups

- Replicas/HPA + resource limits (all single replica, corda-rr has none)
- Rate limiting on the unauthenticated read APIs (`wallet-balances`, `rewards/*`, `vault-accounts`)
- Privy user lookup on every protected call (`/v1/auth/wallets`): look at Privy identity tokens, which Privy documents as not rate limited
- Check prod's Privy dashboard has wallet login off. It's on in preprod, and `PrivyWalletProvider.tsx` says the dashboard is the hard guarantee for email-first login
