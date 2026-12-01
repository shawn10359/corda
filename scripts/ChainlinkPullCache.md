# Chainlink Pull Cache

Quick documentation for the scripts to test the chainlink pull cache:

## What is the pull cache?

This is a mode in which the oracle wrapper serves as a cache for a Chainlink pull oracle.  
Pull oracle means that updates have to be pulled from an off-chain Chainlink pull API.
These updates (called reports) are signed, and can be verified online.
In this mode, the oracle wrapper will accept signed reports for a specific feed id and type,
verify this report and store the result on-chain for the vault or other programs to read from it.

Chainlink streams (pull oracle) are identified by a feed id (a 32 byte hex number), and have different
types depending on the asset they are describing.
The wrapper and the scripts currently support v3 (crypto currencies) and v9 (smart data).
See [chainlink docs](https://docs.chain.link/data-streams/reference/report-schema-overview) for more details.

## Using the scripts

The scripts currently are hardcoded to use devnet and the chainlink test API.
They all take the oracle program key as a parameter (so can be run against programs with a differnt
id than the current anchor id).

All scripts have a path to a keypair hard-coded in a constant - this needs to point to a funded keypair
on devnet.

### Initialize the Oracle wrapper

Initializing the oracle wrapper requires the feed id and the type of stream.

``` shell
npx tsx initialize_chainlink_cache.ts <feed id> <oracle wrapper program> <feed type>
```

- The feed is is a hex number, e.g. `0x000359843a543ee2fe414dc14c7e7920ef10f4372990b79d6361cdc0dd1ba782`.
  (this is USDC on devnet). See the website above for feed ids.
- The program key is passed in as a base58 stream, e.g. `5uMXVhmYpJLiWAx4KxoZjXFAYHtK6AuPxDVBoubWin1z` v3
- The feed type is either `v3` or `v9` (depending on the stream in question)

This script will output an oracle id on the console - this is required for all further steps.

### Fetch a report and push on chain

Fetching a report requires the oracle id and the feed id.

``` shell
npx tsx fetch_chainlink_report_and_push_onchain.ts <feed id> <oracle wrapper program> <oracle wrapper id>
```

- The feed id must match the feed id used when initializing - the wrapper will not accept reports for a differnt feed id.
- The oracle id must be the one from initializing

Running this script requires an API key to be in an environment variable or an `.env` file.

### Fetch a value from the onchain wrapper

Fetching the latest value from the onchain wrapper requires just the oracle id

``` shell
npx tsx fetch_price_from_wrapper.ts <oracle wrapper program> <oracle wrapper id>
```
