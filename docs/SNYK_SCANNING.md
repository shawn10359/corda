# Snyk Security Scanning

Snyk scanning runs as its own pipeline, `.ci/JenkinsfileSnyk`, separate from the main CI build
(`.ci/Jenkinsfile`), and never gates a merge. Every stage scans to the end, and findings are
reported through the build result, Slack and the Snyk dashboard. The same pipeline also runs the
`Cargo Advisories` stage, which is not Snyk and does fail the build (see
[RustSec advisory check](#rustsec-advisory-check)).

## What's scanned

| Scan      | What                                                                                               | Notes                                                                                                                |
|-----------|----------------------------------------------------------------------------------------------------|----------------------------------------------------------------------------------------------------------------------|
| Gradle    | `services/`                                                                                        | `runtimeClasspath` only, so build tooling (checkstyle, errorprone, detekt, spotless, codegen plugin) is out of scope |
| npm       | root, `apps/corda-rr`, `apps/curator-ui`                                                           | three independent projects                                                                                           |
| Container | the 7 images built from a Dockerfile, and the `indexer` and `investor-gateway` images built by Jib | the most recently published tag of each, found with an Artifactory AQL query, since there's no stable `latest` tag   |

The two Jib images have no Dockerfile, so Snyk can't tie their findings to the base image or
suggest a newer one. Their scan skips the jars inside (`--exclude-app-vulns`), which the Gradle
scan already covers.

Rust crates are covered by the [RustSec advisory check](#rustsec-advisory-check), not Snyk.

### Runtime checks

Snyk detects Node and the Temurin JRE inside images, but misses some of their problems, so the
container stage adds two checks of its own. Both are Jenkins-only.

- **`Node runtime (<image>)`:** Snyk's database can trail Node's security releases by weeks and
  sometimes rates a CVE lower than Node does. For every image with a `node` binary (currently
  `corda-rr`; distroless images keep it at `/nodejs/bin/node`), the stage counts the high/critical
  CVEs in [nodejs/security-wg](https://github.com/nodejs/security-wg) (`vuln/core/index.json`,
  filtered by `.ci/node-vulns.jq`) that are fixed in a newer release of the same major. A CVE that
  Snyk also lists is counted under `Container (<image>)` as well.
- **`Node end-of-life (<image>)` and `Java end-of-life (<image>)`:** a major past end-of-life gets
  no fixes and no new CVEs recorded against it, so it scans clean. The Node major is looked up in
  nodejs/Release's `schedule.json`. The Java major comes from running the image's own
  `/opt/java/openjdk/bin/java` (currently `indexer` and `investor-gateway`), since distroless
  images have no shell tools to read it with, and is flagged unless
  Adoptium's [available releases](https://api.adoptium.net/v3/info/available_releases) list it as
  an LTS or the newest feature release. A non-LTS major is therefore flagged once the next one
  ships, about six months later.

## When it runs

- **Primary branch:** after each successful CI build, once that build has published its images,
  and on weekdays by cron, which catches newly disclosed CVEs in code that hasn't changed. A push
  doesn't start a scan by itself, because the container stage would then scan the previous build's
  images. A failed CI build starts no scan, and the next cron run covers its commit.
- **Pull requests:** only when someone runs **Build Now** on the PR's job. The container stage
  scans the images the PR's own CI build published (`PR-<number>-<build>-<sha>`) and is skipped if
  there are none yet. A PR run sends nothing to the dashboard or Slack. Its findings fail the
  `Corda Protocol Snyk Scan` check, which isn't required, so it doesn't block the merge.

Triggers are registered when the pipeline runs, so a change to them takes effect from the run after
it lands, which may need starting by hand.

## Results

A stage that finds high/critical issues, or whose scan errors, marks itself and the build
**UNSTABLE** but lets the other stages finish, so the Stage View shows which ecosystems have
findings. Set `resultOnFindings` in `.ci/JenkinsfileSnyk` to `'FAILURE'` for a red build instead.

On the primary branch, the pipeline also posts to `slackChannel`:

- **High/critical findings:** one red summary, with counts by ecosystem, scans that errored, and
  the build link.
- **Scan errors with no findings:** a yellow "results incomplete" message, since "no findings"
  can't be trusted when a scan didn't complete.
- **Build failure:** a separate message, for example when `Cargo Advisories` fails.

A clean run sends nothing, and a failure to send never changes the build result.

Each primary-branch scan also runs `snyk monitor` (for containers, one dashboard project per
image), and Snyk re-tests monitored projects on its own schedule. To be alerted on new
high/critical issues between runs, configure notifications in the Snyk UI (Organization settings >
Notifications, and the Slack app under Integrations). The runtime checks are not covered by those
alerts.

## Waiving a finding

Every scan, including the container monitor, honors the `.snyk` policy file at the repo root. Add
an ignore with the Snyk CLI rather than by hand, to avoid YAML mistakes, and commit it through
normal review:

```
snyk ignore --id='SNYK-XXX-YYYY-1234567' --reason='why this is accepted' --expiry='2026-12-31'
```

Always set a real expiry. A missing or malformed one keeps the ignore in force forever instead of
bringing the finding back for another look.

## RustSec advisory check

`cargo deny --locked check advisories` checks `Cargo.lock` against the RustSec advisory database.
Unlike the Snyk stages, it fails the build on any advisory that `deny.toml` doesn't accept. It runs
in two places, because new advisories arrive whether or not the lock file changes:

- **Every primary-branch run of this pipeline**, as the `Cargo Advisories` stage, so an advisory
  against an unchanged lock file turns that build red.
- **Pull requests**, in `.ci/Jenkinsfile`, only when they change `Cargo.lock`, `deny.toml` or
  `.ci/check-advisory-ignores.sh`, so a PR can't add a vulnerable version, while a new advisory
  never blocks unrelated work.

To accept an advisory, add it to `deny.toml` with a reason a reviewer can check: by ID in
`[advisories] ignore`, or as one crate version in `[graph] exclude` when the advisory must stay
checked for other versions of that crate. Every `ignore` reason ends with `review by YYYY-MM-DD`.
cargo-deny has no expiry of its own, so `.ci/check-advisory-ignores.sh` runs before it in both
places and fails on a missing or past date. Renewing one means checking again whether a fix can be
reached, then moving the date.
