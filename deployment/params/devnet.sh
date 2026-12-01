# What a deploy to any of the environments on Solana devnet signs with. They differ
# only in what the vault is created with, which is the initialize phase's — see
# helm/protocol-init/values-<environment>.yaml.

: "${VALIDATOR_MODE:=external}"

# What the protocol payer starts with.
: "${PROTOCOL_PAYER_SOL:=0.3}"
