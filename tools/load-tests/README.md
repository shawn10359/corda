# Load tests

Locust scripts for the investor app (corda-rr), run on Azure Load Testing (ALT) against preprod. Plan and pass criteria: [docs/LOAD_TEST_PLAN.md](../../docs/LOAD_TEST_PLAN.md).

```
locustfile.py      journeys + run profiles (RUN_PROFILE)
privy_siws.py      test-user sign-in to Privy, plus a CLI to create test users
configs/*.yaml     one ALT test per profile
```

## Runbook

Run everything from the repo root. You need the `az` CLI with the load extension (`az extension add --name load`), rights to create a resource group, and rights to grant roles on `cp-preprod-kv`.

### 1. Get the test wallets

Nick sends you `seeds-preprod.json` (149 test wallet seeds) directly. Don't post it in a channel.

### 2. Put the seeds in Key Vault

```bash
az keyvault secret set --vault-name cp-preprod-kv --name loadtest-privy-wallets --file seeds-preprod.json
```

### 3. Create the ALT resource and identity

Use `uksouth`, same as preprod.

```bash
az group create -n rg-corda-loadtest -l uksouth
```

```bash
az identity create -n id-corda-loadtest -g rg-corda-loadtest
```

```bash
MI_ID=$(az identity show -n id-corda-loadtest -g rg-corda-loadtest --query id -o tsv)
MI_PRINCIPAL=$(az identity show -n id-corda-loadtest -g rg-corda-loadtest --query principalId -o tsv)
az load create -n lt-corda -g rg-corda-loadtest -l uksouth --identity-type UserAssigned --user-assigned "$MI_ID"
```

### 4. Let the identity read the secret

If `cp-preprod-kv` uses RBAC:

```bash
az role assignment create --assignee-object-id "$MI_PRINCIPAL" --assignee-principal-type ServicePrincipal \
  --role "Key Vault Secrets User" --scope "$(az keyvault show -n cp-preprod-kv --query id -o tsv)"
```

If it uses access policies instead:

```bash
az keyvault set-policy -n cp-preprod-kv --object-id "$MI_PRINCIPAL" --secret-permissions get
```

Also give whoever runs the tests `Load Test Contributor` on `lt-corda`.

### 5. Put the identity in the configs

```bash
sed -i '' "s#<id-corda-loadtest resource id>#$MI_ID#" tools/load-tests/configs/*.yaml
```

(Drop the `''` on Linux.) Don't commit the result unless you're happy with the resource id in git.

### 6. Cloudflare

Preprod is behind Cloudflare. Every request from the test sends the header `x-corda-loadtest: 1`. Add a WAF custom rule that matches it and skips bot protection and rate limiting, and turn it on only while tests are running. Without it, Cloudflare will probably challenge or block the engines.

### 7. Create the five tests

```bash
for p in smoke load spike stress soak; do
  az load test create --load-test-resource lt-corda -g rg-corda-loadtest \
    --test-id corda-app-$p --load-test-config-file tools/load-tests/configs/$p.yaml
done
```

After changing a config, run the same command with `update` instead of `create`.

### 8. Link server metrics

Run this for each test id (`corda-app-smoke`, `corda-app-load`, ...). It needs the preprod AKS cluster and Postgres resource ids.

```bash
az load test app-component add --load-test-resource lt-corda -g rg-corda-loadtest --test-id corda-app-load \
  --app-component-id <preprod aks resource id> --app-component-type Microsoft.ContainerService/managedClusters \
  --app-component-name <preprod aks name>
```

```bash
az load test app-component add --load-test-resource lt-corda -g rg-corda-loadtest --test-id corda-app-load \
  --app-component-id <preprod postgres resource id> --app-component-type Microsoft.DBforPostgreSQL/flexibleServers \
  --app-component-name <preprod postgres name>
```

### 9. Smoke run (5 users, 5 min)

```bash
az load test-run create --load-test-resource lt-corda -g rg-corda-loadtest \
  --test-id corda-app-smoke --test-run-id smoke-$(date +%Y%m%d-%H%M) --no-wait
```

Check in the portal before moving on:
- [ ] `privy_siws_login` and `api_auth_session` have 0 failures. If they fail, the secret wasn't read or `privy_siws.py` didn't upload.
- [ ] The virtual users chart peaks at **5 in total** across both engines. If it shows 10, the engine split isn't working. Stop and tell Nick.
- [ ] No 403 or 429 responses. If there are, Cloudflare is blocking the engines, so check its security events and go back to step 6.
- [ ] Engine CPU is under 75% (Engine health tab).

### 10. Real runs

