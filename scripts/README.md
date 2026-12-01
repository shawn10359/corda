# Utility and test scripts

## Creating an on-chain chainlink cache

Use `initialize chainlink_cache.ts` to create an oracle wrapper instance that works as a chainlink cache.

### Prequesites

The script expects the private key for a wallet funded with enough SOL to
pay for the transaction at `~/.config/solana/oracle-wrapper.json`.
Either provide that or change the path in the script file (around line 14):

``` typescript
// keypair for payer
const SIGNER_KEYPAIR_PATH = `${os.homedir()}/.config/solana/oracle-wrapper.json`
```

### Running the script

``` shell 
npx tsx initialize_chainlink_cache.ts <mainnet|devnet> <feed id> <oracle wrapper program> <feed type>
```

The first parameter chooses the cluster to run on - `mainnet` will run on mainnet-beta, anything else on devnet.

The oracle wrapper program needs to be deployed to the cluster.

The feed id has to match the expected feed on the type of cluster. The feed type has to match the id.

Make sure to record the output of the scripts - this is the only way to capture the oracle wrapper id/address etc.

## Creating a Pyth oracle wrapper

Use `initialize_pyth_oracle.ts` to create an oracle wrapper that reads a Pyth sponsored price feed. A vault starts
using it once its authority calls `update_vault_config` with the new wrapper config and price feed account.

``` shell
npx tsx initialize_pyth_oracle.ts --rpc-url=<url> --program=<oracle wrapper program> --feed-id=<pyth feed id> \
  --staleness-seconds=<n> --payer=<payer keypair file> --admin=<admin keypair file>
```

The payer funds the wrapper account. On devnet, the admin is `deployment/test-principals/oracle-admin.json`. The
staleness threshold can't be changed after creation, so it has to exceed the interval at which Pyth pushes the feed on
that cluster.

Make sure to record the output of the script, because it is the only record of the wrapper id and address.

## Updating an on-chain chainlink cache

The script `fetch_chainlink_report_and_push_onchain.ts` allows manually pushing a chainlink price report 
on-chain, either for testing or to resolve a stale price if the automatic update failed.

### Prerequesites

For this script to work, the matching chainlink API_KEY and API_SECRET either need to be set
as environment variables or be available in an `.env` file in the current folder. 
The credentials for devnet and mainnet should be available in 1Password.

``` shell
% export API_KEY=<your API key>
% export USER_SECRET=<your USER secret>
```

Also, the script expects the private key for a wallet funded with enough SOL to
pay for the transaction at `~/.config/solana/oracle-wrapper.json`.
Either provide that or change the path in the script file (around line 16):

``` typescript
// keypair for payer
const SIGNER_KEYPAIR_PATH = `${os.homedir()}/.config/solana/oracle-wrapper.json`
```

### Running the script

When running the script, you need to provide the chainlink feed id to read, the oracle wrapper id
and the address of the oracle wrapper program. All arguments are positional and have to be given in
the order below.

The script will connect to thee chainlink API, fetch the latest report for the given feed id, 
derive the oracle wrapper address from the id and the program address, and push the report
on-chain. The first flag controls whether it will use the test API and Solana devnet, or the
production API and Solanan mainnet.

``` shell
npx tsx fetch_chainlink_report_and_push_onchain.ts <mainnet|devnet> <feed id> <oracle wrapper program> <oracle wrapper id>
```
