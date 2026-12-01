# PnL & Returns

This document has two parts, the first own explains returns/performance figures on the investor UI's `/vault` and `/portfolio`.
The second part is example of a daily test procedure if you want to build up data for performance/returns. 
It assumes one vault with one vToken, EPIC.

## Performance

### `/vault` page

| Entry | Computation | Source |
|---|---|---|
| EPIC price | live oracle price | oracle price feed account, read from a Solana RPC node |
| TVL | supply × price + pending deposits | supply and live oracle price is from investor-backend, pending is the sum of unsettled rows in `/api/deposits?limit=500` |
| Cumulative inception-to-date return | This is price return of "Epic token" (performance), not investor's investement perfromance. It shows what $1 held since the window start would be worth now.| From indexer `/api/vtoken/nav`: one price per UTC day, the day's last oracle price, or the day's last settlement price if the oracle did not push that day. It requires mint address from live Solana RPC (from corda-rr).|
| Cumulative return: 7 days / 30 days / Year-to-Date | This is price return within given time window. The window start is the first point after the cutoff, or the oldest point if none. A missing value shows `+0.00%`. | same as above|
| Your Position | wallet EPIC × price + pending redemptions | wallet balance and oracle price feed account, read from a Solana RPC node |
| Target Yield | hard-coded 10% | - |

Server-rendered on each load. The activity lists poll every 4 s.

### `/portfolio` page

| Entry | Computation | Source |
|---|---|---|
| Current Value | Sum investor's EPIC × price | `/api/deposits`, `/api/redemptions`; price from `/api/vtoken/prices?limit=1`: the newest price row, from an oracle push or a settlement (net USDC ÷ EPIC minted, within 1% of the oracle); falls back to the oracle price |
| Current Value delta chip ($) | `windows.last_365_days.pnl_usdc_raw`. Falls back to value + redeemed − deposited. | `/api/investor/pnl/daily` |
| Total Deposited | Sum of settled deposits | `/api/deposits` |
| Pending Subscriptions / Pending Redemptions | Sum of unsettled deposits; Sum of unsettled redemption EPIC × price | `/api/deposits`, `/api/redemptions` |
| Chart line | One entry per day, a step chart with W / M / ALL options | from indexer `/api/investor/pnl/daily`, but it requires mint address from live Solana RPC (from corda-rr) |
| Chart headline ($) | last point's value + cumulative redemptions − cumulative deposits | same |
| Vault Positions - My Position, EPIC Balance, EPIC price | Current Value; Sum of remaining EPIC; the price used | as above |
| Vault Positions - All-time PnL (%) | (value + redeemed − deposited) / deposited | as above |
| Past Transactions | the investor's last 5 proposals, pending included | as on `/vault` page |

All-time PnL % is a simple return on the money deposited: what came back plus what remains,
minus what went in, over what went in. When each dollar went in does not matter. Redemptions are
matched FIFO against the oldest deposits.

The price is server-rendered. Deposits and redemptions poll every 5 s, and PnL every 30 s.

### Why `/vault` and `/portfolio` pages disagree

`/vault` measures the token since inception, `/portfolio` measures the investor's money since it
went in. The two diverge whenever the investor entered after inception. They also use different
prices: on a day with a settlement, `/portfolio`'s latest price can be the settlement price, up to
1% away from the oracle NAV that `/vault` and the PnL chart use.

### Indexer endpoint (backend source of data)

`/api/investor/pnl/daily` returns:
- a series of daily value of Epic token held by an investor valued at NAV for that day.
  If there was no price for that day the data is skipped (e.f weekend). Rows start at the first NAV date on or after
  the investor's first balance change. The indexer recomputes data every 1s.

- cumulative deposits / redemptions for three windows (last 5 days, 30 days, 365 days), settled USDC up to the NAV time, netting included.
  The window PnL is `(end value − start value) + sum redemptions − sum deposits`. The endpoint returns 404 while the investor has no rows.

## Testing

Run this on a business day. Each run deposits for a test investor and settles
the previous day's deposit, so the investor's history grows over weeks. Anyone can run it.

Each change can be checked on UI and directly in indexer endpoint.

### Setup

This paragraph assumes you are testing on `demo` environment, but principles apply to any environment with a price oracle and a single investor.
On `demo`, the vault was re-pointed (see [ChainlinkPullCache.md](../scripts/ChainlinkPullCache.md)) at new oracle in the curator UI (Vault Config):
Wrapper config `FrnPmL52zE6f2EJcnYVR8cXJMTRvBMo7hVTK81x8KDR5`, Price feed `J3guAjAfqDVzgghU8M6NyrDnTyapUZWyhggk1YeDtgsM`, Oracle ID `59812415127186`.
So these addresses differ from the `vtoken-*` keys in the `protocol-deploy-addresses` ConfigMap.
A `deploy-all` creates a new vault, and the wrapper then has to be set up again.

**Key, from 1Password:**
- `demo-key-to-push-prices` pays for price pushes. Save it as a JSON keypair at
  `~/.config/solana/oracle-wrapper.json`.

**Repo root.** Run every command from here. The push script reads `.env` from the current
directory. You need:
- `.env` with the Chainlink Data Streams `API_KEY` and `USER_SECRET`.
- `target/idl/oracle_wrapper.json` and `target/types/oracle_wrapper.ts`. If missing, run
  `./scripts/build-idls.sh --oracle-mode production`.

Connect to the cluster:

