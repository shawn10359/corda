# Indexer Service

Dedicated off-chain transaction indexer for `vault` activity.

## Configuration

Settings live under the `indexer.*` namespace, with defaults in
`src/main/resources/application.conf` for everything that is safe to default (poll intervals,
ports and the like). Environment-specific values have no defaults and must be supplied — locally
the [run script](#running-locally) provides them, and deployments set them as described under
[Docker image](#docker-image). Any key can be overridden with a `-Dindexer.<path>=<value>` JVM 
system property.

Common keys:

- `indexer.vaultProgramId` — program id whose activity is indexed (required)
- `indexer.rpcUrl` — Solana HTTP RPC endpoint (required)
- `indexer.websocketUrl` — websocket endpoint used by `logsSubscribe` (required)
- `indexer.database.{jdbcUrl,user,password}` — Postgres connection (required)
- `indexer.ingest.slotPollIntervalMs`, `indexer.ingest.slotCompletionLagMs` — slot-poll loop tuning
- `indexer.query.queryServerPort` — query REST API port (default `8180`)
- `indexer.mode` — module toggle, allowed values `{INGEST,QUERY,ALL}` (case-sensitive, default: `ALL`)

The only env-var override is `DATABASE_PASSWORD`, which the config falls back to for the database
password if no system property is supplied. It exists so deployments can inject the password from
a secret store rather than a config file.

> [!NOTE]
> The commitment level is hardcoded to `CONFIRMED` rather than configurable, because changing it
> after blocks have been processed could lead to inconsistencies. `CONFIRMED` was chosen over
> `FINALIZED` for lower event latency, and confirmed blocks have not been observed to roll back.

## Development

### Bootstrap

One-time only — building the indexer may require a newer Java version, which will be downloaded
automatically. However, you may need to disable Cloudflare ZeroTrust to allow the build script to
reach the public endpoint for JDK downloads.

Set `CORDA_ARTIFACTORY_USERNAME` and `CORDA_ARTIFACTORY_PASSWORD` env vars with credentials for
Corda Artifactory, which hosts some dependencies.

Then run in the `services` directory:

```
./gradlew build
```

### Running locally

From the repo root:

```bash
npm run local-indexer
```

Or invoke the script directly:

```bash
scripts/run-indexer-localnet.sh
```

The script builds the indexer shadow jar and runs it against a local Docker Postgres container,
auto-starting the container if it isn't already running. The container is reused across runs so
schema and data persist; pass `--reset-db` to wipe and reinitialize. The script supplies localnet
values for the required config keys (the vault program id is read via `anchor keys list`).

Any `--indexer.<path>=<value>` flag is forwarded to the indexer as a `-Dindexer.<path>=<value>`
system property:

```bash
scripts/run-indexer-localnet.sh \
  --indexer.rpcUrl=https://my-rpc.example.com \
  --indexer.database.password=hunter2
```

Run `scripts/run-indexer-localnet.sh --help` for the full flag list.

### jOOQ code generation

The project generates jOOQ table classes directly from the Flyway migration SQL under
`src/main/resources/db/migration` — those migrations are the single source of truth for schema
shape. Codegen is driven by the
[dev.monosoul.jooq-docker](https://github.com/monosoul/jooq-gradle-plugin) plugin, which spins up
a Postgres container via Testcontainers, applies the Flyway migrations against it, runs jOOQ
codegen against the live schema, and tears the container down — so the generated classes reflect
exactly what Postgres will see at runtime (no H2 emulation gaps).

- Requires Docker to be running on the build host.
- `./gradlew build` (and `./gradlew compileKotlin`) runs `generateJooqClasses` automatically.
- Generated sources land under `build/generated-jooq` and are added to the main source set by
  the plugin.
- Don't edit generated sources by hand.

Run codegen directly after changing migrations:

```bash
./gradlew generateJooqClasses
```

### Checking for dependency updates

The build wires the [Gradle Versions Plugin](https://github.com/ben-manes/gradle-versions-plugin)
to report newer releases for everything pinned in `gradle/libs.versions.toml`.

```bash
./gradlew dependencyUpdates --no-parallel
```

The report is written to `build/dependencyUpdates/report.txt`. Run it periodically and bump the
relevant entries in `gradle/libs.versions.toml`.

## Deployment

### Docker image

`../gradlew buildImage` assembles the image; CI publishes it from main builds as
`protocol-deployment-devnet.software.r3.com/indexer:<version>`.

The image's entrypoint is fixed (Jib), so JVM flags can't be passed on the `docker run` command
line. The runtime contract:

- **Config**: mount a HOCON file and point the JVM at it through `JAVA_TOOL_OPTIONS`, e.g.
  `JAVA_TOOL_OPTIONS=-Dconfig.file=/etc/indexer/indexer.conf`. The file must start with
  `include classpath("application")` to overlay the built-in defaults rather than replace them —
  see [application.example.conf](application.example.conf) for a reference. One-off `-D`
  overrides through `JAVA_TOOL_OPTIONS` work too.
- **Secrets**: `DATABASE_PASSWORD` env var (the only secret), from a secret store.
- **Port**: `8180` — the query REST API (`indexer.query.queryServerPort`).
- **Health/version**: `GET /healthz` reports `{status, service, version}`; the version matches
  the image tag.

### Helm charts

Split-runtime charts are available under `helm/`:

- `helm/indexer-ingest` — Indexer Ingest
- `helm/indexer-query` — Indexer Query

See `helm/README.md` for install examples.