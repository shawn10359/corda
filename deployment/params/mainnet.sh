# What a deploy to an environment on Solana mainnet signs with. They differ only in what the
# vault is created with, which is the initialize phase's — see
# helm/protocol-init/values-<environment>.yaml.

: "${VALIDATOR_MODE:=external}"

# What the protocol payer starts with.
case "$ENVIRONMENT" in
  mainnet-prod) : "${PROTOCOL_PAYER_SOL:=2}" ;;
  *)            : "${PROTOCOL_PAYER_SOL:=0.1}" ;;
esac
