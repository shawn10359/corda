# Testing Wallets

This repo standardizes test wallets in a local `.keys/` folder so agents and humans can rely on stable file paths.

## Default paths
- `.keys/payer.json`
- `.keys/alice.json`
- `.keys/bob.json`
- `.keys/carol.json`

## Generate wallets
```bash
scripts/keys.sh
```

## Use with Anchor
Set the provider wallet to the payer keypair:
```bash
export ANCHOR_WALLET="$(pwd)/.keys/payer.json"
```

Or update `Anchor.toml`:
```toml
[provider]
wallet = ".keys/payer.json"
```

## Fund wallets
```bash
scripts/airdrop.sh payer 10
scripts/airdrop.sh alice 5
```

By default, airdrops use `http://127.0.0.1:8899`. Override with `SOLANA_URL`.
