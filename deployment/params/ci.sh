# The per-PR smoke test: a throwaway namespace with its own validator, torn down
# when the build ends. It differs from devnet only where the environment forces it
# to, which is one thing: the programs arrive preloaded in the validator image. The
# validator is a pod because the cluster is remote and cannot reach a process running on
# the machine that drives the deploy.

: "${VALIDATOR_MODE:=in-cluster}"

# Higher than devnet's, because the backends pay the fee and the rent of every account
# a whole investor lifecycle creates from this key, where devnet only has to cover what
# runs before an operator first tops it up.
: "${PROTOCOL_PAYER_SOL:=5}"
