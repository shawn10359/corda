# Test principals

Keypairs checked in on purpose, so every clone and every CI run lands on the same address.
The same reason `.gitignore` tracks the three Anchor localnet program keypairs under
`target/deploy`. Every one of them is named by `helm/protocol-init/values-<environment>.yaml`
for the environments that use it; a mainnet deployment names its own addresses there instead.

`stablecoin-mint.json` is the mint the throwaway stacks take deposits in. It signs once,
to place the mint account at that address; the mint authority is the deploy authority the run
generates, so this key can neither mint nor freeze anything once the account exists.
`deployment/test-stack.sh` refuses `VALIDATOR_MODE=external`, so it never reaches a network
outside the run.

`funding-wallet.json` is the wallet a throwaway stack pays for its deploy from, filled from
the faucet. The deploy sweeps what it did not spend back to this address, which is why it is
checked in: `initialize.sweepDestination` has to name it before the stack exists.

`init-authority.json` is who may create the next vault against a deployment's program ids,
named by `initialize.initAuthority`. The initialize phase signs with a key K8s generates, and
the deploy hands the role to this address and deletes that key, so this is what a second vault
would be created with.

`fee-recipient-owner.json` and `offramp-destination-owner.json` own the two token accounts
that stand outside the deployment. A deploy needs only their addresses — an associated token
account is created for any owner without that owner signing — so these keys exist for whoever
wants to move what collects, and are devnet keys for that reason.

`curator.json` is the wallet rbac grants the proxied vault instructions to on local
and CI, named by `initialize.custodiedSigners`. A real environment names DFNS wallets
there instead. Checked in so it survives a redeploy: a developer imports it into a browser
wallet once to drive the curator UI, and `local-settlement.sh` signs with the same file, so
both reach the one address the grant sits on. It never needs SOL — the protocol payer pays
for every transaction curator-backend prepares.

`guardian.json` is the wallet CI grants `engage_emergency_stop` to, through
`initialize.custodiedSigners`, standing in for the separate guardian wallet a real environment
names for it. The smoke test engages the stop with it.

`operator.json` is the only member of the SquadsV4 multisig CI routes `lift_emergency_stop`
through, named by `initialize.squadsSigners`, and its proposer in curator-backend's
`signing.squads`, standing in for the DFNS operator wallet a real environment names there. The
smoke test signs as it to propose, approve and execute.
`squad-create-key.json` is the key that multisig's address derives from, which is why
`values-ci.yaml` can name the multisig before it exists.

`oracle-admin.json` is the admin of oracle wrappers created by hand on any devnet environment,
such as with `scripts/initialize_pyth_oracle.ts`. Unlike the keys above, no values file names it,
because protocol-init generates its own wrapper admins for the wrappers a deploy creates. The 
admin can post prices only to a local-mode wrapper, and has no power over a Pyth or Chainlink one.