Post in the channel before each run. Watch these while it runs:
- `kubectl get pods -n <preprod ns> -w` for restarts and OOMKills
- Sentry
- the Helius dashboard (preprod shares prod's key)

| Order | Test id | Length | Peak users |
|---|---|---|---|
| 1 | `corda-app-load` | 35 min | 500 |
| 2 | `corda-app-spike` | 21 min | 1,500 |
| 3 | `corda-app-stress` | 40 min | 4,000 |
| 4 | `corda-app-soak` | 2 hr 5 min | 500 |

```bash
az load test-run create --load-test-resource lt-corda -g rg-corda-loadtest \
  --test-id corda-app-load --test-run-id load-$(date +%Y%m%d-%H%M) --no-wait
```

Stop a run with:

```bash
az load test-run stop --load-test-resource lt-corda -g rg-corda-loadtest --test-run-id <run id>
```

Or stop it from the portal.

Stop early if:
- prod starts to suffer (shared Helius quota), or
- preprod is down for longer than a couple of minutes.

Stress is meant to break things, so let it run unless prod is affected.

### 11. Results

```bash
az load test-run download-files --load-test-resource lt-corda -g rg-corda-loadtest \
  --test-run-id <run id> --path ./results --result --log --report
```

Share the run links in the channel. The ALT pass/fail comes from `failureCriteria` in each config:
- errors over 1%
- pages p95 over 1.5s
- APIs p95 over 800ms

Turn the Cloudflare skip rule off when you're done.

### 12. Delete the test users

Once all the runs are done, delete the 149 test users so preprod's Privy app has room for sign-ups again. This needs preprod's Privy app secret, which is in the `investor-backend-privy` Secret in the preprod namespace:

```bash
export PRIVY_APP_SECRET=$(kubectl get secret investor-backend-privy -n <preprod ns> -o jsonpath='{.data.appSecret}' | base64 -d)
```

```bash
python3 tools/load-tests/privy_siws.py delete --app-id cmvp05ggm02ii0hk0vdvypesi --file seeds-preprod.json
```

It finds each wallet's Privy user and deletes it, printing one line per wallet. If a delete fails it logs `FAILED` and moves on to the next wallet, then lists the failures at the end and exits non-zero. Run the same command again to retry them: wallets already deleted show as `already gone`.

Then delete the `loadtest-privy-wallets` Key Vault secret and your copy of `seeds-preprod.json`, and `unset PRIVY_APP_SECRET`.

## How it works

### Journeys

- `BrowseUser` (60%): home, explore, legal pages, login, token metadata. Pulls the JS/CSS once.
- `InvestorUser` (40%): signs in, then sits on vault, portfolio or transactions while the same polls the UI makes run:
  - wallet-balances every 10s
  - deposits and redemptions every 5s
  - pnl every 30s
  - rewards every 60s
  - history every 4s

### Engines

ALT runs a separate copy of Locust on every engine. The profiles in `locustfile.py` are totals, and each engine runs `1/ENGINES` of them. `ENGINES` in each config must match `engineInstances`.

### Test users

A test user is just a Solana keypair. `privy_siws.py` signs in to Privy with it using Sign-In With Solana, so there's no email, no KYC and no manual tokens. The first sign-in created each Privy user with its wallet already linked.

Each engine:
1. signs each wallet in itself, and signs in again 5 min before the 1h token expires (shows as `privy_siws_login`)
2. swaps the token for the `corda_session` cookie via `POST /api/auth/session`
3. sends the token as a bearer on deposits, redemptions, pnl and history

This works because preprod's Privy app has wallet login enabled (the UI only offers email).

Preprod has 149 test users. That's as many as its Privy app allows: new sign-ups fail with `max_accounts_reached`. Investor VUs share the wallets round-robin.

To create users for another environment (~1s each):

```bash
python3 privy_siws.py create --count 100 --app-id <privy app id> --origin <app origin> > wallets-<env>.json
```

To turn that into a Key Vault secret (25KB max, about 45 bytes per seed):

```bash
python3 -c "import json;print(json.dumps([w['seed'] for w in json.load(open('wallets-<env>.json'))]))" > seeds-<env>.json
```

`wallets*.json` is gitignored. Treat the files as credentials.

### Run locally

```bash
python3 -m venv .venv && .venv/bin/pip install locust
```

```bash
PRIVY_APP_ID=cmvp05ggm02ii0hk0vdvypesi PRIVY_WALLETS_FILE=wallets-preprod.json .venv/bin/locust -f locustfile.py -H https://app.preprod.mainnet.corda.xyz --headless -u 5 -r 1 -t 2m
```
