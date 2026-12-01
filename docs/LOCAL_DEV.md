# Local Development

This doc summarizes a minimal local flow for Solana + Anchor development and testing.

## Prerequisites
- Rust
- Python 3
- `agave-install` and `avm` on PATH (the Solana CLI installer and Anchor version manager),
  switched to the versions `Anchor.toml` pins:
  ```bash
  agave-install init "$(scripts/anchor-toml-version.sh solana_version)"
  avm install "$(scripts/anchor-toml-version.sh anchor_version)"
  avm use "$(scripts/anchor-toml-version.sh anchor_version)"
  ```

Check the toolchain and install JavaScript dependencies, via the same script every
CI/CD pipeline uses:
```bash
./scripts/install-dependencies.sh
```

Verify Anchor:
```bash
anchor --version
```

## Run the workspace
```bash
cd /path/to/solana-test-harness
anchor test
```

## Makefile shortcuts
```bash
make setup
make new-program
make test
```

## Troubleshooting
`check-toolchain.sh` refusing to run means the active toolchain is not the one
`Anchor.toml` pins. Its error names both versions; switch with the `agave-install` and
`avm` commands above. In CI the same mismatch means the build image has drifted from
`Anchor.toml`, and the fix is a version bump in
[rust-solana-buildimage](https://github.com/corda/rust-solana-buildimage) plus the new
image tag in `.ci/Jenkinsfile`, `.ci/JenkinsfileSnyk` and `.cd/Jenkinsfile.*`.

## Setup test wallets (optional)
```bash
scripts/setup.sh
```

## Keep a local validator running
Terminal A:
```bash
solana-test-validator
```

Terminal B:
```bash
anchor test --skip-local-validator
```

## Run local services
Start the indexer:
```bash
npm run local-indexer
```

Start the investor compliance gateway:
```bash
npm run local-investor-gateway
```

Start the investor records database (needed by investor-backend and curator-backend):
```bash
eval "$(npm run -s local-investor-records)"
```

Start the curator backend BFF:
```bash
npm run local-curator-backend
```

The curator backend defaults to local mock upstreams on `http://127.0.0.1:8281`
so `GET /healthz`, `GET /api/curator/state`, and the curator operation routes
work before the real indexer/vault/vendor endpoints are wired.

## Deploy a Helm chart to a local Kubernetes cluster
The `helm/*` charts (`corda-rr`, `investor-gateway`, `investor-backend`, `curator-backend`,
`curator-ui`, `indexer`) default to devnet/AKS settings — a real hostname, TLS via
cert-manager, and an nginx IP whitelist. None of that applies to a local cluster
(kind, minikube, docker-desktop), so disable ingress and reach the service directly
instead of trying to override the whitelist/hostname.

1. Make sure your kube-context points at your local cluster, not AKS:
   ```bash
   kubectl config current-context
   ```
2. Install with ingress disabled:
   ```bash
   helm upgrade --install corda-rr ./helm/corda-rr \
     --namespace corda-protocol-local --create-namespace \
     --set image.tag=<your-tag> \
     --set ingress.enabled=false
   ```
   (pass whatever `config.*` values the chart needs, same as any other install)
3. Reach it via port-forward:
   ```bash
   kubectl -n corda-protocol-local port-forward svc/corda-rr 3000:3000
   ```
   Then open `http://localhost:3000`.

Do **not** run these commands against the devnet/AKS context — `ingress.enabled=false`
would take the real service offline. The devnet path (`deployment/deploy-*.sh` /
`.cd/Jenkinsfile.deploy-services`) is unaffected by this and keeps ingress, the
hostname, and the IP whitelist unchanged.

## Deploy to devnet
Update your `Anchor.toml` provider cluster to `Devnet`, then:
```bash
anchor deploy
```

## Update a program
```bash
./scripts/build-programs.sh --oracle-mode local
anchor deploy
```

## Close a program
```bash
solana program close <PROGRAM_ID> --bypass-warning
```