```bash
az login
az aks get-credentials --resource-group rg-devnet-corda-protocol --name corda-protocol-devnet-aks --overwrite-existing
```

Port-forward indexer-query (no auth) and investor-backend, and leave them running:

```bash
kubectl -n corda-protocol-devnet port-forward svc/indexer-query-indexer-query 8180:8180 & kubectl -n corda-protocol-devnet port-forward svc/investor-backend-investor-backend 8380:8380 & wait
```

Define `snap`, which saves everything the two pages read into `~/pnl-test/<date>/<label>/`:

```bash
IQ=http://127.0.0.1:8180
IB=http://127.0.0.1:8380
INVESTOR=<pubkey of demo-test-investor>
VAULT=$(curl -s $IQ/api/vaults | jq -r '.[0].address')
MINT=$(curl -s $IQ/api/vaults | jq -r '.[0].vtokenMint')

snap() {
  local d=~/pnl-test/$(date +%F)/$1; mkdir -p "$d"
  curl -s "$IQ/api/investor/pnl/daily?investor=$INVESTOR&mint=$MINT&window=last-365-days" | jq > "$d/pnl.json"
  curl -s "$IQ/api/deposits?investor=$INVESTOR&limit=200"    | jq > "$d/deposits.json"
  curl -s "$IQ/api/redemptions?investor=$INVESTOR&limit=200" | jq > "$d/redemptions.json"
  curl -s "$IQ/api/vtoken/balance?mint=$MINT&owner=$INVESTOR" | jq > "$d/balance.json"
  curl -s "$IQ/api/vtoken/prices?mint=$MINT&limit=10"         | jq > "$d/prices.json"
  curl -s "$IQ/api/vtoken/nav?mint=$MINT"                     | jq > "$d/nav.json"
  curl -s "$IQ/api/deposits?limit=500"                        | jq > "$d/vault-deposits.json"
  curl -s "$IQ/api/vtoken/total-supply?mint=$MINT"            | jq > "$d/supply.json"
  curl -s "$IB/v1/vault/$VAULT"                               | jq > "$d/vault-onchain.json"
  echo "saved $d"
  echo "latest price : $(jq -r '.items[0] | "\(.price_raw/1e6) \(.source_event_type)"' $d/prices.json)"
  echo "NAV last 3   : $(jq -c '[.items[-3:][] | {date, p: (.price_raw/1e6)}]' $d/nav.json)"
  echo "deposits     : $(jq -c '[.items[] | {usdc: (.usdc_amount_raw/1e6), settled}]' $d/deposits.json)"
  echo "pending vault: $(jq '[.items[] | select(.settled|not) | .usdc_amount_raw] | add // 0 | ./1e6' $d/vault-deposits.json) USDC"
  echo "PnL windows  : $(jq -c '.windows | map_values(.pnl_usdc_raw)' $d/pnl.json 2>/dev/null)"
}
```

Compare two snapshots, for example:

```bash
diff -r ~/pnl-test/$(date +%F)/start ~/pnl-test/$(date +%F)/after-settle
```

###  Sample test procedure

The curator can settle only deposits made  before the last cutoff, so today's deposit stays out of today's batch and tomorrow's run settles
it. Take a snapshot (`snap <label>`) and screenshots of both pages after each step.

1. `snap start` - take the day
2. Push the price.  This fetches Chainlink's latest report and writes it on chain, we don't  choose the price:
   ```bash
   npx tsx scripts/fetch_chainlink_report_and_push_onchain.ts 0x0009169c4117d9be35d4978931808af1bd9c52c1bb672f4b1ee9efb5100732de 6iowF5Xxyx9jZ24eR2PNUMCfLg7VXsnvSj5zdNcNUieE 59812415127186
   ```

   If you get `400 Bad Request` it means no `.env` in the current directory.
   If you get `insufficient funds` it means ~/.config/solana/oracle-wrapper.json` has no devnet SOL.

3. Run `snap after-price`.
4. Deposit as the investor on `/vault`. Use at least 1000 USDC.
5. Settle yesterday's deposit in the admin UI under **SPC**.
6. Run `snap after-settle`.

### Expected changes

Each column compares a snapshot with the previous one. "=" means unchanged.
 `prices.json`  - new `UpdateChainlinkStreamCache` row at the pushed price
 `deposits.json`, `vault-deposits.json` | = | new row, `settled:false` | yesterday's row `settled:true`, with vTokens minted |
 `balance.json`, `supply.json` - changes after settement
 `pnl.json`  - shoudl increase/deaceres a bit after a price change, shiuld increase more after settlement

The bash code will write to the `~/pnl-test/<date>/` folders and attach the relevant ones to any finding.
If script is run at varius days, you can comapre how this changes over the time:
- Does the chart's 5D/1M badge equal `windows.last_5_business_days` / `last_30_days` in `pnl.json`?
- Does `nav.json` have one point per priced day, with the oracle's price where it pushed?
- Is the gap between `/portfolio`'s settlement price and the NAV within 1%? Is it the expected
  source of any mismatch between All-time PnL and the chart?

### Troubleshooting

For the indexer-ingest case, check it with
`kubectl -n corda-protocol-devnet logs deploy/indexer-ingest-indexer-ingest | grep "prices vToken"`.
It should say `from price feed J3guAjAf…`. It reads the feed only at startup, so after re-pointing
the vault, restart it with
`kubectl -n corda-protocol-devnet rollout restart deploy/indexer-ingest-indexer-ingest`.
