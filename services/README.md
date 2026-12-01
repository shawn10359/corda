# Services

The Kotlin/JVM services, `indexer` and `investor-gateway` plus the `shared` library, build as one
Gradle project. Each service's own README covers building and running it.

## Java version

The services build and run on the latest Java feature release, not the latest LTS release. The
exact Temurin release is pinned as `temurinVersion` in `gradle.properties`, and the toolchain and
the images' JRE both follow it. Bump it to the newest `eclipse-temurin` image tag when a new
feature release ships, about every six months, and for each quarterly update in between. The Snyk
scan reports the JRE's CVEs once an update fixes them, so a pin that has fallen behind shows up
there.

LTS is a support offering from JDK vendors rather than a property of a release, as Oracle's Java
team explains in [Inside Java Newscast #94](https://inside.java/2025/07/03/newscast-94/). It pays
off when upgrading is hard or a policy forbids non-LTS versions, and neither applies to these
services. Tracking the latest release keeps each upgrade small and automatically brings in 
performance improvements in the JVM and GCs.

Falling behind is not a safe default either. A non-LTS release stops getting security fixes once
the next one ships, so the image would keep running an unpatched JRE. The Snyk scan reports this as
`Java end-of-life (<image>)` (see [Snyk scanning](../docs/SNYK_SCANNING.md)).

Don't move back to an LTS release when a tool doesn't support the latest Java yet. Keep the
toolchain and runtime on the latest release, lower only that tool's target, and leave a TODO to
remove the workaround. The TODOs in
`build-logic/src/main/kotlin/corda.kotlin-conventions.gradle.kts` list the current ones.

## Base image

The images run on Temurin's JRE copied onto distroless Debian
([`.ci/docker/distroless-jre`](../.ci/docker/distroless-jre/Dockerfile)), so they have no shell or
package manager. Google's own distroless Java images ship only LTS releases, so they can't follow
the policy above.

The base image is fully pinned: the JRE by `temurinVersion`, and distroless Debian by the digest in
its Dockerfile. CI builds it only when a pin changes, so neither the JRE nor the Debian packages
change without a pull request. The Snyk scan reports CVEs in both, which is the signal to bump a
pin. The current distroless digest comes from
`docker buildx imagetools inspect gcr.io/distroless/cc-debian12`.

With no shell in the image, `kubectl exec` has nothing to run. Debug a running pod with
`kubectl debug` and an ephemeral container instead, and give the services HTTP or TCP probes rather
than command probes.

Local image builds use Temurin's Ubuntu image of the same release unless `JRE_BASE_IMAGE` names
another, such as `docker://distroless-jre:local` after building the Dockerfile with
`--build-arg TEMURIN_VERSION=<temurinVersion> -t distroless-jre:local`.
